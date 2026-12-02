import type { Pool } from 'mysql2/promise';
import { withTransaction } from '../db/transaction.js';
import { DomainError } from '../errors.js';
import { blockPairsAmong, shareAMeeting } from '../repositories/blocks.js';
import {
  answerRequest,
  countOpenRequests,
  deleteRequest,
  findRequest,
  insertRequest,
  listContacts,
  listIncoming,
  listOutgoing,
  lockPeople,
  sharedMeetingTitles,
  type MessageRequestRecord,
} from '../repositories/messageRequests.js';

export const MAX_OPEN_REQUESTS = 20;
export const REQUEST_LIFETIME_DAYS = 30;
const MAX_TITLES = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

export type MessageRequestService = ReturnType<typeof createMessageRequestService>;

/**
 * Permission to send direct messages (ADR-008): one person asks, the other accepts or declines.
 *
 * The person who asked must not be able to tell "declined" or "blocked" from "not answered yet". So an
 * unaccepted request looks the same to them, ends 30 days after it was made, and counts toward their
 * limit, whatever the answer was.
 */
export function createMessageRequestService({ pool, now }: { pool: Pool; now: () => Date }) {
  const since = (): Date => new Date(now().getTime() - REQUEST_LIFETIME_DAYS * DAY_MS);
  const isOpen = (request: MessageRequestRecord): boolean =>
    request.status === 'accepted' || request.createdAt.getTime() > since().getTime();

  return {
    /**
     * Asks to message someone. If they already asked this user, it counts as accepting. Asking
     * again changes nothing. Unknown people, strangers and oneself get the same `not_found`.
     */
    request(userId: string, otherId: string): Promise<'pending' | 'accepted'> {
      if (userId === otherId) throw new DomainError('not_found');
      return withTransaction(pool, async (db) => {
        await lockPeople(db, userId, otherId);
        const found = await findRequest(db, userId, otherId);
        const current = found && isOpen(found) ? found : null;

        if (!current && !(await shareAMeeting(db, userId, otherId, { exceptCancelled: true }))) {
          throw new DomainError('not_found');
        }
        const blocks = await blockPairsAmong(db, [userId, otherId]);
        // Their own block, so saying so reveals nothing.
        if (blocks.some(([blocker]) => blocker === userId)) throw new DomainError('invalid_state');

        if (current?.status === 'accepted') return 'accepted';
        if (current?.requesterId === userId) return 'pending';
        if (current) {
          await answerRequest(db, userId, otherId, 'accepted', now());
          return 'accepted';
        }
        if ((await countOpenRequests(db, userId, since())) >= MAX_OPEN_REQUESTS) {
          throw new DomainError('request_limit_reached');
        }
        if (found) await deleteRequest(db, userId, otherId); // expired
        await insertRequest(db, userId, otherId, now());
        return 'pending';
      });
    },

    /** Accepts a pending request from `otherId`. Repeating it is harmless. */
    accept: (userId: string, otherId: string): Promise<void> => answer(userId, otherId, 'accepted'),

    /** Declines a pending request from `otherId`. Repeating it is harmless. */
    decline: (userId: string, otherId: string): Promise<void> =>
      answer(userId, otherId, 'declined'),

    async list(userId: string) {
      const [incoming, outgoing, contacts] = await Promise.all([
        listIncoming(pool, userId, since()),
        listOutgoing(pool, userId, since()),
        listContacts(pool, userId),
      ]);
      const titles = await sharedMeetingTitles(
        pool,
        userId,
        incoming.map((person) => person.userId),
      );
      return {
        incoming: incoming.map((person) => ({
          ...person,
          sharedMeetings: (titles.get(person.userId) ?? []).slice(0, MAX_TITLES),
        })),
        outgoing,
        contacts,
      };
    },
  };

  function answer(userId: string, otherId: string, status: 'accepted' | 'declined'): Promise<void> {
    return withTransaction(pool, async (db) => {
      await lockPeople(db, userId, otherId);
      const request = await findRequest(db, userId, otherId);
      if (!request || request.recipientId !== userId || !isOpen(request)) {
        throw new DomainError('not_found');
      }
      const blocks = await blockPairsAmong(db, [userId, otherId]);
      if (blocks.some(([blocker]) => blocker === userId)) throw new DomainError('invalid_state');
      if (request.status === status) return;
      if (request.status !== 'pending') throw new DomainError('invalid_state');
      await answerRequest(db, userId, otherId, status, now());
    });
  }
}
