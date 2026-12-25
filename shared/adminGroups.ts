// Pure helpers for the admin push settings group picker: merge the official
// D1 groups with the groups the secondary bot bridge has joined, and resolve
// whatever value the form holds back to the option/value that should be saved.

export interface AdminGroupOption {
  readonly id: string;
  readonly name: string;
  readonly source: 'official' | 'bridge';
  readonly officialId: string | null;
}

export interface AdminGroupOfficialInput {
  readonly group_id: string;
  readonly group_name: string | null;
}

export interface AdminGroupBridgeInput {
  readonly id: string;
  readonly name: string;
}

export interface ResolvedAdminGroupTarget {
  readonly value: string;
  readonly kind: 'empty' | 'official' | 'bridge' | 'unknown';
  readonly option: AdminGroupOption | null;
}

const OFFICIAL_GROUP_ID = /^C[0-9a-fA-F]{32}$/;
// Bridge chat mids are lowercase `c` plus 32 hex characters. Official LINE
// group ids use uppercase `C`, so these can only be reached via the secondary bot.
export const BRIDGE_GROUP_ID_PATTERN = /^c[0-9a-fA-F]{32}$/;

export function normalizeGroupName(name: string | null | undefined): string {
  return String(name ?? '').trim().toLowerCase();
}

export function buildAdminGroupOptions(
  official: readonly AdminGroupOfficialInput[],
  bridge: readonly AdminGroupBridgeInput[]
): AdminGroupOption[] {
  const officialOptions: AdminGroupOption[] = [];
  const bridgeOptions: AdminGroupOption[] = [];
  const seenIds = new Set<string>();
  const officialNames = new Set<string>();

  for (const group of official) {
    const id = String(group.group_id ?? '').trim();
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    const rawName = String(group.group_name ?? '').trim();
    const name = rawName || id;
    officialOptions.push({
      id,
      name,
      source: 'official',
      officialId: id,
    });
    const normalizedName = normalizeGroupName(name);
    if (normalizedName) officialNames.add(normalizedName);
  }

  for (const group of bridge) {
    const id = String(group.id ?? '').trim();
    const name = String(group.name ?? '').trim();
    if (!id || !name) continue;
    if (seenIds.has(id)) continue;
    if (officialNames.has(normalizeGroupName(name))) continue;
    seenIds.add(id);
    bridgeOptions.push({
      id,
      name,
      source: 'bridge',
      officialId: null,
    });
  }

  return [...officialOptions, ...bridgeOptions];
}

export function resolveAdminGroupTarget(
  options: readonly AdminGroupOption[],
  bridge: readonly AdminGroupBridgeInput[],
  target: string | null | undefined
): ResolvedAdminGroupTarget {
  const trimmed = String(target ?? '').trim();
  if (!trimmed) {
    return { value: '', kind: 'empty', option: null };
  }

  const exact = options.find((option) => option.id === trimmed);
  if (exact) {
    return { value: exact.id, kind: exact.source, option: exact };
  }

  const lowerTarget = trimmed.toLowerCase();
  const bridgeMatch = bridge.find(
    (group) => String(group.id ?? '').trim().toLowerCase() === lowerTarget
  );
  if (bridgeMatch) {
    const bridgeId = String(bridgeMatch.id ?? '').trim();
    const bridgeName = normalizeGroupName(bridgeMatch.name);
    const officialMatch = options.find(
      (option) =>
        option.source === 'official' && normalizeGroupName(option.name) === bridgeName
    );
    if (officialMatch) {
      return { value: officialMatch.id, kind: 'official', option: officialMatch };
    }
    const existing = options.find((option) => option.id === bridgeId);
    if (existing) {
      return { value: existing.id, kind: existing.source, option: existing };
    }
    return { value: bridgeId, kind: 'bridge', option: null };
  }

  if (OFFICIAL_GROUP_ID.test(trimmed)) {
    return { value: trimmed, kind: 'official', option: null };
  }

  const normalizedTarget = normalizeGroupName(trimmed);
  const byName = options.find((option) => normalizeGroupName(option.name) === normalizedTarget);
  if (byName) {
    return { value: byName.id, kind: byName.source, option: byName };
  }

  return { value: trimmed, kind: 'unknown', option: null };
}

export interface AdminGroupTargetChoice {
  readonly lineGroupId: string;
  readonly secondaryTarget: string;
}

/**
 * Apply a picker choice to the two stored target fields without ever replacing
 * the class/login gate (`line_group_id`) with a secondary-only bridge target.
 */
export function applyAdminGroupTargetChoice(
  current: AdminGroupTargetChoice,
  resolved: ResolvedAdminGroupTarget,
  touched: boolean
): AdminGroupTargetChoice {
  if (!touched) return current;
  if (resolved.kind === 'empty') {
    // Clearing a secondary override while a class group is configured falls
    // back to following the class group instead of wiping the login gate.
    if (current.secondaryTarget.trim() && current.lineGroupId.trim()) {
      return { lineGroupId: current.lineGroupId, secondaryTarget: '' };
    }
    return { lineGroupId: '', secondaryTarget: '' };
  }
  if (resolved.kind === 'official') {
    return { lineGroupId: resolved.value, secondaryTarget: '' };
  }
  return { lineGroupId: current.lineGroupId, secondaryTarget: resolved.value };
}
