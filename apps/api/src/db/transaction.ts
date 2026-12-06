import type { Pool, PoolConnection } from 'mysql2/promise';

/**
 * Runs `work` in a transaction: commits when it resolves, rolls back when it throws, and always
 * returns the connection to the pool.
 *
 * READ COMMITTED: once a row is locked with FOR UPDATE, the reads that follow see what other
 * transactions have committed, so a check made under the lock (a count, an existing row) is
 * current. Under REPEATABLE READ, TiDB answers those reads from the snapshot taken when the
 * transaction began, and two requests at the same moment could both pass the same check.
 */
export async function withTransaction<T>(
  pool: Pool,
  work: (connection: PoolConnection) => Promise<T>,
): Promise<T> {
  const connection = await pool.getConnection();
  try {
    await connection.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED'); // next transaction only
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}
