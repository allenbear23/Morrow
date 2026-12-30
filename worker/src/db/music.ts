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
    isMine: Boolean(viewerUserId && (r.requester_id ?? '') === viewerUserId),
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

const SELECT_HEAD = 'SELECT * FROM music_queue ORDER BY sort_order ASC, id ASC LIMIT 1';

const SELECT_HEAD_VOTE =
  'SELECT id, votes, vote_started_at FROM music_queue ORDER BY sort_order ASC, id ASC LIMIT 1';

/**
 * The settings and the queue in one trip to the database. Every open song page asks for them every few
 * seconds, and each trip takes longer than all the rest of the answer.
 *
 * When `sinceVersion` is supplied (> 0), reads only `music_settings` + the head queue row (2 rows)
 * so unchanged polls avoid scanning/mapping the full `music_queue` table.
 */
export async function readMusicState(
  env: WorkerEnv,
  viewerUserId: string | null,
  nowMs = Date.now(),
  sinceVersion?: number
): Promise<{ unchanged: boolean; settings: MusicSettings; queue: MusicQueueItem[] }> {
  const hasSince =
    typeof sinceVersion === 'number' && Number.isInteger(sinceVersion) && sinceVersion > 0;

  if (hasSince) {
    const [settingsRes, headRes] = await env.DB.batch<unknown>([
      env.DB.prepare(SELECT_SETTINGS),
      env.DB.prepare(SELECT_HEAD_VOTE),
    ]);
    const row = settingsRes?.results?.[0] as MusicSettingsRow | undefined;
    const settings = row ? mapSettingsRow(row) : await getMusicSettings(env);
    const first = headRes?.results?.[0] as
      | Pick<MusicQueueRow, 'id' | 'votes' | 'vote_started_at'>
      | undefined;

    if (first && voteIsOver(first, settings, nowMs)) {
      const updRes = await env.DB.prepare(
        "UPDATE music_queue SET votes = 0, voted_ids = '[]', vote_started_at = NULL WHERE id = ? AND votes > 0 AND vote_started_at = ?"
      )
        .bind(first.id, first.vote_started_at)
        .run();
      const postStmts: D1PreparedStatement[] = [];
      if (Number(updRes.meta?.changes ?? 0) === 1) {
        postStmts.push(
          env.DB.prepare(
            'UPDATE music_settings SET version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = 1'
          )
        );
      }
      postStmts.push(env.DB.prepare(SELECT_SETTINGS), env.DB.prepare(SELECT_QUEUE));
      const postRes = await env.DB.batch<unknown>(postStmts);
      const freshRow = postRes[postRes.length - 2]?.results?.[0] as MusicSettingsRow | undefined;
      const freshSettings = freshRow
        ? mapSettingsRow(freshRow)
        : { ...settings, version: settings.version + (Number(updRes.meta?.changes ?? 0) === 1 ? 1 : 0) };
      const freshRows = (postRes[postRes.length - 1]?.results ?? []) as MusicQueueRow[];
      return {
        unchanged: false,
        settings: freshSettings,
        queue: freshRows.map((r) => mapQueueRow(r, viewerUserId)),
      };
    }

    if (settings.version === sinceVersion) {
      return { unchanged: true, settings, queue: [] };
    }

    const queueRes = await env.DB.prepare(SELECT_QUEUE).all<MusicQueueRow>();
    const rows = queueRes.results ?? [];
    return {
      unchanged: false,
      settings,
      queue: rows.map((r) => mapQueueRow(r, viewerUserId)),
    };
  }

  const [settingsRes, queueRes] = await env.DB.batch<unknown>([
    env.DB.prepare(SELECT_SETTINGS),
    env.DB.prepare(SELECT_QUEUE),
  ]);
  const row = settingsRes?.results?.[0] as MusicSettingsRow | undefined;
  const settings = row ? mapSettingsRow(row) : await getMusicSettings(env);
  const rows = (queueRes?.results ?? []) as MusicQueueRow[];
  const first = rows[0];
  if (first && voteIsOver(first, settings, nowMs)) {
    // Expire the already-fetched head row directly with CAS so we avoid re-querying LIMIT 1.
    const updRes = await env.DB.prepare(
      "UPDATE music_queue SET votes = 0, voted_ids = '[]', vote_started_at = NULL WHERE id = ? AND votes > 0 AND vote_started_at = ?"
    )
      .bind(first.id, first.vote_started_at)
      .run();
    if (Number(updRes.meta?.changes ?? 0) === 1) {
      const bumpRes = await env.DB.batch<unknown>([
        env.DB.prepare(
          'UPDATE music_settings SET version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = 1'
        ),
        env.DB.prepare(SELECT_SETTINGS),
      ]);
      const freshRow = bumpRes[1]?.results?.[0] as MusicSettingsRow | undefined;
      const freshSettings = freshRow
        ? mapSettingsRow(freshRow)
        : { ...settings, version: settings.version + 1 };
      const updatedRows: MusicQueueRow[] = [
        { ...first, votes: 0, voted_ids: '[]', vote_started_at: null },
        ...rows.slice(1),
      ];
      return {
        unchanged: false,
        settings: freshSettings,
        queue: updatedRows.map((r) => mapQueueRow(r, viewerUserId)),
      };
    }
    // Another caller concurrently expired or removed the head row; re-read once in a single batch.
    const [retrySettingsRes, retryQueueRes] = await env.DB.batch<unknown>([
      env.DB.prepare(SELECT_SETTINGS),
      env.DB.prepare(SELECT_QUEUE),
    ]);
    const retryRow = retrySettingsRes?.results?.[0] as MusicSettingsRow | undefined;
    const retrySettings = retryRow ? mapSettingsRow(retryRow) : settings;
    const retryRows = (retryQueueRes?.results ?? []) as MusicQueueRow[];
    return {
      unchanged: false,
      settings: retrySettings,
      queue: retryRows.map((r) => mapQueueRow(r, viewerUserId)),
    };
  }
  return { unchanged: false, settings, queue: rows.map((r) => mapQueueRow(r, viewerUserId)) };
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
  const updRes = await env.DB.prepare(
    "UPDATE music_queue SET votes = 0, voted_ids = '[]', vote_started_at = NULL WHERE id = ? AND votes > 0 AND vote_started_at = ?"
  )
    .bind(first.id, first.vote_started_at)
    .run();
  if (Number(updRes.meta?.changes ?? 0) !== 1) return false;
  await env.DB.prepare(
    'UPDATE music_settings SET version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = 1'
  ).run();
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
): Promise<MusicQueueItem | null> {
  // Single atomic D1 batch: guard stats/version updates and the queue insert with
  // `WHERE NOT EXISTS (SELECT 1 FROM music_queue WHERE video_id = ?)` so concurrent
  // duplicate requests never double-insert or double-increment request counts.
  const batchStmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO music_songs (video_id, title, channel, thumbnail, request_count, last_requested_at)
       SELECT ?, ?, ?, ?, 1, CURRENT_TIMESTAMP
       WHERE NOT EXISTS (SELECT 1 FROM music_queue WHERE video_id = ?)
       ON CONFLICT(video_id) DO UPDATE SET
         title = excluded.title,
         channel = excluded.channel,
         thumbnail = excluded.thumbnail,
         request_count = request_count + 1,
         last_requested_at = CURRENT_TIMESTAMP`
    ).bind(params.videoId, params.title, params.channel, params.thumbnail, params.videoId),
    env.DB.prepare(
      `UPDATE music_settings
       SET version = version + 1, updated_at = CURRENT_TIMESTAMP
       WHERE id = 1 AND NOT EXISTS (SELECT 1 FROM music_queue WHERE video_id = ?)`
    ).bind(params.videoId),
  ];

  if (params.requesterId) {
    batchStmts.push(
      env.DB.prepare(
        `INSERT INTO music_users (user_id, display_name, picture_url, request_count, updated_at)
         SELECT ?, ?, ?, 1, CURRENT_TIMESTAMP
         WHERE NOT EXISTS (SELECT 1 FROM music_queue WHERE video_id = ?)
         ON CONFLICT(user_id) DO UPDATE SET
           display_name = excluded.display_name,
           picture_url = excluded.picture_url,
           request_count = request_count + 1,
           updated_at = CURRENT_TIMESTAMP`
      ).bind(params.requesterId, params.requesterName, params.requesterPicture, params.videoId)
    );
  }

  const queueInsertIndex = batchStmts.length;
  batchStmts.push(
    env.DB.prepare(
      `INSERT INTO music_queue
         (video_id, title, channel, thumbnail, requester_id, requester_name, requester_picture,
          votes, voted_ids, vote_started_at, sort_order, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, 0, '[]', NULL,
              COALESCE((SELECT MAX(sort_order) FROM music_queue), 0) + 1,
              CURRENT_TIMESTAMP
       WHERE NOT EXISTS (SELECT 1 FROM music_queue WHERE video_id = ?)`
    ).bind(
      params.videoId,
      params.title,
      params.channel,
      params.thumbnail,
      params.requesterId,
      params.requesterName,
      params.requesterPicture,
      params.videoId
    ),
    env.DB.prepare('SELECT * FROM music_queue WHERE video_id = ? ORDER BY id DESC LIMIT 1').bind(
      params.videoId
    )
  );

  const batchRes = await env.DB.batch<unknown>(batchStmts);
  const insertRes = batchRes[queueInsertIndex];
  if (Number(insertRes?.meta?.changes ?? 0) !== 1) {
    return null;
  }
  const row = batchRes[batchRes.length - 1]?.results?.[0] as MusicQueueRow | undefined;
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

async function recordHistoryAndBumpVersion(
  env: WorkerEnv,
  row: MusicQueueRow
): Promise<MusicHistoryItem | null> {
  const batchRes = await env.DB.batch<unknown>([
    env.DB.prepare(
      `INSERT INTO music_history (video_id, title, channel, thumbnail, requester_id, requester_name, played_at)
       VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`
    ).bind(
      row.video_id,
      row.title,
      row.channel ?? '',
      row.thumbnail ?? '',
      row.requester_id ?? '',
      row.requester_name ?? ''
    ),
    env.DB.prepare(
      'DELETE FROM music_history WHERE id NOT IN (SELECT id FROM music_history ORDER BY id DESC LIMIT 100)'
    ),
    env.DB.prepare(
      'UPDATE music_settings SET version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = 1'
    ),
    env.DB.prepare('SELECT * FROM music_history ORDER BY id DESC LIMIT 1'),
  ]);
  const latest = batchRes[batchRes.length - 1]?.results?.[0] as MusicHistoryRow | undefined;
  return latest ? mapHistoryRow(latest) : null;
}

/**
 * Atomically deletes a specific queue item by id and records it in music_history
 * ONLY if the DELETE actually removed 1 row, preventing duplicate history rows
 * and double-skips under concurrent callers.
 */
export async function popQueueItemByIdToHistory(
  env: WorkerEnv,
  id: number,
  expectedRow?: MusicQueueRow
): Promise<MusicHistoryItem | null> {
  const row =
    expectedRow ??
    (await env.DB.prepare('SELECT * FROM music_queue WHERE id = ?')
      .bind(id)
      .first<MusicQueueRow>());
  if (!row) return null;

  const delRes = await env.DB.prepare('DELETE FROM music_queue WHERE id = ?')
    .bind(row.id)
    .run();
  if (Number(delRes.meta?.changes ?? 0) !== 1) {
    return null;
  }

  return recordHistoryAndBumpVersion(env, row);
}

export async function popFirstQueueItemToHistory(
  env: WorkerEnv
): Promise<MusicHistoryItem | null> {
  const first = await env.DB.prepare(SELECT_HEAD).first<MusicQueueRow>();
  if (!first) return null;
  return popQueueItemByIdToHistory(env, first.id, first);
}

export async function popQueueItemIfVideoMatches(
  env: WorkerEnv,
  videoId: string
): Promise<{ status: 'empty' | 'mismatch' } | { status: 'popped'; item: MusicHistoryItem | null }> {
  const first = await env.DB.prepare(SELECT_HEAD).first<MusicQueueRow>();
  if (!first) return { status: 'empty' };
  if (first.video_id !== videoId) return { status: 'mismatch' };

  const delRes = await env.DB.prepare('DELETE FROM music_queue WHERE id = ? AND video_id = ?')
    .bind(first.id, videoId)
    .run();
  if (Number(delRes.meta?.changes ?? 0) !== 1) {
    return { status: 'mismatch' };
  }

  const item = await recordHistoryAndBumpVersion(env, first);
  return { status: 'popped', item };
}

export async function deleteQueueItemById(
  env: WorkerEnv,
  id: number,
  options?: { excludeHead?: boolean; ownerUserId?: string; decrementStats?: boolean }
): Promise<boolean> {
  const target = await env.DB.prepare(
    'SELECT id, video_id, requester_id FROM music_queue WHERE id = ?'
  )
    .bind(id)
    .first<{ id: number; video_id: string; requester_id: string }>();
  if (!target) return false;

  let delRes: D1Result<unknown>;
  if (options?.excludeHead) {
    if (options.ownerUserId !== undefined) {
      delRes = await env.DB.prepare(
        `DELETE FROM music_queue
         WHERE id = ?
           AND requester_id = ?
           AND id <> (SELECT id FROM music_queue ORDER BY sort_order ASC, id ASC LIMIT 1)`
      )
        .bind(id, options.ownerUserId)
        .run();
    } else {
      delRes = await env.DB.prepare(
        `DELETE FROM music_queue
         WHERE id = ?
           AND id <> (SELECT id FROM music_queue ORDER BY sort_order ASC, id ASC LIMIT 1)`
      )
        .bind(id)
        .run();
    }
  } else {
    delRes = await env.DB.prepare('DELETE FROM music_queue WHERE id = ?').bind(id).run();
  }
  if (Number(delRes.meta?.changes ?? 0) !== 1) return false;

  const postStmts: D1PreparedStatement[] = [
    env.DB.prepare(
      'UPDATE music_settings SET version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = 1'
    ),
  ];
  if (options?.decrementStats !== false) {
    postStmts.push(
      env.DB.prepare(
        `UPDATE music_songs
         SET request_count = CASE WHEN request_count > 0 THEN request_count - 1 ELSE 0 END
         WHERE video_id = ?`
      ).bind(target.video_id)
    );
    if (target.requester_id) {
      postStmts.push(
        env.DB.prepare(
          `UPDATE music_users
           SET request_count = CASE WHEN request_count > 0 THEN request_count - 1 ELSE 0 END,
               updated_at = CURRENT_TIMESTAMP
           WHERE user_id = ?`
        ).bind(target.requester_id)
      );
    }
  }
  await env.DB.batch(postStmts);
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

  // Bundle history insert, current head delete, reorder, and version bump into a
  // single atomic D1 batch. Every mutation is guarded by target existence so a
  // concurrently deleted target never deletes the currently playing song.
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO music_history (video_id, title, channel, thumbnail, requester_id, requester_name, played_at)
       SELECT ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP
       WHERE EXISTS (SELECT 1 FROM music_queue WHERE id = ?)
         AND EXISTS (SELECT 1 FROM music_queue WHERE id = ?)`
    ).bind(
      current.video_id,
      current.title,
      current.channel ?? '',
      current.thumbnail ?? '',
      current.requester_id ?? '',
      current.requester_name ?? '',
      current.id,
      target.id
    ),
    env.DB.prepare(
      'DELETE FROM music_history WHERE id NOT IN (SELECT id FROM music_history ORDER BY id DESC LIMIT 100)'
    ),
    env.DB.prepare(
      `DELETE FROM music_queue
       WHERE id = ?
         AND EXISTS (SELECT 1 FROM music_queue WHERE id = ?)`
    ).bind(current.id, target.id),
  ];

  const targetUpdateIndex = stmts.length;
  stmts.push(
    env.DB.prepare(
      "UPDATE music_queue SET sort_order = 1, votes = 0, voted_ids = '[]', vote_started_at = NULL WHERE id = ?"
    ).bind(target.id)
  );

  rest.forEach((row, idx) => {
    stmts.push(
      env.DB.prepare(
        `UPDATE music_queue
         SET sort_order = ?
         WHERE id = ?
           AND EXISTS (SELECT 1 FROM music_queue WHERE id = ?)`
      ).bind(idx + 2, row.id, target.id)
    );
  });

  stmts.push(
    env.DB.prepare(
      `UPDATE music_settings
       SET version = version + 1, updated_at = CURRENT_TIMESTAMP
       WHERE id = 1
         AND EXISTS (SELECT 1 FROM music_queue WHERE id = ?)`
    ).bind(target.id)
  );

  const results = await env.DB.batch<unknown>(stmts);
  return Number(results[targetUpdateIndex]?.meta?.changes ?? 0) === 1;
}

export async function reorderMusicQueue(env: WorkerEnv, orderedIds: number[]): Promise<void> {
  const rows = await getRawMusicQueue(env);
  if (rows.length === 0) return;
  const prevHeadId = Number(rows[0]!.id);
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

  const headChanged = finalOrder.length > 0 && finalOrder[0] !== prevHeadId;
  const stmts = finalOrder.map((id, idx) => {
    if (headChanged && (id === prevHeadId || idx === 0)) {
      return env.DB.prepare(
        "UPDATE music_queue SET sort_order = ?, votes = 0, voted_ids = '[]', vote_started_at = NULL WHERE id = ?"
      ).bind(idx + 1, id);
    }
    return env.DB.prepare('UPDATE music_queue SET sort_order = ? WHERE id = ?').bind(idx + 1, id);
  });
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

function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export async function searchLocalMusicSongs(
  env: WorkerEnv,
  query: string,
  limit = 8
): Promise<MusicSearchResult[]> {
  const pattern = `%${escapeLikePattern(query.trim())}%`;
  const res = await env.DB.prepare(
    `SELECT video_id, title, channel, thumbnail
     FROM music_songs
     WHERE title LIKE ? ESCAPE '\\' OR channel LIKE ? ESCAPE '\\'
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

export async function listLocalMusicCatalog(
  env: WorkerEnv,
  limit = 60
): Promise<MusicSearchResult[]> {
  const res = await env.DB.prepare(
    `SELECT video_id, title, channel, thumbnail
     FROM music_songs
     ORDER BY request_count DESC, last_requested_at DESC
     LIMIT ?`
  )
    .bind(limit)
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

const VOTE_CAS_MAX_ATTEMPTS = 5;

export async function castVoteSkip(
  env: WorkerEnv,
  userId: string,
  settings: MusicSettings,
  nowMs = Date.now()
): Promise<
  | { status: 'empty' }
  | { status: 'already_voted' }
  | { status: 'conflict' }
  | { status: 'voted'; votes: number; threshold: number }
  | { status: 'skipped'; title: string }
> {
  let targetId: number | null = null;
  let targetTitle = '';

  for (let attempt = 0; attempt < VOTE_CAS_MAX_ATTEMPTS; attempt += 1) {
    const current = await env.DB.prepare(SELECT_HEAD).first<MusicQueueRow>();
    if (!current) {
      return targetId !== null ? { status: 'skipped', title: targetTitle } : { status: 'empty' };
    }

    if (targetId === null) {
      targetId = Number(current.id);
      targetTitle = current.title;
    } else if (Number(current.id) !== targetId) {
      // The song the user voted on has already advanced; never apply their vote to the next song.
      return { status: 'skipped', title: targetTitle };
    }

    const prevVotes = Number(current.votes ?? 0);
    const prevVotedIdsRaw = current.voted_ids ?? '[]';
    const prevVoteStartedAt =
      current.vote_started_at === null || current.vote_started_at === undefined
        ? null
        : Number(current.vote_started_at);

    let votedIds = parseVotedIds(prevVotedIdsRaw);
    let votes = prevVotes;
    let voteStartedAt = prevVoteStartedAt;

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
      // Only the single caller whose DELETE removes this exact id inserts into music_history.
      await popQueueItemByIdToHistory(env, current.id, current);
      return { status: 'skipped', title: current.title };
    }

    const updRes = await env.DB.prepare(
      `UPDATE music_queue
       SET votes = ?, voted_ids = ?, vote_started_at = ?
       WHERE id = ? AND votes = ? AND voted_ids = ? AND vote_started_at IS ?`
    )
      .bind(
        votes,
        JSON.stringify(votedIds),
        voteStartedAt,
        current.id,
        prevVotes,
        prevVotedIdsRaw,
        prevVoteStartedAt
      )
      .run();

    if (Number(updRes.meta?.changes ?? 0) === 1) {
      await env.DB.prepare(
        'UPDATE music_settings SET version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = 1'
      ).run();
      return { status: 'voted', votes, threshold: settings.skipThreshold };
    }
  }

  // Fallback after max CAS contention: re-check current state once without losing safety.
  const finalHead = await env.DB.prepare(SELECT_HEAD).first<MusicQueueRow>();
  if (!finalHead || Number(finalHead.id) !== targetId) {
    return { status: 'skipped', title: targetTitle };
  }
  const finalVoted = parseVotedIds(finalHead.voted_ids);
  if (finalVoted.includes(userId)) return { status: 'already_voted' };
  return { status: 'conflict' };
}
