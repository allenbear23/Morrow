// Cron keep-alive for the external bridge on Render's free tier.
// Render free web services sleep after ~15 minutes without traffic, which drops
// the LINE session. A dedicated */10 cron pings the public /health endpoint
// (no bearer token, no cookies) to keep the bridge warm.

import { getSetting } from '../db/repositories.ts';
import { readEnvString, type WorkerEnv } from '../env.ts';
import { normalizeBridgeBaseUrl } from './secondaryBotBridge.ts';

/** Cron expression for the bridge keep-alive trigger (every 10 minutes). */
export const BRIDGE_KEEPALIVE_CRON = '*/10 * * * *';

/**
 * Ping `${SECONDARY_BOT_URL}/health`. Returns true only on a 2xx response.
 * Never throws; disabled secondary bot, unset/invalid URL, network errors and timeouts return false.
 *
 * Default timeout (20s) covers a Render free-tier cold start (~8-60s) so the
 * first ping after a restart actually completes instead of aborting mid-boot.
 */
export async function pingBridgeHealth(env: WorkerEnv, timeoutMs = 20_000): Promise<boolean> {
  if (readEnvString(env, 'SECONDARY_BOT_ENABLED') === '0') return false;
  const envBridgeUrl = readEnvString(env, 'SECONDARY_BOT_URL');
  let dbBridgeUrl = '';
  if (env.DB) {
    const enabled = await getSetting(env, 'secondary_bot_enabled').catch(() => null);
    if (enabled === '0') return false;
    if (!envBridgeUrl) {
      dbBridgeUrl = (await getSetting(env, 'secondary_bot_url').catch(() => null)) ?? '';
    }
  }

  const base = normalizeBridgeBaseUrl(envBridgeUrl || dbBridgeUrl);
  if (!base) return false;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // Workers' RequestInit type omits `credentials`, but the runtime accepts it.
    const init: RequestInit & { credentials: 'omit' } = {
      method: 'GET',
      // Never follow redirects or attach ambient cookies; health needs no auth.
      // NOTE: Cloudflare Workers rejects the 'error' redirect mode unless the
      // `fetch_redirect_error` compatibility flag is enabled (it throws a
      // TypeError before any request is sent). `manual` never follows the
      // redirect and still yields a non-2xx response, so resp.ok stays false.
      redirect: 'manual',
      credentials: 'omit',
      signal: controller.signal,
    };
    const resp = await fetch(`${base}/health`, init);
    try {
      await resp.body?.cancel();
    } catch {
      /* ignore body cancel failures */
    }
    return resp.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
