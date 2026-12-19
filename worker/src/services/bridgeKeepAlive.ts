// Cron keep-alive for the external bridge on Render's free tier.
// Render free web services sleep after ~15 minutes without traffic, which drops
// the LINE session. A dedicated */10 cron pings the public /health endpoint
// (no bearer token, no cookies) to keep the bridge warm.

import { readEnvString, type WorkerEnv } from '../env.ts';
import { normalizeBridgeBaseUrl } from './secondaryBotBridge.ts';

/** Cron expression for the bridge keep-alive trigger (every 10 minutes). */
export const BRIDGE_KEEPALIVE_CRON = '*/10 * * * *';

/**
 * Ping `${SECONDARY_BOT_URL}/health`. Returns true only on a 2xx response.
 * Never throws; unset/invalid URL, network errors and timeouts return false.
 */
export async function pingBridgeHealth(env: WorkerEnv, timeoutMs = 8000): Promise<boolean> {
  const base = normalizeBridgeBaseUrl(readEnvString(env, 'SECONDARY_BOT_URL'));
  if (!base) return false;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // Workers' RequestInit type omits `credentials`, but the runtime accepts it.
    const init: RequestInit & { credentials: 'omit' } = {
      method: 'GET',
      // Never follow redirects or attach ambient cookies; health needs no auth.
      redirect: 'error',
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
