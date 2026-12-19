// Fertige Datei zum einmaligen Abholen: gebunden an das Konto, das sie erstellt hat, und nur kurz gueltig. So stehen
// Geheimnisse zur Datei in der Antwort der Erstellung (JSON) und nie in Kopfzeilen oder Adressen, die ein Proxy
// protokolliert.
import { randomUUID } from 'node:crypto';

export interface PendingDownload { uid: string; path: string; name: string; size: number }

export function createPendingDownloads(remove: (path: string) => Promise<unknown>, ttlMs: number) {
  const entries = new Map<string, PendingDownload & { timer: NodeJS.Timeout }>();
  const drop = (id: string): void => {
    const entry = entries.get(id);
    if (!entry) return;
    entries.delete(id);
    clearTimeout(entry.timer);
    void remove(entry.path);
  };
  return {
    // Je Konto wartet hoechstens eine Datei; eine neue ersetzt die nicht abgeholte.
    add(entry: PendingDownload): string {
      for (const [id, other] of entries) if (other.uid === entry.uid) drop(id);
      const id = randomUUID();
      entries.set(id, { ...entry, timer: setTimeout(() => drop(id), ttlMs).unref() });
      return id;
    },
    // Nimmt den Eintrag heraus. Danach ist der Aufrufer fuer das Loeschen der Datei zustaendig.
    take(id: string, uid: string): PendingDownload | null {
      const entry = entries.get(id);
      if (!entry || entry.uid !== uid) return null;
      entries.delete(id);
      clearTimeout(entry.timer);
      return { uid: entry.uid, path: entry.path, name: entry.name, size: entry.size };
    }
  };
}
