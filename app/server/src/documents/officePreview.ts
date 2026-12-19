import { randomUUID } from 'node:crypto';
import { request } from 'node:http';

const cache = new Map<string, { data: Buffer; expires: number }>();
const pending = new Map<string, Promise<Buffer>>();
const MAX_PDF_BYTES = 32 * 1024 * 1024;
let cacheBytes = 0;

export function discardOfficePreview(id: string) {
  const entry = cache.get(id);
  if (entry) { cacheBytes -= entry.data.length; cache.delete(id); }
}

// Umwandlung durch den Vorschau-Dienst desselben Containers (supervisor/officeWorker.ts), nur ueber
// dessen Unix-Socket -- die Datei verlaesst den Server nicht.
function requestConversion(socketPath: string, extension: string, input: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, method: 'POST', path: `/convert/${extension}`, timeout: 90_000,
      headers: { 'content-type': 'application/octet-stream', 'content-length': input.length } }, res => {
      const chunks: Buffer[] = []; let length = 0;
      res.on('data', (chunk: Buffer) => {
        length += chunk.length;
        if (length > MAX_PDF_BYTES) { req.destroy(); reject({ statusCode: 413, message: 'preview_too_large' }); return; }
        chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => {
        if (res.statusCode === 429) reject({ statusCode: 429, message: 'preview_busy' });
        else if (res.statusCode === 413) reject({ statusCode: 413, message: 'preview_too_large' });
        else if (res.statusCode !== 200) reject({ statusCode: 422, message: 'document_preview_failed' });
        else resolve(Buffer.concat(chunks));
      });
    });
    req.on('timeout', () => req.destroy(new Error('preview_timeout')));
    req.on('error', reject);
    req.end(input);
  });
}

// Datei, die (noch) an keinem Ticket haengt: nichts davon bleibt im Zwischenspeicher.
export async function convertUnsavedOffice(extension: string, input: Buffer, socketPath: string): Promise<Buffer> {
  const id = `unsaved:${randomUUID()}`;
  try { return await convertOfficePreview(id, `document.${extension}`, input, socketPath); } finally { discardOfficePreview(id); }
}

export async function convertOfficePreview(id: string, filename: string, input: Buffer, socketPath: string): Promise<Buffer> {
  const previous = cache.get(id);
  if (previous && previous.expires > Date.now()) return previous.data;
  discardOfficePreview(id);
  if (pending.has(id)) return pending.get(id)!;
  if (pending.size >= 2) throw { statusCode: 429, message: 'preview_busy' };
  const conversion = (async () => {
    const data = await requestConversion(socketPath, filename.toLowerCase().split('.').pop() ?? '', input);
    if (data.subarray(0, 5).toString() !== '%PDF-') throw { statusCode: 422, message: 'invalid_preview' };
    for (const [key, entry] of cache) if (entry.expires <= Date.now()) discardOfficePreview(key);
    while (cache.size && (cache.size >= 8 || cacheBytes + data.length > 64 * 1024 * 1024)) discardOfficePreview(cache.keys().next().value!);
    cache.set(id, { data, expires: Date.now() + 60000 }); cacheBytes += data.length;
    return data;
  })();
  pending.set(id, conversion);
  try { return await conversion; } finally { pending.delete(id); }
}
