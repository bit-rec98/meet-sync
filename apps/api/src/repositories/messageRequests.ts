import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { Executor } from '../db/executor.js';

export type MessageRequestStatus = 'pending' | 'accepted' | 'declined';

export type MessageRequestRecord = {
  requesterId: string;
  recipientId: string;
  status: MessageRequestStatus;
  createdAt: Date;
};

export type RequestWithPerson = {
  userId: string;
  displayName: string;
  createdAt: Date;
};

type RequestRow = RowDataPacket & {
  requester_id: string;
  recipient_id: string;
  status: MessageRequestStatus;
  created_at: Date;
};
type PersonRow = RowDataPacket & { user_id: string; display_name: string; created_at: Date };

const pairOf = (a: string, b: string): [string, string] => (a < b ? [a, b] : [b, a]);
const placeholders = (count: number): string => Array.from({ length: count }, () => '?').join(', ');
const toPerson = (row: PersonRow): RequestWithPerson => ({
  userId: row.user_id,
  displayName: row.display_name,
  createdAt: row.created_at,
});

/**
 * Locks both people's rows until the transaction ends, so changes to one pair, and one person's
 * count of open requests, happen one after another.
 */
export async function lockPeople(db: Executor, a: string, b: string): Promise<void> {
  await db.execute('SELECT id FROM users WHERE id IN (?, ?) ORDER BY id FOR UPDATE', pairOf(a, b));
}

export async function findRequest(
  db: Executor,
  a: string,
  b: string,
): Promise<MessageRequestRecord | null> {
  const [rows] = await db.execute<RequestRow[]>(
    `SELECT requester_id, recipient_id, status, created_at FROM message_requests
      WHERE pair_low = ? AND pair_high = ?`,
    pairOf(a, b),
  );
  const row = rows[0];
  return row
    ? {
        requesterId: row.requester_id,
        recipientId: row.recipient_id,
        status: row.status,
        createdAt: row.created_at,
      }
    : null;
}

export async function insertRequest(
  db: Executor,
  requesterId: string,
  recipientId: string,
  createdAt: Date,
): Promise<void> {
  await db.execute<ResultSetHeader>(
    `INSERT INTO message_requests (pair_low, pair_high, requester_id, recipient_id, status, created_at)
     VALUES (?, ?, ?, ?, 'pending', ?)`,
    [...pairOf(requesterId, recipientId), requesterId, recipientId, createdAt],
  );
}

export async function answerRequest(
  db: Executor,
  a: string,
  b: string,
  status: 'accepted' | 'declined',
  answeredAt: Date,
): Promise<void> {
  await db.execute<ResultSetHeader>(
    'UPDATE message_requests SET status = ?, answered_at = ? WHERE pair_low = ? AND pair_high = ?',
    [status, answeredAt, ...pairOf(a, b)],
  );
}

export async function deleteRequest(db: Executor, a: string, b: string): Promise<void> {
  await db.execute<ResultSetHeader>(
    'DELETE FROM message_requests WHERE pair_low = ? AND pair_high = ?',
    pairOf(a, b),
  );
}

/** Requests made after `since` and not accepted. Declined ones count, so a decline does not show. */
export async function countOpenRequests(
  db: Executor,
  requesterId: string,
  since: Date,
): Promise<number> {
  const [rows] = await db.execute<(RowDataPacket & { n: number | string })[]>(
    `SELECT COUNT(*) AS n FROM message_requests
      WHERE requester_id = ? AND status <> 'accepted' AND created_at > ?`,
    [requesterId, since],
  );
  return Number(rows[0]?.n ?? 0);
}

/** Pending requests to a user, newest first, without those from people they blocked. */
export async function listIncoming(
  db: Executor,
  userId: string,
  since: Date,
): Promise<RequestWithPerson[]> {
  const [rows] = await db.execute<PersonRow[]>(
    `SELECT r.requester_id AS user_id, u.display_name, r.created_at
       FROM message_requests r JOIN users u ON u.id = r.requester_id
      WHERE r.recipient_id = ? AND r.status = 'pending' AND r.created_at > ?
        AND NOT EXISTS (SELECT 1 FROM user_blocks b
                         WHERE b.blocker_id = r.recipient_id AND b.blocked_id = r.requester_id)
      ORDER BY r.created_at DESC LIMIT 100`,
    [userId, since],
  );
  return rows.map(toPerson);
}

/** A user's own open requests, newest first. Pending and declined are not told apart. */
export async function listOutgoing(
  db: Executor,
  userId: string,
  since: Date,
): Promise<RequestWithPerson[]> {
  const [rows] = await db.execute<PersonRow[]>(
    `SELECT r.recipient_id AS user_id, u.display_name, r.created_at
       FROM message_requests r JOIN users u ON u.id = r.recipient_id
      WHERE r.requester_id = ? AND r.status <> 'accepted' AND r.created_at > ?
      ORDER BY r.created_at DESC`,
    [userId, since],
  );
  return rows.map(toPerson);
}

/** People with an accepted request, by name. Blocks do not change this list. */
export async function listContacts(
  db: Executor,
  userId: string,
): Promise<{ userId: string; displayName: string }[]> {
  const [rows] = await db.execute<(RowDataPacket & { user_id: string; display_name: string })[]>(
    `SELECT u.id AS user_id, u.display_name
       FROM message_requests r
       JOIN users u ON u.id = IF(r.requester_id = ?, r.recipient_id, r.requester_id)
      WHERE (r.requester_id = ? OR r.recipient_id = ?) AND r.status = 'accepted'
      ORDER BY u.display_name, u.id`,
    [userId, userId, userId],
  );
  return rows.map((row) => ({ userId: row.user_id, displayName: row.display_name }));
}

/** Titles of the non-cancelled meetings `userId` shares with each of `others`. */
export async function sharedMeetingTitles(
  db: Executor,
  userId: string,
  others: readonly string[],
): Promise<Map<string, string[]>> {
  const titles = new Map<string, string[]>();
  if (others.length === 0) return titles;
  const list = placeholders(others.length);
  const mine = `m.status <> 'cancelled' AND (m.host_id = ? OR EXISTS (
    SELECT 1 FROM meeting_invitees me WHERE me.meeting_id = m.id AND me.user_id = ?))`;
  const [rows] = await db.execute<(RowDataPacket & { user_id: string; title: string })[]>(
    `SELECT m.host_id AS user_id, m.title, m.starts_at FROM meetings m
      WHERE m.host_id IN (${list}) AND ${mine}
      UNION
     SELECT i.user_id, m.title, m.starts_at FROM meeting_invitees i
       JOIN meetings m ON m.id = i.meeting_id
      WHERE i.user_id IN (${list}) AND ${mine}
      ORDER BY starts_at DESC`,
    [...others, userId, userId, ...others, userId, userId],
  );
  for (const row of rows) titles.set(row.user_id, [...(titles.get(row.user_id) ?? []), row.title]);
  return titles;
}
