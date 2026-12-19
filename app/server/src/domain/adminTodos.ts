import type { Kysely } from 'kysely';
import { randomUUID } from 'node:crypto';
import type { Database } from '../db/types.js';
import type { Env } from '../config/env.js';
import type { KeyProvider } from '../crypto/keyProvider.js';
import { ensureDek } from '../crypto/dekService.js';
import { fieldCipher } from '../crypto/fieldCrypto.js';
import { mysqlTimestamp } from '../db/date.js';
import { queueUserMail } from '../mail/queue.js';
import { bilingual, localize, userLanguage } from './userLanguage.js';

export interface TodoDeps { env: Env; keyProvider: KeyProvider }
export function todoContext(deps: TodoDeps, tableName: string, fieldName: string, recordId: string) {
  return { installationId: deps.env.INSTALLATION_ID, tableName, fieldName, recordId };
}

// Call within a transaction: the task, shared lists and notifications must commit together.
export async function insertAdminTodo(db: Kysely<Database>, deps: TodoDeps,
  actor: { uid: string; username: string }, data: { content: string; due_at?: string | null | undefined; recipient_ids: string[] }, strict = true) {
  const ids = [...new Set([actor.uid, ...data.recipient_ids])];
  const recipients = await db.selectFrom('users').select(['id', 'username']).where('id', 'in', ids)
    .where('role', 'in', ['admin', 'superadmin']).where('account_archived', '=', false).execute();
  if ((strict && recipients.length !== ids.length) || !recipients.some(r => r.id === actor.uid)) {
    throw { statusCode: 400, message: 'invalid_recipient' };
  }
  const id = randomUUID();
  const dek = await ensureDek(db, deps.keyProvider, 'admin_todos.content');
  await db.insertInto('admin_todos').values({ id, created_by_user_id: actor.uid, done: false,
    due_at: data.due_at ? mysqlTimestamp(new Date(data.due_at)) : null,
    content: fieldCipher.encryptField(data.content, dek, todoContext(deps, 'admin_todos', 'content', id)) }).execute();
  await db.insertInto('admin_todo_members').values(recipients.map(r => ({ todo_id: id, user_id: r.id, hidden: false }))).execute();
  const others = recipients.filter(r => r.id !== actor.uid);
  if (others.length) {
    const notificationDek = await ensureDek(db, deps.keyProvider, 'notifications.message');
    const excerpt = data.content.slice(0, 1000);
    const text = bilingual(`${actor.username} hat dir eine Aufgabe zugewiesen: ${excerpt}`, `${actor.username} assigned a task to you: ${excerpt}`);
    // Jede Person bekommt den Hinweis in ihrer eingestellten Sprache.
    const languages = new Map(await Promise.all(others.map(async r => [r.id, await userLanguage({ db, ...deps }, r.id)] as const)));
    await db.insertInto('notifications').values(others.map(r => {
      const notificationId = randomUUID();
      return { id: notificationId, recipient_user_id: r.id, recipient_username: r.username,
        type: 'todo_assigned', ticket_id: null, ticket_number: null, is_read: false,
        message: fieldCipher.encryptField(localize(text, languages.get(r.id) ?? 'de'),
          notificationDek, todoContext(deps, 'notifications', 'message', notificationId)) };
    })).execute();
    for (const recipient of others) {
      await queueUserMail({ db, ...deps }, recipient.id, bilingual('Neue Aufgabe', 'New task'), text, 'todo_assigned');
    }
  }
  return id;
}
