// Route test double, not a replacement for the MariaDB migration/integration job.
export function memoryDb(tables: Record<string, any[]>) {
  const expression: any = (key: string, op: string, value: any) => (row: any) => {
    if (op === '=' || op === 'is') return row[key] === value;
    if (op === '<') return row[key] < value;
    if (op === '>') return row[key] > value;
    if (op === '>=') return row[key] >= value;
    if (op === '<=') return row[key] <= value;
    if (op === 'is not') return row[key] !== value;
    if (op === '!=') return row[key] !== value;
    if (op === 'in') return Array.isArray(value) && value.includes(row[key]);
    throw new Error('Unsupported test operator ' + op);
  };
  expression.or = (parts: any[]) => (row: any) => parts.some(part => part(row));
  expression.and = (parts: any[]) => (row: any) => parts.every(part => part(row));
  function query(table: string, operation: string) {
    const [tableName, alias = table] = table.split(/\s+as\s+/i);
    tables[tableName!] ||= []; const predicates: any[] = []; let values: any; let duplicate: any;
    const joins: Array<{ table: string; alias: string; left: string; right: string; outer: boolean }> = [];
    let columns: string[] = []; let maxRows: number | null = null;
    const qualify = (name: string, row: any) => Object.fromEntries(Object.entries(row).map(([key, value]) => [`${name}.${key}`, value]));
    const rows = () => {
      let candidates = tables[tableName!]!.map(row => alias === tableName ? row : ({ ...row, ...qualify(alias!, row) }));
      for (const join of joins) candidates = candidates.flatMap(row => {
        const matches = (tables[join.table] ?? []).flatMap(other => {
          const combined = { ...row, ...qualify(join.alias, other) };
          return combined[join.left] === combined[join.right] ? [combined] : [];
        });
        return matches.length ? matches : join.outer ? [row] : [];
      });
      const matched = candidates.filter(row => predicates.every(predicate => predicate(row)));
      return operation === 'select' && maxRows !== null ? matched.slice(0, maxRows) : matched;
    };
    const execute = async () => {
      if (operation === 'select') return joins.length && columns.length ? rows().map(row => ({
        ...Object.fromEntries(Object.entries(row).filter(([key]) => !key.includes('.'))),
        ...Object.fromEntries(columns.map(column => {
          const [key, alias] = column.split(/\s+as\s+/i);
          return [alias ?? key!.split('.').pop()!, row[key!]];
        }))
      })) : rows();
      if (operation === 'insert') {
        const previous = duplicate && tables[tableName!]!.find(row => tableName === 'user_preferences' ? row.user_id === values.user_id : row.id === values.id);
        if (previous) Object.assign(previous, duplicate);
        else tables[tableName!]!.push({ created_at: new Date(), ...values });
        return [{ numInsertedOrUpdatedRows: 1n }];
      }
      const selected = rows();
      if (operation === 'update') selected.forEach(row => Object.assign(row, values));
      if (operation === 'delete') tables[tableName!] = tables[tableName!]!.filter(row => !selected.includes(row));
      return [{ numUpdatedRows: BigInt(selected.length), numDeletedRows: BigInt(selected.length) }];
    };
    const chain: any = { select: (selection: string | string[]) => { columns.push(...(Array.isArray(selection) ? selection : [selection])); return chain; },
      innerJoin: (joined: string, left: string, right: string) => { const [name, alias = name] = joined.split(/\s+as\s+/i); joins.push({ table: name!, alias: alias!, left, right, outer: false }); return chain; },
      leftJoin: (joined: string, left: string, right: string) => { const [name, alias = name] = joined.split(/\s+as\s+/i); joins.push({ table: name!, alias: alias!, left, right, outer: true }); return chain; },
      selectAll: () => chain, orderBy: () => chain, forUpdate: () => chain, limit: (count: number) => { maxRows = count; return chain; },
      where: (...args: any[]) => { predicates.push(typeof args[0] === 'function' ? args[0](expression) : expression(...args)); return chain; },
      values: (value: any) => { values = value; return chain; }, set: (value: any) => { values = value; return chain; },
      onDuplicateKeyUpdate: (value: any) => { duplicate = value; return chain; }, execute,
      executeTakeFirst: async () => (await execute())[0], executeTakeFirstOrThrow: async () => { const row = (await execute())[0]; if (!row) throw new Error('Row missing'); return row; } };
    return chain;
  }
  const db: any = { selectFrom: (table: string) => query(table, 'select'), insertInto: (table: string) => query(table, 'insert'),
    updateTable: (table: string) => query(table, 'update'), deleteFrom: (table: string) => query(table, 'delete') };
  let tail = Promise.resolve();
  db.transaction = () => ({ execute: (fn: any) => {
    const operation = tail.then(async () => {
      const snapshot = Object.fromEntries(Object.entries(tables).map(([key, rows]) => [key, rows.map(row => ({ ...row }))]));
      try { return await fn(db); } catch (error) { Object.keys(tables).forEach(key => delete tables[key]); Object.assign(tables, snapshot); throw error; }
    }); tail = operation.catch(() => {}); return operation;
  } });
  return db;
}
