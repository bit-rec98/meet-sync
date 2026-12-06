import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { Executor } from '../db/executor.js';

export type BlockRecord = { userId: string; displayName: string; blockedAt: Date };

const placeholders = (count: number): string => Array.from({ length: count }, () => '?').join(', ');

/** Returns true when a new block was saved, false when it already existed. */
export async function insertBlock(
  db: Executor,
  blockerId: string,
  blockedId: string,
  createdAt: Date,
): Promise<boolean> {
  const [result] = await db.execute<ResultSetHeader>(
    // Repeating a block keeps the original date.
    'INSERT INTO user_blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE blocker_id = blocker_id',
    [blockerId, blockedId, createdAt],
  );
  return result.affectedRows === 1;
}

/** Returns true when a block was removed. */
export async function deleteBlock(
  db: Executor,
  blockerId: string,
  blockedId: string,
): Promise<boolean> {
  const [result] = await db.execute<ResultSetHeader>(
    'DELETE FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?',
    [blockerId, blockedId],
  );
  return result.affectedRows > 0;
}

/** The people a user has blocked, most recent first. */
export async function listBlocks(db: Executor, blockerId: string): Promise<BlockRecord[]> {
  const [rows] = await db.execute<
    (RowDataPacket & { user_id: string; display_name: string; created_at: Date })[]
  >(
    `SELECT b.blocked_id AS user_id, u.display_name, b.created_at
       FROM user_blocks b JOIN users u ON u.id = b.blocked_id
      WHERE b.blocker_id = ?
      ORDER BY b.created_at DESC, u.display_name`,
    [blockerId],
  );
  return rows.map((row) => ({
    userId: row.user_id,
    displayName: row.display_name,
    blockedAt: row.created_at,
  }));
}

/** Every block in which both people are among `userIds`, as [blocker, blocked] pairs. */
export async function blockPairsAmong(
  db: Executor,
  userIds: readonly string[],
): Promise<[string, string][]> {
  if (userIds.length < 2) return [];
  const list = placeholders(userIds.length);
  const [rows] = await db.execute<(RowDataPacket & { blocker_id: string; blocked_id: string })[]>(
    `SELECT blocker_id, blocked_id FROM user_blocks
      WHERE blocker_id IN (${list}) AND blocked_id IN (${list})`,
    [...userIds, ...userIds],
  );
  return rows.map((row) => [row.blocker_id, row.blocked_id]);
}

/**
 * Whether two users are both part of at least one meeting (as host or invitee). Any state counts
 * for blocking; asking to message someone leaves out cancelled meetings (ADR-008).
 */
export async function shareAMeeting(
  db: Executor,
  userA: string,
  userB: string,
  options: { exceptCancelled?: boolean } = {},
): Promise<boolean> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT 1 AS found FROM meetings m
      WHERE (m.host_id = ? OR EXISTS (SELECT 1 FROM meeting_invitees i WHERE i.meeting_id = m.id AND i.user_id = ?))
        AND (m.host_id = ? OR EXISTS (SELECT 1 FROM meeting_invitees i WHERE i.meeting_id = m.id AND i.user_id = ?))
        ${options.exceptCancelled ? "AND m.status <> 'cancelled'" : ''}
      LIMIT 1`,
    [userA, userA, userB, userB],
  );
  return rows.length > 0;
}
