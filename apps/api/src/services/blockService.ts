import type { Pool } from 'mysql2/promise';
import { DomainError } from '../errors.js';
import type { MeetingEvents } from '../meetingEvents.js';
import {
  blockPairsAmong,
  deleteBlock,
  insertBlock,
  listBlocks,
  shareAMeeting,
  type BlockRecord,
} from '../repositories/blocks.js';
import { findRequest } from '../repositories/messageRequests.js';

export type BlockService = ReturnType<typeof createBlockService>;

/**
 * Blocking between users (ADR-008). A user can block anyone they share a meeting with, in any state,
 * or have a message request with (it can outlive the meeting), and unblock at any time. The blocked person is never told. Blocks are only read by the people who
 * made them and by the signaling server (to hide chat in calls).
 */
export function createBlockService({
  pool,
  now,
  events,
}: {
  pool: Pool;
  now: () => Date;
  events: MeetingEvents;
}) {
  return {
    /**
     * Blocks `targetId`. Unknown users, people the blocker has no link to, and the blocker
     * themselves all get the same `not_found`, so blocking cannot reveal whether an account exists.
     * Blocking again is harmless. Returns whether anything changed.
     */
    async block(blockerId: string, targetId: string): Promise<boolean> {
      const related =
        blockerId !== targetId &&
        ((await shareAMeeting(pool, blockerId, targetId)) ||
          (await findRequest(pool, blockerId, targetId)) !== null);
      if (!related) throw new DomainError('not_found');
      const created = await insertBlock(pool, blockerId, targetId, now());
      if (created) events.blockChanged(blockerId, targetId, true);
      return created;
    },

    /**
     * Removes a block if there is one. Always allowed; unblocking someone not blocked is harmless.
     * Returns whether anything changed.
     */
    async unblock(blockerId: string, targetId: string): Promise<boolean> {
      const removed = await deleteBlock(pool, blockerId, targetId);
      if (removed) events.blockChanged(blockerId, targetId, false);
      return removed;
    },

    list(blockerId: string): Promise<BlockRecord[]> {
      return listBlocks(pool, blockerId);
    },

    /** Blocks among a group of people (a call's room), as a lookup "did `viewer` block `other`?". */
    async relationAmong(
      userIds: readonly string[],
    ): Promise<(viewer: string, other: string) => boolean> {
      const pairs = new Set(
        (await blockPairsAmong(pool, [...new Set(userIds)])).map(([a, b]) => `${a}|${b}`),
      );
      return (viewer, other) => pairs.has(`${viewer}|${other}`);
    },
  };
}
