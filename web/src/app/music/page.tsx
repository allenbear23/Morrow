'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Note, useConfirm } from '../../components/Confirm';
import { InlineError } from '../../components/Controls';
import { Group } from '../../components/Group';
import { Icon } from '../../components/Icon';
import { Scene } from '../../components/Scene';
import { BlankKey, BlankSay, ListSkeleton, useLikelySignedIn, useRowMemory } from '../../components/Skeleton';
import { api, ApiError } from '../../lib/api';
import { useApp } from '../../lib/store';
import type {
  MusicHistoryItem,
  MusicQueueItem,
  MusicSearchResult,
  MusicSettings,
  MusicSongLeader,
  MusicUserLeader,
} from '../../../../shared/contracts';

type Tab = 'queue' | 'history' | 'leaderboard';

const PENDING_MUSIC_KEY = 'morrow_pending_music';
const QR_TOKEN_KEY = 'morrow_music_qr_key';
const QR_CLIENT_KEY = 'morrow_music_client_id';
const QR_NICK_KEY = 'morrow_music_nickname';
const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,48}$/;

let memoryClientId = '';

function generateClientId(): string {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function getOrCreateClientId(): string {
  try {
    const existing = localStorage.getItem(QR_CLIENT_KEY);
    if (existing && CLIENT_ID_RE.test(existing)) return existing;
    const id = memoryClientId || generateClientId();
    memoryClientId = id;
    localStorage.setItem(QR_CLIENT_KEY, id);
    return id;
  } catch {
    try {
      const existing = sessionStorage.getItem(QR_CLIENT_KEY);
      if (existing && CLIENT_ID_RE.test(existing)) return existing;
      const id = memoryClientId || generateClientId();
      memoryClientId = id;
      sessionStorage.setItem(QR_CLIENT_KEY, id);
      return id;
    } catch {
      if (!memoryClientId) memoryClientId = generateClientId();
      return memoryClientId;
    }
  }
}

function extractYouTubeId(input: string): string | null {
  const s = input.trim();
  if (!s) return null;
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  try {
    const withProto = /^https?:\/\//i.test(s) ? s : `https://${s}`;
    const u = new URL(withProto);
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'youtu.be') {
      const seg = u.pathname.split('/').filter(Boolean)[0] ?? '';
      return /^[A-Za-z0-9_-]{11}$/.test(seg) ? seg : null;
    }
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
      const v = u.searchParams.get('v');
      if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;
      const parts = u.pathname.split('/').filter(Boolean);
      if ((parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live') && parts[1]) {
        return /^[A-Za-z0-9_-]{11}$/.test(parts[1]) ? parts[1] : null;
      }
    }
  } catch {
    // not a URL
  }
  return null;
}

interface StateResp {
  success: true;
  unchanged?: boolean;
  data: {
    version: number;
    settings: MusicSettings;
    queue?: MusicQueueItem[];
    canControl?: boolean;
    isAdmin?: boolean;
    searchConfigured?: boolean;
  };
}

export default function MusicPage() {
  const app = useApp();
  const likelySignedIn = useLikelySignedIn();
  const { confirm, sheet: confirmSheet } = useConfirm();
  const [tab, setTab] = useState<Tab>('queue');
  const [queue, setQueue] = useState<MusicQueueItem[]>([]);
  const [settings, setSettings] = useState<MusicSettings>({
    skipThreshold: 3,
    voteTimeoutSec: 60,
    volume: 100,
    version: 0,
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [query, setQuery] = useState('');
  const [lastSearchedQuery, setLastSearchedQuery] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<MusicSearchResult[] | null>(null);

  const [history, setHistory] = useState<MusicHistoryItem[] | null>(null);
  const [leaders, setLeaders] = useState<{ users: MusicUserLeader[]; songs: MusicSongLeader[] } | null>(null);
  const [busyId, setBusyId] = useState<number | string | null>(null);
  const [qrToken, setQrToken] = useState('');
  const [clientId, setClientId] = useState('');
  const [nickname, setNickname] = useState('');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const noteTimerRef = useRef<number | null>(null);
  const showNote = useCallback((text: string, ok = true) => {
    setNote({ ok, text });
    if (noteTimerRef.current !== null) window.clearTimeout(noteTimerRef.current);
    noteTimerRef.current = window.setTimeout(() => setNote(null), 4200);
  }, []);

  const qrTokenRef = useRef('');
  const clientIdRef = useRef('');
  useEffect(() => {
    qrTokenRef.current = qrToken;
  }, [qrToken]);
  useEffect(() => {
    clientIdRef.current = clientId;
  }, [clientId]);

  const buildMusicHeaders = useCallback((): Record<string, string> => {
    const h: Record<string, string> = {};
    if (qrTokenRef.current) h['X-Music-Qr-Token'] = qrTokenRef.current;
    let cid = clientIdRef.current;
    if (!cid && typeof window !== 'undefined') {
      cid = getOrCreateClientId();
      clientIdRef.current = cid;
    }
    if (cid) h['X-Music-Client-Id'] = cid;
    return h;
  }, []);

  const clearExpiredQr = useCallback(() => {
    setQrToken('');
    qrTokenRef.current = '';
    try {
      sessionStorage.removeItem(QR_TOKEN_KEY);
    } catch {
      // ignore
    }
  }, []);

  // Capture ?k=<rotating-token> from scanned classroom QR code
  useEffect(() => {
    const cid = getOrCreateClientId();
    setClientId(cid);
    clientIdRef.current = cid;
    try {
      const savedNick = localStorage.getItem(QR_NICK_KEY);
      if (savedNick) setNickname(savedNick);
    } catch {
      // ignore
    }
    const params = new URLSearchParams(window.location.search);
    const k = params.get('k')?.trim() ?? '';
    if (k) {
      setQrToken(k);
      qrTokenRef.current = k;
      try {
        sessionStorage.setItem(QR_TOKEN_KEY, k);
      } catch {
        // ignore
      }
      params.delete('k');
      const nextQs = params.toString();
      window.history.replaceState(null, '', nextQs ? `${window.location.pathname}?${nextQs}` : window.location.pathname);
      showNote('掃到了，可以點歌了。', true);
      return;
    }
    try {
      const stored = sessionStorage.getItem(QR_TOKEN_KEY);
      if (stored) {
        setQrToken(stored);
        qrTokenRef.current = stored;
      }
    } catch {
      // ignore
    }
  }, [showNote]);

  const versionRef = useRef(0);
  const pollTimerRef = useRef<number | null>(null);
  const loadedOnceRef = useRef(false);
  const stateInFlightRef = useRef(false);
  const pendingForceRef = useRef(false);

  const fetchState = useCallback(async (force = false) => {
    if (stateInFlightRef.current) {
      if (force) pendingForceRef.current = true;
      return;
    }
    stateInFlightRef.current = true;
    try {
      const qs = !force && versionRef.current > 0 ? `?since=${versionRef.current}` : '';
      const res = await api<StateResp>(`/api/music/state${qs}`, {
        auth: false,
        headers: buildMusicHeaders(),
      });
      loadedOnceRef.current = true;
      setLoadError('');
      versionRef.current = res.data.version;
      setSettings(res.data.settings);
      if (!res.unchanged && res.data.queue) {
        setQueue(res.data.queue);
      }
    } catch (err) {
      // Surface initial load failures clearly instead of pretending the queue is empty.
      if (!loadedOnceRef.current) {
        setLoadError(err instanceof ApiError ? err.message : '讀不到歌單，請再試一次。');
      }
    } finally {
      stateInFlightRef.current = false;
      setLoading(false);
      if (pendingForceRef.current) {
        pendingForceRef.current = false;
        void fetchState(true);
      }
    }
  }, [buildMusicHeaders]);

  const loadHistory = useCallback(async () => {
    try {
      const res = await api<{ success: true; data: MusicHistoryItem[] }>('/api/music/history', {
        auth: false,
      });
      setHistory(res.data);
    } catch {
      showNote('無法載入播放紀錄', false);
    }
  }, [showNote]);

  const loadLeaders = useCallback(async () => {
    try {
      const res = await api<{
        success: true;
        data: { users: MusicUserLeader[]; songs: MusicSongLeader[] };
      }>('/api/music/leaderboards', { auth: false });
      setLeaders(res.data);
    } catch {
      showNote('無法載入排行榜', false);
    }
  }, [showNote]);

  // Restore pending song URL / intent after LINE login redirect
  useEffect(() => {
    if (!app.sessionReady || !app.user) return;
    try {
      const raw = sessionStorage.getItem(PENDING_MUSIC_KEY);
      if (!raw) return;
      sessionStorage.removeItem(PENDING_MUSIC_KEY);
      const parsed = JSON.parse(raw) as { type?: string; url?: string };
      if (parsed.type === 'request' && parsed.url) {
        setQuery(parsed.url);
        showNote('登入好了，按加號就會送出剛才那首。', true);
      } else if (parsed.type === 'vote') {
        showNote('登入好了，可以投切歌了。', true);
      }
    } catch {
      // ignore storage errors
    }
  }, [app.sessionReady, app.user, showNote]);

  // Visibility-aware polling + instant refresh when network reconnects
  useEffect(() => {
    void fetchState(true);
    const start = () => {
      if (pollTimerRef.current !== null) return;
      pollTimerRef.current = window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          void fetchState(false);
        }
      }, 6000);
    };
    const stop = () => {
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        void fetchState(false);
        start();
      } else {
        stop();
      }
    };
    const onOnline = () => void fetchState(true);
    start();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('online', onOnline);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('online', onOnline);
      if (noteTimerRef.current !== null) window.clearTimeout(noteTimerRef.current);
    };
  }, [fetchState]);

  // Lazy load tab data only when visited
  useEffect(() => {
    if (tab === 'history' && history === null) void loadHistory();
    if (tab === 'leaderboard' && leaders === null) void loadLeaders();
  }, [tab, history, leaders, loadHistory, loadLeaders]);

  const parsedVideoId = useMemo(() => extractYouTubeId(query), [query]);

  const savePendingAndLogin = useCallback(
    (payload: { type: 'request'; url: string } | { type: 'vote' }) => {
      try {
        sessionStorage.setItem(PENDING_MUSIC_KEY, JSON.stringify(payload));
      } catch {
        // ignore
      }
      app.login();
    },
    [app]
  );

  const submitSong = useCallback(
    async (urlOrId: string) => {
      if (!app.user && !qrTokenRef.current) {
        showNote('先掃大螢幕上的 QR Code，或用 LINE 登入。', false);
        return;
      }
      setSubmitting(true);
      try {
        await api('/api/music/request', {
          method: 'POST',
          auth: false,
          headers: buildMusicHeaders(),
          body: {
            url: urlOrId.trim(),
            requesterName: !app.user && nickname.trim() ? nickname.trim() : undefined,
          },
        });
        setQuery('');
        setSearchResults(null);
        showNote('排進去了', true);
        await fetchState(true);
      } catch (err) {
        if (err instanceof ApiError && err.code === 'QR_TOKEN_REQUIRED_OR_EXPIRED') {
          clearExpiredQr();
        }
        showNote(err instanceof ApiError ? err.message : '點歌失敗，請稍後再試', false);
      } finally {
        setSubmitting(false);
      }
    },
    [app.user, buildMusicHeaders, clearExpiredQr, fetchState, nickname, showNote]
  );

  const handleFormSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const val = query.trim();
    if (!val) return;
    if (extractYouTubeId(val)) {
      await submitSong(val);
      return;
    }
    if (!app.user && !qrTokenRef.current) {
      showNote('先掃大螢幕上的 QR Code，或用 LINE 登入。', false);
      return;
    }
    setSearching(true);
    setLastSearchedQuery(val);
    try {
      const res = await api<{
        success: true;
        searchConfigured: boolean;
        data: MusicSearchResult[];
      }>(`/api/music/search?q=${encodeURIComponent(val)}`, {
        auth: false,
        headers: buildMusicHeaders(),
      });
      setSearchResults(res.data);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'QR_TOKEN_REQUIRED_OR_EXPIRED') {
        clearExpiredQr();
      }
      showNote(err instanceof ApiError ? err.message : '搜尋失敗', false);
    } finally {
      setSearching(false);
    }
  };

  const handleWithdraw = async (item: MusicQueueItem) => {
    const ok = await confirm(
      '收回這首？',
      item.title,
      '收回',
      true
    );
    if (!ok) return;
    setBusyId(item.id);
    try {
      await api(`/api/music/queue/${item.id}`, {
        method: 'DELETE',
        auth: false,
        headers: buildMusicHeaders(),
      });
      showNote('收回來了', true);
      await fetchState(true);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'QR_TOKEN_REQUIRED_OR_EXPIRED') {
        clearExpiredQr();
      }
      showNote(err instanceof ApiError ? err.message : '撤回失敗', false);
    } finally {
      setBusyId(null);
    }
  };

  const handleVoteSkip = async () => {
    if (!app.user && !qrTokenRef.current) {
      showNote('先掃大螢幕上的 QR Code，或用 LINE 登入。', false);
      return;
    }
    setBusyId('vote');
    try {
      const res = await api<{ success: true; message: string }>('/api/music/vote-skip', {
        method: 'POST',
        auth: false,
        headers: buildMusicHeaders(),
      });
      showNote(res.message, true);
      await fetchState(true);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'QR_TOKEN_REQUIRED_OR_EXPIRED') {
        clearExpiredQr();
      }
      showNote(err instanceof ApiError ? err.message : '投票失敗', false);
    } finally {
      setBusyId(null);
    }
  };

  const current = queue[0] ?? null;
  const waiting = queue.slice(1);
  useRowMemory('queue', loading || loadError ? null : waiting.length);
  const canAsk = Boolean(app.user || qrToken);
  const myId = app.user?.userId ?? (clientId ? `qr:${clientId}` : '');

  const rename = (name: string) => {
    setNickname(name);
    try {
      if (name.trim()) localStorage.setItem(QR_NICK_KEY, name.trim());
      else localStorage.removeItem(QR_NICK_KEY);
    } catch {
      // ignore
    }
  };

  const retryLoad = () => {
    setLoading(true);
    setLoadError('');
    void fetchState(true);
  };

  const skySay = loading ? (
    <BlankSay />
  ) : loadError ? (
    !app.online ? '沒有網路' : '讀不到歌單'
  ) : current ? (
    current.title
  ) : (
    '你想聽什麼？'
  );

  return (
    <main className="page">
      <Scene
        title="點歌"
        say={skySay}
        right={
          <Link href="/music/play/" className="key is-square is-sky" aria-label="大螢幕播放">
            <Icon name="monitor" />
          </Link>
        }
        below={
          <>
            {current && (
              <button
                type="button"
                className="key is-small is-sky"
                disabled={busyId === 'vote' || current.votedByMe}
                onClick={() => void handleVoteSkip()}
              >
                {`${current.votedByMe ? '投了' : '切歌'} ${current.votes}/${settings.skipThreshold}`}
              </button>
            )}
            {app.isAdmin && (
              <Link href="/music/admin/" className="key is-small is-sky">
                {'管理'}
                <Icon name="chevronRight" />
              </Link>
            )}
          </>
        }
      />
      <div className="ground is-narrow is-stack">
        {loadError && <InlineError message={loadError} onRetry={retryLoad} />}

        <div className="song-ask">
          <form className="add-line" onSubmit={handleFormSubmit}>
            <input
              type="text"
              className="input"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                if (!e.target.value.trim()) setSearchResults(null);
              }}
              placeholder="歌名或連結"
              aria-label="歌名或 YouTube 連結"
              maxLength={300}
            />
            <button
              type="submit"
              className="key is-main add-key"
              aria-label={parsedVideoId ? '點這首' : '找歌'}
              disabled={submitting || searching || !query.trim()}
            >
              <Icon name={!query.trim() || parsedVideoId ? 'plus' : 'search'} />
            </button>
          </form>
          <Note note={note} />
          {app.sessionReady && !app.user && qrToken && (
            <input
              type="text"
              className="input"
              value={nickname}
              maxLength={20}
              placeholder="你的名字，可不填"
              aria-label="你的名字"
              onChange={(e) => rename(e.target.value)}
            />
          )}
          {!app.sessionReady && !likelySignedIn && !canAsk && <BlankKey />}
          {app.sessionReady && !canAsk && (
            <button
              type="button"
              className="key is-line is-big"
              onClick={() => (parsedVideoId ? savePendingAndLogin({ type: 'request', url: query.trim() }) : app.login())}
            >
              {'用 LINE 登入'}
            </button>
          )}
        </div>

        {searchResults ? (
          <Group title={searchResults.length > 0 ? '找到這些' : `沒有「${lastSearchedQuery}」`}>
            <ul className="list">
              {searchResults.map((song) => (
                <li key={song.videoId}>
                  <img src={song.thumbnail} alt="" className="song-picture" loading="lazy" decoding="async" />
                  <span className="song-name">{song.title}</span>
                  <button
                    type="button"
                    className="list-tool"
                    aria-label={`點${song.title}`}
                    disabled={submitting}
                    onClick={() => void submitSong(song.videoId)}
                  >
                    <Icon name="plus" />
                  </button>
                </li>
              ))}
            </ul>
            <div className="key-pair">
              <button type="button" className="key" onClick={() => setSearchResults(null)}>
                {'關掉'}
              </button>
              <a
                href={`https://www.youtube.com/results?search_query=${encodeURIComponent(lastSearchedQuery)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="key"
              >
                {'去 YouTube 找'}
              </a>
            </div>
          </Group>
        ) : (
          <section className="board" aria-label="歌單">
            <div className="segmented" role="tablist" aria-label="歌單">
              <button type="button" role="tab" aria-selected={tab === 'queue'} onClick={() => setTab('queue')}>
                {'排隊'}
              </button>
              <button type="button" role="tab" aria-selected={tab === 'history'} onClick={() => setTab('history')}>
                {'播過'}
              </button>
              <button type="button" role="tab" aria-selected={tab === 'leaderboard'} onClick={() => setTab('leaderboard')}>
                {'排行'}
              </button>
            </div>

            {tab === 'queue' &&
              (loading ? (
                <ListSkeleton name="queue" />
              ) : loadError ? (
                <button type="button" className="key is-big" onClick={retryLoad}>
                  {'再試一次'}
                </button>
              ) : (
                <ol className="list">
                  {waiting.length === 0 && <li className="board-empty">{'沒有人在排隊'}</li>}
                  {waiting.map((item, i) => {
                    const isMine = Boolean(myId && item.requesterId === myId);
                    return (
                      <li key={item.id} className={isMine ? 'is-me' : undefined}>
                        <span className="board-rank">{i + 1}</span>
                        <span className="song-name">{item.title}</span>
                        {isMine && <span className="tag">{'我點的'}</span>}
                        {(isMine || app.isAdmin) && (
                          <button
                            type="button"
                            className="list-tool"
                            aria-label={`收回${item.title}`}
                            disabled={busyId === item.id}
                            onClick={() => void handleWithdraw(item)}
                          >
                            <Icon name="trash" />
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ol>
              ))}

            {tab === 'history' &&
              (history === null ? (
                <ListSkeleton rows={3} />
              ) : (
                <ul className="list">
                  {history.length === 0 && <li className="board-empty">{'還沒播過歌'}</li>}
                  {history.map((item) => (
                    <li key={item.id}>
                      <span className="song-name">{item.title}</span>
                      <button
                        type="button"
                        className="list-tool"
                        aria-label={`再點一次${item.title}`}
                        disabled={submitting}
                        onClick={() => void submitSong(item.videoId)}
                      >
                        <Icon name="plus" />
                      </button>
                    </li>
                  ))}
                </ul>
              ))}

            {tab === 'leaderboard' &&
              (leaders === null ? (
                <ListSkeleton rows={3} />
              ) : (
                <>
                  <Ranking title="最多人點的歌" rows={leaders.songs.map((song) => ({ id: song.videoId, name: song.title, count: song.requestCount }))} />
                  <Ranking title="最會點歌的人" rows={leaders.users.map((user) => ({ id: user.userId, name: user.displayName, count: user.requestCount }))} />
                </>
              ))}
          </section>
        )}
      </div>
      {confirmSheet}
    </main>
  );
}

function Ranking({ title, rows }: { title: string; rows: { id: string; name: string; count: number }[] }) {
  return (
    <Group title={title}>
      <ol className="list">
        {rows.length === 0 && <li className="board-empty">{'還沒有'}</li>}
        {rows.map((row, i) => (
          <li key={row.id}>
            <span className="board-rank">{i + 1}</span>
            <span className="song-name">{row.name}</span>
            <strong>{row.count}</strong>
          </li>
        ))}
      </ol>
    </Group>
  );
}
