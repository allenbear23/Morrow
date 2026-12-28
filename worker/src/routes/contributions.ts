import { Hono } from 'hono';
import {
  LeaderboardResponseSchema,
  RevokeContributionRequestSchema,
  RevokeContributionResponseSchema,
} from '../../../shared/contracts.ts';
import { queryLeaderboard, revokeContributions } from '../db/repositories.ts';
import { createRateLimiter, requireAuth, type AppEnv } from '../security.ts';
import {
  LEADERBOARD_EDGE_CACHE_POLICY,
  edgeJsonResponse,
  invalidateLeaderboardCache,
  leaderboardCacheKey,
  serveWithEdgeCache,
} from '../services/edgeCache.ts';
import { parseJsonBody } from './validate.ts';

export function createContributionRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  const writeLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 60,
    message: '資料變更操作過於頻繁，請稍後再試',
  });

  router.get('/api/leaderboard', requireAuth, async (c) => {
    const rawPeriod = c.req.query('period');
    const period: 'week' | 'all' = rawPeriod === 'week' ? 'week' : 'all';

    return serveWithEdgeCache(c, {
      key: leaderboardCacheKey(period),
      policy: LEADERBOARD_EDGE_CACHE_POLICY,
      origin: async () => {
        const data = await queryLeaderboard(c.env, period);
        return edgeJsonResponse(
          LeaderboardResponseSchema.parse({
            success: true,
            period,
            rules: {
              exam: 3,
              homework: 2,
              bring: 2,
              other: 1,
            },
            data,
          })
        );
      },
    });
  });

  router.post('/api/contributions/revoke', writeLimiter, requireAuth, async (c) => {
    c.header('Cache-Control', 'no-store');
    const parsed = await parseJsonBody(c, RevokeContributionRequestSchema);
    if (!parsed.ok) return parsed.response;

    const user = c.get('user')!;
    const allowedItems = user.isAdmin
      ? parsed.data.items
      : parsed.data.items.filter(
          (item) => (item.author?.userId ?? '').trim() === user.userId
        );

    if (allowedItems.length === 0) {
      return c.json(
        {
          success: false,
          error: '權限不足：無法回收其他成員之貢獻積分',
          code: 'FORBIDDEN',
        },
        403
      );
    }

    const result = await revokeContributions(c.env, allowedItems);
    if (result.removed > 0) {
      await invalidateLeaderboardCache();
    }
    return c.json(
      RevokeContributionResponseSchema.parse({
        success: true,
        removed: result.removed,
      })
    );
  });

  return router;
}
