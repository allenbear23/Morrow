// D1 repository for the integrated song request module.
// Every mutating operation increments music_settings.version so polling clients
// can skip full queue reads when nothing has changed.

import type { WorkerEnv } from '../env.ts';
import type {
  MusicBannedUser,
  MusicHistoryItem,
  MusicQueueItem,
  MusicSearchResult,
  MusicSettings,
  MusicSongLeader,
  MusicUserLeader,
} from '../../../shared/contracts.ts';

interface MusicQueueRow {
  id: number;
  video_id: string;
  title: string;
  channel: string;
  thumbnail: string;
  requester_id: string;
  requester_name: string;
  requester_picture: string;
  votes: number;
  voted_ids: string;
  vote_started_at: number | null;
  sort_order: number;
  created_at: string;
}

interface MusicSettingsRow {
  skip_threshold: number;
  vote_timeout_sec: number;
  volume: number;
  version: number;
}

interface MusicHistoryRow {
  id: number;
  video_id: string;
  title: string;
  channel: string;
  thumbnail: string;
  requester_id: string;
  requester_name: string;
  played_at: string;
}

interface MusicSongRow {
  video_id: string;
  title: string;
  channel: string;
  thumbnail: string;
  request_count: number;
}

interface MusicUserRow {
  user_id: string;
  display_name: string;
  picture_url: string;
  request_count: number;
  banned_until: number | null;
}

const DEFAULT_SETTINGS: MusicSettings = {
  skipThreshold: 3,
  voteTimeoutSec: 60,
  volume: 100,
  version: 1,
};

function parseVotedIds(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function mapQueueRow(r: MusicQueueRow, viewerUserId?: string | null): MusicQueueItem {
  const votedIds = parseVotedIds(r.voted_ids);
  return {
    id: Number(r.id),
    videoId: r.video_id,
    title: r.title,
    channel: r.channel ?? '',
    thumbnail: r.thumbnail ?? '',
    requesterId: r.requester_id ?? '',
    requesterName: r.requester_name ?? '',
    requesterPicture: r.requester_picture ?? '',
    votes: Number(r.votes ?? 0),
    votedByMe: Boolean(viewerUserId && votedIds.includes(viewerUserId)),
    voteStartedAt:
      r.vote_started_at === null || r.vote_started_at === undefined
        ? null
        : Number(r.vote_started_at),
    sortOrder: Number(r.sort_order ?? 0),
    createdAt: r.created_at,
  };
}

function mapHistoryRow(r: MusicHistoryRow): MusicHistoryItem {
  return {
    id: Number(r.id),
    videoId: r.video_id,
    title: r.title,
    channel: r.channel ?? '',
    thumbnail: r.thumbnail ?? '',
    requesterId: r.requester_id ?? '',
    requesterName: r.requester_name ?? '',
    playedAt: r.played_at,
  };
}

const SELECT_SETTINGS = 'SELECT skip_threshold, vote_timeout_sec, volume, version FROM music_settings WHERE id = 1';
const SELECT_QUEUE = 'SELECT * FROM music_queue ORDER BY sort_order ASC, id ASC';

function mapSettingsRow(row: MusicSettingsRow): MusicSettings {
  return {
    skipThreshold: Number(row.skip_threshold ?? 3),
    voteTimeoutSec: Number(row.vote_timeout_sec ?? 60),
    volume: Number(row.volume ?? 100),
    version: Number(row.version ?? 1),
  };
}

export async function getMusicSettings(env: WorkerEnv): Promise<MusicSettings> {
  const row = await env.DB.prepare(SELECT_SETTINGS).first<MusicSettingsRow>();
  if (!row) {
    await env.DB.prepare(
      'INSERT OR IGNORE INTO music_settings (id, skip_threshold, vote_timeout_sec, volume, version) VALUES (1, 3, 60, 100, 1)'
    ).run();
    return { ...DEFAULT_SETTINGS };
  }
  return mapSettingsRow(row);
}

export async function bumpMusicVersion(env: WorkerEnv): Promise<number> {
  await env.DB.prepare(
    `UPDATE music_settings
     SET version = version + 1, updated_at = CURRENT_TIMESTAMP
     WHERE id = 1`
  ).run();
  const s = await getMusicSettings(env);
  return s.version;
}

export async function updateMusicSettings(
  env: WorkerEnv,
  patch: {
    skipThreshold?: number | undefined;
    voteTimeoutSec?: number | undefined;
    volume?: number | undefined;
  }
): Promise<MusicSettings> {
  const current = await getMusicSettings(env);
  await env.DB.prepare(
    `UPDATE music_settings
     SET skip_threshold = ?,
         vote_timeout_sec = ?,
         volume = ?,
         version = version + 1,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = 1`
  )
    .bind(
      patch.skipThreshold ?? current.skipThreshold,
      patch.voteTimeoutSec ?? current.voteTimeoutSec,
      patch.volume ?? current.volume
    )
    .run();
  return getMusicSettings(env);
}

export async function listMusicQueue(
  env: WorkerEnv,
  viewerUserId?: string | null
): Promise<MusicQueueItem[]> {
  const res = await env.DB.prepare(SELECT_QUEUE).all<MusicQueueRow>();
  return (res.results ?? []).map((r) => mapQueueRow(r, viewerUserId));
}

export async function getRawMusicQueue(env: WorkerEnv): Promise<MusicQueueRow[]> {
  const res = await env.DB.prepare(SELECT_QUEUE).all<MusicQueueRow>();
  return res.results ?? [];
}

/**
 * The settings and the queue in one trip to the database. Every open song page asks for them every few
 * seconds, and each trip takes longer than all the rest of the answer.
 */
export async function readMusicState(
  env: WorkerEnv,
  viewerUserId: string | null,
  nowMs = Date.now()
): Promise<{ settings: MusicSettings; queue: MusicQueueItem[] }> {
  const [settingsRes, queueRes] = await env.DB.batch<unknown>([
    env.DB.prepare(SELECT_SETTINGS),
    env.DB.prepare(SELECT_QUEUE),
  ]);
  const row = settingsRes?.results?.[0] as MusicSettingsRow | undefined;
  const settings = row ? mapSettingsRow(row) : await getMusicSettings(env);
  const rows = (queueRes?.results ?? []) as MusicQueueRow[];
  if (voteIsOver(rows[0], settings, nowMs) && (await expireCurrentVoteIfNeeded(env, settings, nowMs))) {
    const [fresh, queue] = await Promise.all([getMusicSettings(env), listMusicQueue(env, viewerUserId)]);
    return { settings: fresh, queue };
  }
  return { settings, queue: rows.map((r) => mapQueueRow(r, viewerUserId)) };
}

function voteIsOver(
  first: Pick<MusicQueueRow, 'votes' | 'vote_started_at'> | null | undefined,
  settings: MusicSettings,
  nowMs: number
): boolean {
  if (!first || Number(first.votes ?? 0) <= 0 || !first.vote_started_at) return false;
  return nowMs - Number(first.vote_started_at) > settings.voteTimeoutSec * 1000;
}

export async function expireCurrentVoteIfNeeded(
  env: WorkerEnv,
  settings: MusicSettings,
  nowMs = Date.now()
): Promise<boolean> {
  const first = await env.DB.prepare(
    'SELECT id, votes, vote_started_at FROM music_queue ORDER BY sort_order ASC, id ASC LIMIT 1'
  ).first<{ id: number; votes: number; vote_started_at: number | null }>();
  if (!first || !voteIsOver(first, settings, nowMs)) return false;
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE music_queue SET votes = 0, voted_ids = '[]', vote_started_at = NULL WHERE id = ?"
    ).bind(first.id),
    env.DB.prepare(
      'UPDATE music_settings SET version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = 1'
    ),
  ]);
  return true;
}

export async function enqueueMusicSong(
  env: WorkerEnv,
  params: {
    videoId: string;
    title: string;
    channel: string;
    thumbnail: string;
    requesterId: string;
    requesterName: string;
    requesterPicture: string;
  }
): Promise<MusicQueueItem> {
  const maxRow = await env.DB.prepare(
    'SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM music_queue'
  ).first<{ max_order: number }>();
  const nextOrder = Number(maxRow?.max_order ?? 0) + 1;

  const insertRes = await env.DB.prepare(
    `INSERT INTO music_queue
       (video_id, title, channel, thumbnail, requester_id, requester_name, requester_picture,
        votes, voted_ids, vote_started_at, sort_order, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, '[]', NULL, ?, CURRENT_TIMESTAMP)`
  )
    .bind(
      params.videoId,
      params.title,
      params.channel,
      params.thumbnail,
      params.requesterId,
      params.requesterName,
      params.requesterPicture,
      nextOrder
    )
    .run();
  const id = Number(insertRes.meta?.last_row_id ?? 0);

  const batchStmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO music_songs (video_id, title, channel, thumbnail, request_count, last_requested_at)
       VALUES (?, ?, ?, ?, 1, CURRENT_TIMESTAMP)
       ON CONFLICT(video_id) DO UPDATE SET
         title = excluded.title,
         channel = excluded.channel,
         thumbnail = excluded.thumbnail,
         request_count = request_count + 1,
         last_requested_at = CURRENT_TIMESTAMP`
    ).bind(params.videoId, params.title, params.channel, params.thumbnail),
    env.DB.prepare(
      'UPDATE music_settings SET version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = 1'
    ),
  ];

  if (params.requesterId) {
    batchStmts.push(
      env.DB.prepare(
        `INSERT INTO music_users (user_id, display_name, picture_url, request_count, updated_at)
         VALUES (?, ?, ?, 1, CURRENT_TIMESTAMP)
         ON CONFLICT(user_id) DO UPDATE SET
           display_name = excluded.display_name,
           picture_url = excluded.picture_url,
           request_count = request_count + 1,
           updated_at = CURRENT_TIMESTAMP`
      ).bind(params.requesterId, params.requesterName, params.requesterPicture)
    );
  }

  await env.DB.batch(batchStmts);
  const row = await env.DB.prepare('SELECT * FROM music_queue WHERE id = ?')
    .bind(id)
    .first<MusicQueueRow>();
  if (!row) throw new Error('Failed to load queued song');
  return mapQueueRow(row, params.requesterId);
}

export async function isVideoQueued(env: WorkerEnv, videoId: string): Promise<boolean> {
  const row = await env.DB.prepare(
    'SELECT id FROM music_queue WHERE video_id = ? LIMIT 1'
  )
    .bind(videoId)
    .first<{ id: number }>();
  return Boolean(row);
}

export async function popFirstQueueItemToHistory(
  env: WorkerEnv
): Promise<MusicHistoryItem | null> {
  const first = await env.DB.prepare(
    'SELECT * FROM music_queue ORDER BY sort_order ASC, id ASC LIMIT 1'
  ).first<MusicQueueRow>();
  if (!first) return null;

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO music_history (video_id, title, channel, thumbnail, requester_id, requester_name, played_at)
       VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`
    ).bind(
      first.video_id,
      first.title,
      first.channel ?? '',
      first.thumbnail ?? '',
      first.requester_id ?? '',
      first.requester_name ?? ''
    ),
    env.DB.prepare('DELETE FROM music_queue WHERE id = ?').bind(first.id),
    env.DB.prepare(
      'DELETE FROM music_history WHERE id NOT IN (SELECT id FROM music_history ORDER BY id DESC LIMIT 100)'
    ),
    env.DB.prepare(
      'UPDATE music_settings SET version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = 1'
    ),
  ]);

  const latest = await env.DB.prepare(
    'SELECT * FROM music_history ORDER BY id DESC LIMIT 1'
  ).first<MusicHistoryRow>();
  return latest ? mapHistoryRow(latest) : null;
}

export async function popQueueItemIfVideoMatches(
  env: WorkerEnv,
  videoId: string
): Promise<{ status: 'empty' | 'mismatch' } | { status: 'popped'; item: MusicHistoryItem | null }> {
  const first = await env.DB.prepare(
    'SELECT * FROM music_queue ORDER BY sort_order ASC, id ASC LIMIT 1'
  ).first<MusicQueueRow>();
  if (!first) return { status: 'empty' };
  if (first.video_id !== videoId) return { status: 'mismatch' };

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO music_history (video_id, title, channel, thumbnail, requester_id, requester_name, played_at)
       VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`
    ).bind(
      first.video_id,
      first.title,
      first.channel ?? '',
      first.thumbnail ?? '',
      first.requester_id ?? '',
      first.requester_name ?? ''
    ),
    env.DB.prepare('DELETE FROM music_queue WHERE id = ?').bind(first.id),
    env.DB.prepare(
      'DELETE FROM music_history WHERE id NOT IN (SELECT id FROM music_history ORDER BY id DESC LIMIT 100)'
    ),
    env.DB.prepare(
      'UPDATE music_settings SET version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = 1'
    ),
  ]);

  const latest = await env.DB.prepare(
    'SELECT * FROM music_history ORDER BY id DESC LIMIT 1'
  ).first<MusicHistoryRow>();
  return { status: 'popped', item: latest ? mapHistoryRow(latest) : null };
}

export async function deleteQueueItemById(env: WorkerEnv, id: number): Promise<boolean> {
  const existing = await env.DB.prepare('SELECT id FROM music_queue WHERE id = ?')
    .bind(id)
    .first<{ id: number }>();
  if (!existing) return false;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM music_queue WHERE id = ?').bind(id),
    env.DB.prepare(
      'UPDATE music_settings SET version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = 1'
    ),
  ]);
  return true;
}

export async function jumpQueueItemToFront(env: WorkerEnv, targetId: number): Promise<boolean> {
  const rows = await getRawMusicQueue(env);
  if (rows.length === 0) return false;
  const targetIdx = rows.findIndex((r) => Number(r.id) === targetId);
  if (targetIdx < 0) return false;
  if (targetIdx === 0) return true;

  const current = rows[0]!;
  const target = rows[targetIdx]!;
  const rest = rows.filter((r) => Number(r.id) !== targetId && Number(r.id) !== Number(current.id));

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO music_history (video_id, title, channel, thumbnail, requester_id, requester_name, played_at)
       VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`
    ).bind(
      current.video_id,
      current.title,
      current.channel ?? '',
      current.thumbnail ?? '',
      current.requester_id ?? '',
      current.requester_name ?? ''
    ),
    env.DB.prepare('DELETE FROM music_queue WHERE id = ?').bind(current.id),
    env.DB.prepare(
      'DELETE FROM music_history WHERE id NOT IN (SELECT id FROM music_history ORDER BY id DESC LIMIT 100)'
    ),
  ];

  const ordered = [target, ...rest];
  ordered.forEach((row, idx) => {
    stmts.push(
      env.DB.prepare('UPDATE music_queue SET sort_order = ? WHERE id = ?').bind(idx + 1, row.id)
    );
  });
  stmts.push(
    env.DB.prepare(
      'UPDATE music_settings SET version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = 1'
    )
  );
  await env.DB.batch(stmts);
  return true;
}

export async function reorderMusicQueue(env: WorkerEnv, orderedIds: number[]): Promise<void> {
  const rows = await getRawMusicQueue(env);
  if (rows.length === 0) return;
  const existingSet = new Set(rows.map((r) => Number(r.id)));
  const finalOrder: number[] = [];
  const seen = new Set<number>();

  for (const id of orderedIds) {
    if (existingSet.has(id) && !seen.has(id)) {
      finalOrder.push(id);
      seen.add(id);
    }
  }
  for (const r of rows) {
    const id = Number(r.id);
    if (!seen.has(id)) {
      finalOrder.push(id);
      seen.add(id);
    }
  }

  const stmts = finalOrder.map((id, idx) =>
    env.DB.prepare('UPDATE music_queue SET sort_order = ? WHERE id = ?').bind(idx + 1, id)
  );
  stmts.push(
    env.DB.prepare(
      'UPDATE music_settings SET version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = 1'
    )
  );
  await env.DB.batch(stmts);
}

export async function listMusicHistory(env: WorkerEnv, limit = 30): Promise<MusicHistoryItem[]> {
  const res = await env.DB.prepare(
    'SELECT * FROM music_history ORDER BY id DESC LIMIT ?'
  )
    .bind(limit)
    .all<MusicHistoryRow>();
  return (res.results ?? []).map(mapHistoryRow);
}

export async function getMusicLeaderboards(
  env: WorkerEnv,
  limit = 15
): Promise<{ users: MusicUserLeader[]; songs: MusicSongLeader[] }> {
  const [usersRes, songsRes] = await Promise.all([
    env.DB.prepare(
      `SELECT user_id, display_name, picture_url, request_count
       FROM music_users
       WHERE request_count > 0
       ORDER BY request_count DESC, updated_at DESC
       LIMIT ?`
    )
      .bind(limit)
      .all<MusicUserRow>(),
    env.DB.prepare(
      `SELECT video_id, title, channel, thumbnail, request_count
       FROM music_songs
       WHERE request_count > 0
       ORDER BY request_count DESC, last_requested_at DESC
       LIMIT ?`
    )
      .bind(limit)
      .all<MusicSongRow>(),
  ]);

  return {
    users: (usersRes.results ?? []).map((u) => ({
      userId: u.user_id,
      displayName: u.display_name || '同學',
      pictureUrl: u.picture_url ?? '',
      requestCount: Number(u.request_count ?? 0),
    })),
    songs: (songsRes.results ?? []).map((s) => ({
      videoId: s.video_id,
      title: s.title,
      channel: s.channel ?? '',
      thumbnail: s.thumbnail ?? '',
      requestCount: Number(s.request_count ?? 0),
    })),
  };
}

export async function searchLocalMusicSongs(
  env: WorkerEnv,
  query: string,
  limit = 8
): Promise<MusicSearchResult[]> {
  const pattern = `%${query.trim()}%`;
  const res = await env.DB.prepare(
    `SELECT video_id, title, channel, thumbnail
     FROM music_songs
     WHERE title LIKE ? OR channel LIKE ?
     ORDER BY request_count DESC, last_requested_at DESC
     LIMIT ?`
  )
    .bind(pattern, pattern, limit)
    .all<MusicSongRow>();
  return (res.results ?? []).map((s) => ({
    videoId: s.video_id,
    title: s.title,
    channel: s.channel ?? '',
    thumbnail: s.thumbnail ?? '',
    source: 'history' as const,
  }));
}

export async function getMusicUserBanUntil(
  env: WorkerEnv,
  userId: string
): Promise<number | null> {
  const row = await env.DB.prepare(
    'SELECT banned_until FROM music_users WHERE user_id = ?'
  )
    .bind(userId)
    .first<{ banned_until: number | null }>();
  if (!row || !row.banned_until) return null;
  return Number(row.banned_until) > Date.now() ? Number(row.banned_until) : null;
}

export async function listMusicBannedUsers(env: WorkerEnv): Promise<MusicBannedUser[]> {
  const now = Date.now();
  const res = await env.DB.prepare(
    `SELECT user_id, display_name, picture_url, banned_until
     FROM music_users
     WHERE banned_until IS NOT NULL AND banned_until > ?
     ORDER BY banned_until DESC`
  )
    .bind(now)
    .all<MusicUserRow>();
  return (res.results ?? []).map((u) => ({
    userId: u.user_id,
    displayName: u.display_name || u.user_id,
    pictureUrl: u.picture_url ?? '',
    bannedUntil: Number(u.banned_until ?? 0),
  }));
}

export async function setMusicUserBan(
  env: WorkerEnv,
  userId: string,
  displayName: string,
  bannedUntil: number | null
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO music_users (user_id, display_name, picture_url, request_count, banned_until, updated_at)
     VALUES (?, ?, '', 0, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id) DO UPDATE SET
       banned_until = excluded.banned_until,
       display_name = CASE WHEN excluded.display_name <> '' THEN excluded.display_name ELSE music_users.display_name END,
       updated_at = CURRENT_TIMESTAMP`
  )
    .bind(userId, displayName, bannedUntil)
    .run();
}

export async function listMusicBannedWords(env: WorkerEnv): Promise<string[]> {
  const res = await env.DB.prepare(
    'SELECT word FROM music_banned_words ORDER BY word ASC'
  ).all<{ word: string }>();
  return (res.results ?? []).map((r) => r.word);
}

export async function addMusicBannedWord(env: WorkerEnv, word: string): Promise<void> {
  await env.DB.prepare('INSERT OR IGNORE INTO music_banned_words (word) VALUES (?)')
    .bind(word.trim())
    .run();
}

export async function removeMusicBannedWord(env: WorkerEnv, word: string): Promise<void> {
  await env.DB.prepare('DELETE FROM music_banned_words WHERE word = ?')
    .bind(word.trim())
    .run();
}

export async function castVoteSkip(
  env: WorkerEnv,
  userId: string,
  settings: MusicSettings,
  nowMs = Date.now()
): Promise<
  | { status: 'empty' }
  | { status: 'already_voted' }
  | { status: 'voted'; votes: number; threshold: number }
  | { status: 'skipped'; title: string }
> {
  const rows = await getRawMusicQueue(env);
  if (rows.length === 0) return { status: 'empty' };
  const current = rows[0]!;

  let votedIds = parseVotedIds(current.voted_ids);
  let votes = Number(current.votes ?? 0);
  let voteStartedAt = current.vote_started_at ? Number(current.vote_started_at) : null;

  if (voteStartedAt && nowMs - voteStartedAt > settings.voteTimeoutSec * 1000) {
    votedIds = [];
    votes = 0;
    voteStartedAt = null;
  }

  if (votedIds.includes(userId)) return { status: 'already_voted' };

  votedIds.push(userId);
  votes += 1;
  if (!voteStartedAt) voteStartedAt = nowMs;

  if (votes >= settings.skipThreshold) {
    await popFirstQueueItemToHistory(env);
    return { status: 'skipped', title: current.title };
  }

  await env.DB.batch([
    env.DB.prepare(
      'UPDATE music_queue SET votes = ?, voted_ids = ?, vote_started_at = ? WHERE id = ?'
    ).bind(votes, JSON.stringify(votedIds), voteStartedAt, current.id),
    env.DB.prepare(
      'UPDATE music_settings SET version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = 1'
    ),
  ]);

  return { status: 'voted', votes, threshold: settings.skipThreshold };
}
