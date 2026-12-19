/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0.
*/
import { fileTypeFromBuffer, fileTypeFromStream, type FileTypeResult } from 'file-type';

export interface ValidatedFile {
  safeFilename: string;
  buffer: Buffer;
  mimeType: string;
  sizeBytes: number;
}

const BLOCKED_EXTENSIONS = new Set([
  '.exe', '.dll', '.so', '.dylib', '.bin',
  '.php', '.phtml', '.php3', '.php4', '.php5', '.php7', '.phps',
  '.sh', '.bash', '.zsh', '.csh', '.ksh',
  '.bat', '.cmd', '.ps1', '.psm1', '.psd1',
  '.py', '.pyc', '.pyo', '.rb', '.pl', '.cgi',
  '.js', '.mjs', '.cjs', '.vbs', '.vbe', '.wsf', '.wsh', '.hta',
  '.jar', '.class',
  '.html', '.htm', '.xhtml', '.shtml',
  '.svg', '.svgz',
  '.asp', '.aspx', '.jsp', '.jspx',
  '.reg', '.inf', '.msi', '.msp', '.com', '.scr'
]);

const BLOCKED_MIME_PREFIXES = [
  'application/x-msdownload',
  'application/x-executable',
  'application/x-dosexec',
  'application/x-sharedlib',
  'application/x-shellscript',
  'application/x-bat',
  'application/x-php',
  'application/x-httpd-php',
  'application/javascript',
  'text/javascript',
  'text/html',
  'text/x-php',
  'text/x-shellscript',
  'text/x-python',
  'text/x-ruby',
  'text/x-perl',
  'image/svg+xml'
];

/**
 * Validiert Dateianhänge serverseitig nach dem Zero-Trust-Prinzip:
 * Der Server verlässt sich niemals auf vom Browser deklarierte Dateinamen oder MIME-Typen.
 * 
 * Geprüft werden:
 * 1. Base64-Integrität und maximale Dateigröße
 * 2. Pfad-Traversal und illegale Kontrollzeichen im Dateinamen
 * 3. Dateiendung gegen Blocklist (Ausführbare Dateien, Skripte, HTML, SVG)
 * 4. Magic-Bytes / Binär-Header (PE, ELF, Mach-O, Shebang, Java Bytecode)
 * 5. Text-Inhaltsanalyse auf Skripte, PHP-Tags und Web-Payloads
 * 6. Tiefe MIME-Erkennung via file-type
 */
export async function validateUploadedFile(params: {
  filename: string;
  declaredMimeType: string;
  dataB64?: string;
  data?: Buffer;
  maxSizeBytes?: number;
}): Promise<ValidatedFile> {
  let buffer: Buffer;
  try {
    buffer = params.data ?? Buffer.from(params.dataB64 || '', 'base64');
  } catch {
    throw { statusCode: 400, message: 'invalid_base64' };
  }
  const checked = await validateFileContent({ filename: params.filename, head: buffer.subarray(0, HEAD_BYTES), totalSize: buffer.length,
    maxSizeBytes: params.maxSizeBytes ?? 15 * 1024 * 1024, detect: () => fileTypeFromBuffer(buffer) });
  return { ...checked, buffer };
}

// Security-Audit R-29: grosse Uploads ohne Puffer in Dateigroesse pruefen. Gebraucht werden nur der
// Dateianfang (Magic Bytes, Skript-Muster) und fuer die Typerkennung ein Datenstrom -- file-type liest
// daraus nur so viel wie noetig (bei ZIP-basierten Formaten die Eintraege der Reihe nach).
export async function validateUploadedStream(params: {
  filename: string;
  totalSize: number;
  head: Buffer;
  open: () => AsyncIterable<Buffer>;
  maxSizeBytes: number;
}): Promise<Omit<ValidatedFile, 'buffer'>> {
  return validateFileContent({ filename: params.filename, head: params.head.subarray(0, HEAD_BYTES), totalSize: params.totalSize,
    maxSizeBytes: params.maxSizeBytes, detect: async () => {
      const stream = ReadableStream.from(params.open());
      try { return await fileTypeFromStream(stream); } finally { await stream.cancel().catch(() => {}); }
    } });
}

export const HEAD_BYTES = 8192;

async function validateFileContent(params: {
  filename: string;
  head: Buffer;
  totalSize: number;
  maxSizeBytes: number;
  detect: () => Promise<FileTypeResult | undefined>;
}): Promise<Omit<ValidatedFile, 'buffer'>> {
  const maxBytes = params.maxSizeBytes;

  // 1. Dateiname bereinigen und prüfen
  const rawFilename = (params.filename || '').trim();
  if (!rawFilename || rawFilename.length > 255) {
    throw { statusCode: 400, message: 'invalid_filename' };
  }

  // Pfad-Traversal und Kontrollzeichen strikt verbieten
  if (/[<>:"/\\|?*\x00-\x1F]/.test(rawFilename) || rawFilename.includes('..')) {
    throw { statusCode: 400, message: 'invalid_filename_characters' };
  }

  const safeFilename = rawFilename;
  const lowerName = safeFilename.toLowerCase();

  // Dateiendung ermitteln und gegen Blocklist abgleichen
  const lastDot = lowerName.lastIndexOf('.');
  const ext = lastDot >= 0 ? lowerName.slice(lastDot) : '';
  if (BLOCKED_EXTENSIONS.has(ext)) {
    throw { statusCode: 400, message: 'blocked_extension' };
  }

  // 2. Größenprüfung (der Dateianfang reicht fuer die folgenden Byte-Pruefungen)
  const buffer = params.head;
  if (params.totalSize === 0 || buffer.length === 0) {
    throw { statusCode: 400, message: 'file_empty' };
  }

  if (params.totalSize > maxBytes) {
    throw { statusCode: 413, message: 'file_too_large' };
  }

  // 3. Magic-Byte-Prüfungen auf Binärebene (unabhängig vom deklarierten Namen)
  // Windows PE (MZ)
  if (buffer.length >= 2 && buffer[0] === 0x4D && buffer[1] === 0x5A) {
    throw { statusCode: 400, message: 'blocked_executable_content' };
  }

  // Linux ELF (\x7fELF)
  if (buffer.length >= 4 && buffer[0] === 0x7F && buffer[1] === 0x45 && buffer[2] === 0x4C && buffer[3] === 0x46) {
    throw { statusCode: 400, message: 'blocked_executable_content' };
  }

  // Mach-O (macOS Executables)
  if (buffer.length >= 4) {
    const magic = buffer.readUInt32BE(0);
    if (magic === 0xFEEDFACE || magic === 0xFEEDFACF || magic === 0xCAFEBABE || magic === 0xBEBAFECA) {
      throw { statusCode: 400, message: 'blocked_executable_content' };
    }
  }

  // Shebang (Unix-Skripte #!)
  if (buffer.length >= 2 && buffer[0] === 0x23 && buffer[1] === 0x21) {
    throw { statusCode: 400, message: 'blocked_script_content' };
  }

  // 4. Inhaltsanalyse auf Skripte, PHP-Tags und Web-Payloads in den ersten 8 KB
  const headText = buffer.subarray(0, HEAD_BYTES).toString('utf8').toLowerCase();
  if (
    headText.includes('<?php') ||
    headText.includes('<?=') ||
    headText.includes('<script') ||
    headText.includes('javascript:') ||
    headText.includes('onload=') ||
    headText.includes('onerror=') ||
    headText.includes('xmlns="http://www.w3.org/2000/svg"') ||
    headText.includes('<svg') ||
    headText.includes('<!doctype html') ||
    headText.includes('<html')
  ) {
    throw { statusCode: 400, message: 'blocked_script_content' };
  }

  // 5. Tiefe MIME-Erkennung mit file-type & strikte Allowlist (B7)
  const detected = await params.detect();

  // Strikte Whitelist erlaubter Dokument-, Bild- und Textformate
  const ALLOWED_EXTENSIONS = new Map<string, string>([
    ['.pdf', 'application/pdf'],
    ['.png', 'image/png'],
    ['.jpg', 'image/jpeg'],
    ['.jpeg', 'image/jpeg'],
    ['.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    ['.odt', 'application/vnd.oasis.opendocument.text'],
    ['.ods', 'application/vnd.oasis.opendocument.spreadsheet'],
    ['.odp', 'application/vnd.oasis.opendocument.presentation'],
    ['.txt', 'text/plain'],
    ['.csv', 'text/csv'],
    ['.log', 'text/plain']
  ]);

  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw { statusCode: 400, message: 'extension_not_allowed' };
  }

  const expectedMime = ALLOWED_EXTENSIONS.get(ext)!;
  if (['.pptx', '.odt', '.ods', '.odp'].includes(ext) && detected?.mime !== expectedMime) {
    throw { statusCode: 400, message: 'content_mismatch' };
  }
  const isTextual = ['.txt', '.csv', '.log'].includes(ext);

  if (detected) {
    // Wenn file-type einen gefährlichen Typ erkennt -> sofort blockieren
    for (const blocked of BLOCKED_MIME_PREFIXES) {
      if (detected.mime.toLowerCase().startsWith(blocked)) {
        throw { statusCode: 400, message: 'blocked_detected_mime' };
      }
    }

    // Bei Binärdateien: Inhalt muss zur Dateiendung passen (docx/xlsx sind zip-Archive)
    const isOfficeZip = (ext === '.docx' || ext === '.xlsx') && detected.mime === 'application/zip';
    if (!isTextual && detected.mime !== expectedMime && !isOfficeZip) {
      throw { statusCode: 400, message: 'content_mismatch' };
    }
  } else if (!isTextual) {
    // Word-, PDF- oder Bilddatei ohne erkennbaren Inhalt dieser Art
    throw { statusCode: 400, message: 'content_mismatch' };
  }

  // Niemals den vom Browser übermittelten deklarierten MIME-Typ übernehmen
  const finalMime = expectedMime;

  return {
    safeFilename,
    mimeType: finalMime,
    sizeBytes: params.totalSize
  };
}
