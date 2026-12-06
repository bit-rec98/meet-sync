import { Router } from 'express';
import type { AuthService } from '../../services/authService.js';
import type { MessageRequestService } from '../../services/messageRequestService.js';
import { noStore } from '../middleware/noStore.js';
import type { RateLimiters } from '../middleware/rateLimits.js';
import { getAuthenticatedUserId, requireAuth } from '../middleware/requireAuth.js';
import { messageRequestParamsSchema } from '../schemas/messageRequests.js';
import { parseParams } from '../validation.js';

export type MessageRequestRouterDependencies = {
  auth: AuthService;
  messageRequests: MessageRequestService;
  limiters: RateLimiters;
};

/** Asking to send direct messages, and answering (ADR-008). Requests carry no text. */
export function createMessageRequestRouter({
  auth,
  messageRequests,
  limiters,
}: MessageRequestRouterDependencies): Router {
  const router = Router();
  router.use(requireAuth(auth));
  router.use(noStore); // responses name other people

  router.get('/', async (_req, res) => {
    const { incoming, outgoing, contacts } = await messageRequests.list(
      getAuthenticatedUserId(res),
    );
    res.json({
      incoming: incoming.map((item) => ({
        id: item.userId,
        displayName: item.displayName,
        requestedAt: item.createdAt.toISOString(),
        sharedMeetings: item.sharedMeetings,
      })),
      outgoing: outgoing.map((item) => ({
        id: item.userId,
        displayName: item.displayName,
        requestedAt: item.createdAt.toISOString(),
      })),
      contacts: contacts.map((item) => ({ id: item.userId, displayName: item.displayName })),
    });
  });

  router.put('/:userId', limiters.messageRequest, async (req, res) => {
    const { userId } = parseParams(messageRequestParamsSchema, req.params);
    const status = await messageRequests.request(getAuthenticatedUserId(res), userId);
    res.json({ status });
  });

  router.post('/:userId/accept', limiters.messageRequest, async (req, res) => {
    const { userId } = parseParams(messageRequestParamsSchema, req.params);
    await messageRequests.accept(getAuthenticatedUserId(res), userId);
    res.status(204).end();
  });

  router.post('/:userId/decline', limiters.messageRequest, async (req, res) => {
    const { userId } = parseParams(messageRequestParamsSchema, req.params);
    await messageRequests.decline(getAuthenticatedUserId(res), userId);
    res.status(204).end();
  });

  return router;
}
