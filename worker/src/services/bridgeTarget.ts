// Resolve an admin/official LINE group id into a bridge-friendly group target.

import { listLineGroups } from '../db/repositories.ts';
import type { WorkerEnv } from '../env.ts';

// Official LINE group ids are uppercase `C` plus 32 hex characters. Bridge chat
// mids use lowercase `c`/`u`/`r`, so requiring uppercase `C` avoids rewriting a
// bridge mid that happens to use hex characters.
export const OFFICIAL_LINE_GROUP_ID_PATTERN = /^C[0-9a-fA-F]{32}$/;

// Bridge group mids are lowercase `c` plus 32 hex characters. The official LINE
// API cannot deliver to these mids, so they may only be used through the secondary
// bridge; the lowercase `c` keeps them distinct from official `C…` group ids.
export const BRIDGE_GROUP_ID_PATTERN = /^c[0-9a-fA-F]{32}$/;

/**
 * The Render bridge has an empty local line_groups table, so it cannot resolve
 * official LINE `C…` group ids. Translate a known official id to its D1-stored
 * group name; leave names/mids and unmapped ids untouched so callers can decide
 * whether to attempt the bridge or fall back to the official push.
 */
export async function resolveBridgeTargetName(
  env: WorkerEnv,
  rawTarget: string
): Promise<string> {
  const target = rawTarget.trim();
  if (!OFFICIAL_LINE_GROUP_ID_PATTERN.test(target)) {
    return target;
  }
  try {
    const groups = await listLineGroups(env);
    const match = groups.find(
      (g) => g.group_id.trim().toLowerCase() === target.toLowerCase()
    );
    const groupName = match?.group_name?.trim() ?? '';
    return groupName || target;
  } catch {
    return target;
  }
}
