import { Router } from 'express';
import type { AuthService } from '../../services/authService.js';
import type { BlockService } from '../../services/blockService.js';
import { noStore } from '../middleware/noStore.js';
import type { RateLimiters } from '../middleware/rateLimits.js';
import { getAuthenticatedUserId, requireAuth } from '../middleware/requireAuth.js';
import { blockParamsSchema } from '../schemas/blocks.js';
import { parseParams } from '../validation.js';

export type BlockRouterDependencies = {
  auth: AuthService;
  blocks: BlockService;
  limiters: RateLimiters;
};

/** The signed-in user's own blocks (ADR-008). Nobody can see who blocked them. */
export function createBlockRouter({ auth, blocks, limiters }: BlockRouterDependencies): Router {
  const router = Router();
  router.use(requireAuth(auth));
  router.use(noStore); // responses name other people

  router.get('/', async (_req, res) => {
    const items = await blocks.list(getAuthenticatedUserId(res));
    res.json({
      items: items.map((item) => ({
        id: item.userId,
        displayName: item.displayName,
        blockedAt: item.blockedAt.toISOString(),
      })),
    });
  });

  router.put('/:userId', limiters.block, async (req, res) => {
    const { userId } = parseParams(blockParamsSchema, req.params);
    await blocks.block(getAuthenticatedUserId(res), userId);
    res.status(204).end();
  });

  router.delete('/:userId', limiters.block, async (req, res) => {
    const { userId } = parseParams(blockParamsSchema, req.params);
    await blocks.unblock(getAuthenticatedUserId(res), userId);
    res.status(204).end();
  });

  return router;
}
