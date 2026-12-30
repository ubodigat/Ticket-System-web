import { describe, expect, it } from 'vitest';
import { DummyDriver, Kysely, MysqlAdapter, MysqlIntrospector, MysqlQueryCompiler } from 'kysely';
import type { Database } from '../src/db/types.js';
import { afterCursor, decodeCursor, encodeCursor, ticketListSchema, visibleTickets } from '../src/domain/ticketQuery.js';
import type { TicketScope } from '../src/domain/ticketAccess.js';

const db = new Kysely<Database>({ dialect: { createAdapter: () => new MysqlAdapter(), createDriver: () => new DummyDriver(),
  createIntrospector: kysely => new MysqlIntrospector(kysely), createQueryCompiler: () => new MysqlQueryCompiler() } });
const compile = (scope: TicketScope) => {
  const visible = visibleTickets(scope);
  return visible ? db.selectFrom('tickets').select('id').where(visible).compile() : null;
};
const scope = (role: string, extra: Partial<TicketScope> = {}): TicketScope =>
  ({ uid: 'me', role, all: false, visibleGroupIds: new Set<string>(), participantTicketIds: new Set<string>(), ...extra }) as TicketScope;

describe('Sichtbarkeit in der Datenbankabfrage', () => {
  it('zeigt normalen Konten ausschliesslich eigene Tickets', () => {
    const query = compile(scope('user', { visibleGroupIds: new Set(['it']), participantTicketIds: new Set(['t-9']) }))!;
    expect(query.sql).toBe('select `id` from `tickets` where `tickets`.`created_by_user_id` = ?');
    expect(query.parameters).toEqual(['me']);
  });

  it('beruecksichtigt bei Admins Gruppen, Zuweisung, Beteiligung und Tickets ohne Gruppe', () => {
    const query = compile(scope('admin', { visibleGroupIds: new Set(['it']), participantTicketIds: new Set(['t-9']) }))!;
    expect(query.sql).toContain('`tickets`.`assigned_to_user_id` = ?');
    expect(query.sql).toContain('`tickets`.`assigned_group_id` in (?)');
    expect(query.sql).toContain('`tickets`.`id` in (?)');
    expect(query.sql).toContain('`tickets`.`assigned_group_id` is null and');
    expect(query.parameters).toEqual(['me', 'me', 't-9', 'it', '', 'Allgemein']);
  });

  it('erzeugt ohne Gruppen und Beteiligungen kein leeres IN ()', () => {
    expect(compile(scope('admin'))!.sql).not.toContain('in ()');
  });

  it('schraenkt nur mit vollem Zugriff nicht ein', () => {
    expect(compile(scope('superadmin', { all: true }))).toBeNull();
  });
});

describe('Blaettern', () => {
  it('liest nur eigene Cursor und lehnt alles andere ab', () => {
    const cursor = encodeCursor(new Date('2026-12-13T10:00:00.000Z'), 'a-1');
    expect(decodeCursor(cursor)).toEqual({ at: '2026-12-13T10:00:00.000Z', id: 'a-1' });
    const forged = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    for (const value of ['', '%%%', forged({}), forged(['kein Datum', 'a']), forged(['2026-12-13', "a' OR 1=1"]), forged([1, 'a']), forged(['2026-12-13'])]) {
      expect(decodeCursor(value), value).toBeNull();
    }
  });

  it('geht bei gleichem Zeitpunkt ueber die ID weiter -- kein Ticket doppelt oder uebersprungen', () => {
    const query = db.selectFrom('tickets').select('id').where(afterCursor('tickets.created_at', { at: '2026-12-13T10:00:00.000Z', id: 'b' })).compile();
    expect(query.sql).toContain('(`tickets`.`created_at` < ? or (`tickets`.`created_at` = ? and `tickets`.`id` < ?))');
    expect(query.parameters).toEqual([new Date('2026-12-13T10:00:00.000Z'), new Date('2026-12-13T10:00:00.000Z'), 'b']);
  });

  it('begrenzt die Seitengroesse', () => {
    expect(ticketListSchema.parse({}).limit).toBe(200);
    expect(ticketListSchema.parse({ limit: '500' }).limit).toBe(500);
    expect(ticketListSchema.safeParse({ limit: '501' }).success).toBe(false);
    expect(ticketListSchema.safeParse({ cursor: 'x' }).success).toBe(false);
    expect(ticketListSchema.safeParse({ foo: '1' }).success).toBe(false);
    expect(ticketListSchema.parse({ priority: 'Hoch', category: 'IT', location_id: '123e4567-e89b-42d3-a456-426614174000' }))
      .toMatchObject({ priority: 'Hoch', category: 'IT', location_id: '123e4567-e89b-42d3-a456-426614174000' });
    expect(ticketListSchema.safeParse({ location_id: 'not-an-id' }).success).toBe(false);
  });
});
