import { describe, expect, it } from 'vitest';
import { currentTicketSequence, sequenceOf, withTicketSequence } from '../src/domain/ticketCounter.js';
import { memoryDb } from './helpers/memoryDb.js';

describe('laufende Ticketnummer', () => {
  it('liest die letzte Zifferngruppe unabhaengig von der Vorlage', () => {
    expect(['IT-2026-00042', '00007', 'SUP-9', '', null, 'ohne'].map(sequenceOf)).toEqual([42, 7, 9, 0, 0, 0]);
  });

  it('beginnt beim Bestand und vergibt gleichzeitigen Anfragen verschiedene Nummern', async () => {
    const tables: Record<string, any[]> = { tickets: [{ id: 'x', ticket_number: 'IT-2026-00041' }] };
    const db = memoryDb(tables);
    expect(await currentTicketSequence(db)).toBe(41);
    // Zaehler anlegen (gleichzeitiges Anlegen prueft tests/mariadb-security.mjs gegen eine echte Datenbank).
    expect(await withTicketSequence(db, async (_trx, sequence) => sequence)).toBe(42);
    const numbers = await Promise.all(Array.from({ length: 20 }, () => withTicketSequence(db, async (trx, sequence) => {
      await trx.insertInto('tickets').values({ id: String(sequence), ticket_number: `IT-2027-${sequence}` } as any).execute();
      return sequence;
    })));
    expect([...numbers].sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, index) => 43 + index));
    expect(await currentTicketSequence(db)).toBe(62);
  });

  it('verbraucht keine Nummer, wenn das Anlegen scheitert', async () => {
    const tables: Record<string, any[]> = { tickets: [], counters: [{ name: 'ticket', value: 5 }] };
    const db = memoryDb(tables);
    await expect(withTicketSequence(db, async () => { throw new Error('kaputt'); })).rejects.toThrow('kaputt');
    expect(await currentTicketSequence(db)).toBe(5);
  });

  it('gibt nach wiederholt belegter Nummer auf statt endlos zu laufen', async () => {
    const db = memoryDb({ tickets: [{ id: 'x', ticket_number: '9' }], counters: [{ name: 'ticket', value: 5 }] });
    let calls = 0;
    await expect(withTicketSequence(db, async () => { calls++; throw Object.assign(new Error("Duplicate entry for key 'ticket_number'"), { code: 'ER_DUP_ENTRY' }); }))
      .rejects.toThrow('ticket_number');
    expect(calls).toBe(3);
  });
});
