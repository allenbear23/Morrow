'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Note, useConfirm } from '../../components/Confirm';
import { Icon } from '../../components/Icon';
import { StatusLine } from '../../components/Overlays';
import { PageHead } from '../../components/PageHead';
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

function getOrCreateClientId(): string {
  try {
    const existing = localStorage.getItem(QR_CLIENT_KEY);
    if (existing && /^[A-Za-z0-9_-]{8,48}$/.test(existing)) return existing;
    const bytes = new Uint8Array(9);
    crypto.getRandomValues(bytes);
    const id = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(QR_CLIENT_KEY, id);
    return id;
  } catch {
    return '';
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
  const { confirm, sheet: confirmSheet } = useConfirm();
  const [tab, setTab] = useState<Tab>('queue');
  const [queue, setQueue] = useState<MusicQueueItem[]>([]);
  const [settings, setSettings] = useState<MusicSettings>({
    skipThreshold: 3,
    voteTimeoutSec: 60,
    volume: 100,
    version: 0,
  });
  const [searchConfigured, setSearchConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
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
    if (clientIdRef.current) h['X-Music-Client-Id'] = clientIdRef.current;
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
      showNote('已驗證教室 QR Code，可直接免登入點歌！', true);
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

  const fetchState = useCallback(async (force = false) => {
    try {
      const qs = !force && versionRef.current > 0 ? `?since=${versionRef.current}` : '';
      const res = await api<StateResp>(`/api/music/state${qs}`, {
        auth: false,
        headers: buildMusicHeaders(),
      });
      versionRef.current = res.data.version;
      setSettings(res.data.settings);
      if (res.data.searchConfigured !== undefined) {
        setSearchConfigured(res.data.searchConfigured);
      }
      if (!res.unchanged && res.data.queue) {
        setQueue(res.data.queue);
      }
    } catch {
      // Keep previous UI silently on transient poll error.
    } finally {
      setLoading(false);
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
        showNote('已登入！剛才貼上的歌曲已幫你保留，點「加入清單」即可送出。', true);
      } else if (parsed.type === 'vote') {
        showNote('已登入！現在可以直接點右側「投票切歌」。', true);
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

  const handlePaste = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) {
        showNote('剪貼簿目前沒有文字', false);
        return;
      }
      setQuery(text);
      setSearchResults(null);
      if (extractYouTubeId(text)) {
        showNote('已貼上 YouTube 連結，確認預覽後即可加入清單', true);
      }
    } catch {
      showNote('瀏覽器未授權讀取剪貼簿，請直接長按輸入框貼上', false);
    }
  };

  const submitSong = useCallback(
    async (urlOrId: string) => {
      if (!app.user && !qrTokenRef.current) {
        showNote('請先掃描大螢幕上的最新 QR Code，即可免登入點歌', false);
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
        showNote('已加入班級點歌清單！', true);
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
    setSearching(true);
    setLastSearchedQuery(val);
    try {
      const res = await api<{
        success: true;
        searchConfigured: boolean;
        data: MusicSearchResult[];
      }>(`/api/music/search?q=${encodeURIComponent(val)}`, { auth: false });
      setSearchConfigured(res.searchConfigured);
      setSearchResults(res.data);
    } catch (err) {
      showNote(err instanceof ApiError ? err.message : '搜尋失敗', false);
    } finally {
      setSearching(false);
    }
  };

  const handleWithdraw = async (item: MusicQueueItem) => {
    const ok = await confirm(
      '撤回這首點歌？',
      `確定要把「${item.title}」從排隊清單移除嗎？`,
      '確認撤回',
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
      showNote('已撤回點歌', true);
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
      showNote('請先掃描大螢幕上的最新 QR Code，即可免登入投票切歌', false);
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
  const votePct = current
    ? Math.min(100, Math.round((current.votes / Math.max(1, settings.skipThreshold)) * 100))
    : 0;

  return (
    <main>
      <PageHead
        title="點歌"
        sub="班級 YouTube 點歌清單與排行榜"
        actions={
          <>
            <Link href="/music/play/" className="pill-link glass">
              <Icon name="monitor" />
              <span>{'大螢幕播放'}</span>
            </Link>
            {app.isAdmin && (
              <Link href="/music/admin/" className="pill-link glass">
                <Icon name="settings" />
                <span>{'點歌管理'}</span>
              </Link>
            )}
          </>
        }
      />

      <div className="page-body">
        <StatusLine />

        <div className="music-layout">
          <div className="music-primary-col">
            <section className="panel glass music-search-wrap" aria-label="點歌或搜尋">
              <form className="music-search-bar" onSubmit={handleFormSubmit}>
                <div className="music-search-field">
                  <Icon name="search" />
                  <input
                    type="text"
                    className="input"
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      if (!e.target.value.trim()) setSearchResults(null);
                    }}
                    placeholder={
                      searchConfigured
                        ? '貼上 YouTube 網址，或輸入歌名搜尋…'
                        : '貼上 YouTube 網址／ID，或搜尋點過的歌…'
                    }
                    aria-label="YouTube 網址或關鍵字"
                    maxLength={300}
                  />
                  {query.trim() ? (
                    <button
                      type="button"
                      className="music-input-inline-btn"
                      onClick={() => {
                        setQuery('');
                        setSearchResults(null);
                      }}
                      aria-label="清除輸入"
                      title="清除"
                    >
                      <Icon name="close" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="music-input-inline-btn is-text"
                      onClick={() => void handlePaste()}
                      aria-label="從剪貼簿貼上"
                      title="從剪貼簿貼上"
                    >
                      <Icon name="clipboard" />
                      <span>{'貼上'}</span>
                    </button>
                  )}
                </div>
                <button
                  type="submit"
                  className="button primary"
                  disabled={submitting || searching || !query.trim()}
                >
                  {submitting
                    ? '加入中…'
                    : searching
                      ? '搜尋中…'
                      : parsedVideoId
                        ? '加入清單'
                        : '搜尋'}
                </button>
              </form>

              {parsedVideoId && (
                <div className="music-link-preview">
                  <img
                    src={`https://i.ytimg.com/vi/${parsedVideoId}/mqdefault.jpg`}
                    alt=""
                    className="music-thumb-sm"
                    loading="eager"
                    decoding="async"
                  />
                  <div className="row-main">
                    <span className="row-title">{'已偵測到 YouTube 影片'}</span>
                    <span className="row-sub">{`ID: ${parsedVideoId} · 按「加入清單」立即排隊`}</span>
                  </div>
                </div>
              )}

              <Note note={note} />

              {!app.user && (
                qrToken ? (
                  <div className="music-nick-row">
                    <span className="music-qr-pill">
                      <Icon name="check" />
                      <span>{'已掃碼・免登入點歌'}</span>
                    </span>
                    <label className="music-nick-field">
                      <span>{'暱稱／座號'}</span>
                      <input
                        type="text"
                        className="input"
                        value={nickname}
                        maxLength={20}
                        placeholder="選填（預設同學）"
                        onChange={(e) => {
                          const v = e.target.value;
                          setNickname(v);
                          try {
                            if (v.trim()) localStorage.setItem(QR_NICK_KEY, v.trim());
                            else localStorage.removeItem(QR_NICK_KEY);
                          } catch {
                            // ignore
                          }
                        }}
                      />
                    </label>
                  </div>
                ) : (
                  <p className="hint" style={{ margin: 0 }}>
                    {'請掃描大螢幕上的最新 QR Code 即可免登入點歌（'}
                    <button
                      type="button"
                      className="link-button"
                      style={{ minHeight: 0, padding: 0, fontSize: 'inherit', verticalAlign: 'baseline' }}
                      onClick={() =>
                        parsedVideoId
                          ? savePendingAndLogin({ type: 'request', url: query.trim() })
                          : app.login()
                      }
                    >
                      {'或用 LINE 登入'}
                    </button>
                    {'）。'}
                  </p>
                )
              )}

              {searchResults && (
                <div className="music-search-results">
                  <div className="panel-head">
                    <span className="hint">
                      {`搜尋結果（${searchResults.length}）`}
                      {!searchConfigured && ' · 來自班級點歌紀錄'}
                    </span>
                    <button
                      type="button"
                      className="button small-button"
                      onClick={() => setSearchResults(null)}
                    >
                      {'清除'}
                    </button>
                  </div>
                  {searchResults.length === 0 ? (
                    <div className="music-search-empty">
                      <p className="hint" style={{ margin: 0 }}>
                        {searchConfigured
                          ? `找不到「${lastSearchedQuery}」相關影片，試試換關鍵字或直接到 YouTube 找連結。`
                          : `班級點歌紀錄中還沒有「${lastSearchedQuery}」，可直接前往 YouTube 搜尋並複製網址回來貼上。`}
                      </p>
                      <a
                        href={`https://www.youtube.com/results?search_query=${encodeURIComponent(lastSearchedQuery)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="button small-button"
                      >
                        <Icon name="external" />
                        <span>{'前往 YouTube 搜尋'}</span>
                      </a>
                    </div>
                  ) : (
                    <ul className="rows" style={{ padding: 0 }}>
                      {searchResults.map((r) => (
                        <li key={r.videoId}>
                          <div className="row">
                            <img
                              src={r.thumbnail}
                              alt=""
                              className="music-thumb-sm"
                              loading="lazy"
                              decoding="async"
                            />
                            <div className="row-main">
                              <span className="row-title music-track-title">{r.title}</span>
                              <span className="row-sub">{r.channel || 'YouTube'}</span>
                            </div>
                            <button
                              type="button"
                              className="button primary small-button"
                              disabled={submitting}
                              onClick={() => void submitSong(r.videoId)}
                            >
                              {'點播'}
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </section>

            <div className="segmented" role="tablist" aria-label="點歌資訊切換">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'queue'}
                onClick={() => setTab('queue')}
              >
                {`排隊中 (${waiting.length})`}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'history'}
                onClick={() => setTab('history')}
              >
                {'播放紀錄'}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'leaderboard'}
                onClick={() => setTab('leaderboard')}
              >
                {'排行榜'}
              </button>
            </div>

            {tab === 'queue' && (
              <section className="section" aria-label="排隊歌單">
                {loading ? (
                  <div className="skeleton skeleton-list glass" aria-busy="true">
                    <div className="skeleton-line short" />
                    <div className="skeleton-line mid" />
                  </div>
                ) : waiting.length === 0 ? (
                  <div className="panel glass">
                    <p className="empty">{'目前沒有等待中的歌曲，歡迎貼上 YouTube 連結加歌。'}</p>
                  </div>
                ) : (
                  <ul className="rows glass">
                    {waiting.map((item, idx) => {
                      const myId = app.user?.userId ?? (clientId ? `qr:${clientId}` : '');
                      const isMine = Boolean(myId && item.requesterId === myId);
                      const mineNote = idx === 0 ? '我點的 · 下一首播放' : `我點的 · 前面還有 ${idx} 首`;
                      return (
                        <li key={item.id}>
                          <div className={`row${isMine ? ' is-mine' : ''}`}>
                            <span className={`board-rank${idx === 0 ? ' top' : ''}`}>
                              {idx + 1}
                            </span>
                            <img
                              src={item.thumbnail}
                              alt=""
                              className="music-thumb-sm"
                              loading="lazy"
                              decoding="async"
                            />
                            <div className="row-main">
                              <span className="row-title music-track-title">{item.title}</span>
                              <span className="row-sub">
                                {isMine ? mineNote : item.requesterName || '同學'}
                                {item.channel ? ` · ${item.channel}` : ''}
                              </span>
                            </div>
                            {(isMine || app.isAdmin) && (
                              <button
                                type="button"
                                className="button small-button"
                                disabled={busyId === item.id}
                                onClick={() => void handleWithdraw(item)}
                              >
                                {'撤回'}
                              </button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            )}

            {tab === 'history' && (
              <section className="section" aria-label="播放紀錄">
                {history === null ? (
                  <div className="skeleton skeleton-list glass" aria-busy="true">
                    <div className="skeleton-line short" />
                    <div className="skeleton-line mid" />
                  </div>
                ) : history.length === 0 ? (
                  <div className="panel glass">
                    <p className="empty">{'尚無播放紀錄。'}</p>
                  </div>
                ) : (
                  <ul className="rows glass">
                    {history.map((item) => (
                      <li key={item.id}>
                        <div className="row">
                          <img
                            src={item.thumbnail}
                            alt=""
                            className="music-thumb-sm"
                            loading="lazy"
                            decoding="async"
                          />
                          <div className="row-main">
                            <span className="row-title music-track-title">{item.title}</span>
                            <span className="row-sub">{`點歌人：${item.requesterName || '同學'}`}</span>
                          </div>
                          <button
                            type="button"
                            className="button small-button"
                            disabled={submitting}
                            onClick={() => void submitSong(item.videoId)}
                          >
                            {'再點一次'}
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {tab === 'leaderboard' && (
              <div className="music-board-grid">
                <section className="section">
                  <h2 className="section-title">{'熱門歌曲榜'}</h2>
                  {leaders === null ? (
                    <div className="skeleton skeleton-list glass" aria-busy="true">
                      <div className="skeleton-line short" />
                      <div className="skeleton-line mid" />
                    </div>
                  ) : leaders.songs.length === 0 ? (
                    <div className="panel glass">
                      <p className="empty">{'尚無統計資料。'}</p>
                    </div>
                  ) : (
                    <ul className="rows glass">
                      {leaders.songs.map((s, i) => (
                        <li key={s.videoId}>
                          <div className="row board-row">
                            <span className={`board-rank${i < 3 ? ' top' : ''}`}>{i + 1}</span>
                            <img
                              src={s.thumbnail}
                              alt=""
                              className="music-thumb-sm"
                              loading="lazy"
                              decoding="async"
                            />
                            <div className="row-main">
                              <span className="row-title music-track-title">{s.title}</span>
                              <span className="row-sub">{`${s.requestCount} 次點播`}</span>
                            </div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                <section className="section">
                  <h2 className="section-title">{'點歌達人榜'}</h2>
                  {leaders === null ? (
                    <div className="skeleton skeleton-list glass" aria-busy="true">
                      <div className="skeleton-line short" />
                      <div className="skeleton-line mid" />
                    </div>
                  ) : leaders.users.length === 0 ? (
                    <div className="panel glass">
                      <p className="empty">{'尚無統計資料。'}</p>
                    </div>
                  ) : (
                    <ul className="rows glass">
                      {leaders.users.map((u, i) => (
                        <li key={u.userId}>
                          <div className="row board-row">
                            <span className={`board-rank${i < 3 ? ' top' : ''}`}>{i + 1}</span>
                            <div className="row-main">
                              <span className="row-title">{u.displayName}</span>
                            </div>
                            <span className="row-end">
                              <strong>{u.requestCount}</strong>
                              <span>{'首'}</span>
                            </span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
            )}
          </div>

          <aside className="music-now-col" aria-label="正在播放">
            <section className="panel glass music-now-card">
              <div className="panel-head">
                <h2>{'正在播放'}</h2>
                <span className={`badge ${current ? 'tone-ok' : 'tone-muted'}`}>
                  {current ? 'Live' : '待命中'}
                </span>
              </div>

              {loading ? (
                <div className="skeleton-list" style={{ padding: 0 }} aria-busy="true">
                  <div className="skeleton-line mid" />
                  <div className="skeleton-line short" />
                </div>
              ) : current ? (
                <>
                  <div className="music-now-art-wrap">
                    <img
                      src={current.thumbnail}
                      alt=""
                      className="music-now-art"
                      loading="eager"
                      decoding="async"
                    />
                  </div>

                  <div style={{ display: 'grid', gap: 4 }}>
                    <h3 className="music-now-title">{current.title}</h3>
                    <p className="music-now-meta">
                      {current.channel || 'YouTube'} · {`點歌人：${current.requesterName || '同學'}`}
                    </p>
                  </div>

                  <div className="music-vote-box">
                    <div className="music-vote-head">
                      <span>{'投票切歌進度'}</span>
                      <strong>{`${current.votes} / ${settings.skipThreshold} 票`}</strong>
                    </div>
                    <div className="meter" aria-hidden="true">
                      <span style={{ width: `${votePct}%` }} />
                    </div>
                    <button
                      type="button"
                      className="button wide"
                      disabled={busyId === 'vote' || current.votedByMe}
                      onClick={() => void handleVoteSkip()}
                    >
                      <Icon name="skip" />
                      <span>
                        {current.votedByMe ? '已投下切歌票' : '投票切歌'}
                      </span>
                    </button>
                  </div>
                </>
              ) : (
                <div className="music-empty-now">
                  <span className="music-empty-now-icon" aria-hidden="true">
                    <Icon name="music" />
                  </span>
                  <p className="row-title" style={{ margin: 0 }}>{'目前沒有播放中的歌曲'}</p>
                  <p className="hint">{'在左側貼上 YouTube 網址，馬上點播第一首歌！'}</p>
                </div>
              )}
            </section>
          </aside>
        </div>
      </div>
      {confirmSheet}
    </main>
  );
}
