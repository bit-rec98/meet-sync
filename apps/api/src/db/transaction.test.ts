import { randomUUID } from 'node:crypto';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { clearAllTables, createTestPool } from '../test/database.js';
import { withTransaction } from './transaction.js';

const pool: Pool = createTestPool();

async function insertUser(): Promise<void> {
  await pool.execute(
    'INSERT INTO users (id, email, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, UTC_TIMESTAMP(3))',
    [randomUUID(), `${randomUUID()}@example.test`, 'Test User', 'not-a-real-hash'],
  );
}

async function countUsers(db: Pick<Pool, 'query'>): Promise<number> {
  const [rows] = await db.query<RowDataPacket[]>('SELECT COUNT(*) AS n FROM users');
  return Number(rows[0]?.['n']);
}

describe('withTransaction', () => {
  beforeEach(() => clearAllTables(pool));
  afterAll(() => pool.end());

  it('sees rows other transactions commit meanwhile (READ COMMITTED), so checks are current', async () => {
    const [before, after] = await withTransaction(pool, async (connection) => {
      const first = await countUsers(connection);
      await insertUser(); // another connection, committed at once
      return [first, await countUsers(connection)];
    });
    expect(after).toBe(before + 1);
  });

  it('commits the work when it succeeds and rolls it back when it throws', async () => {
    await withTransaction(pool, (connection) =>
      connection.execute(
        'INSERT INTO users (id, email, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, UTC_TIMESTAMP(3))',
        [randomUUID(), 'kept@example.test', 'Kept', 'not-a-real-hash'],
      ),
    );
    await expect(
      withTransaction(pool, async (connection) => {
        await connection.execute(
          'INSERT INTO users (id, email, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, UTC_TIMESTAMP(3))',
          [randomUUID(), 'dropped@example.test', 'Dropped', 'not-a-real-hash'],
        );
        throw new Error('stop');
      }),
    ).rejects.toThrow('stop');
    expect(await countUsers(pool)).toBe(1);
  });
});
