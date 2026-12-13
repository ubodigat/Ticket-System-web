import { Kysely, MysqlAdapter, MysqlIntrospector, MysqlQueryCompiler, type CompiledQuery, type Driver } from 'kysely';
import type { Database } from '../../src/db/types.js';

// Kysely mit echtem MySQL-Compiler: schreibt jede Abfrage mit und antwortet mit vorgegebenen Zeilen.
// Prueft den erzeugten SQL-Text; das Verhalten einer echten MariaDB prueft tests/mariadb-security.mjs.
export function recordingDb(answer: (sql: string) => Record<string, unknown>[]) {
  const queries: CompiledQuery[] = [];
  const connection = {
    executeQuery: async (query: CompiledQuery) => { queries.push(query); return { rows: answer(query.sql) as any }; },
    async *streamQuery() { throw new Error('not supported'); }
  };
  const driver: Driver = { init: async () => {}, acquireConnection: async () => connection as any, beginTransaction: async () => {}, commitTransaction: async () => {},
    rollbackTransaction: async () => {}, releaseConnection: async () => {}, destroy: async () => {} };
  return { queries, db: new Kysely<Database>({ dialect: { createAdapter: () => new MysqlAdapter(), createDriver: () => driver,
    createIntrospector: kysely => new MysqlIntrospector(kysely), createQueryCompiler: () => new MysqlQueryCompiler() } }) };
}
