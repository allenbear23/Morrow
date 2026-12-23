'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Note } from '../../components/Confirm';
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
  const [submitting, setSubmitting] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<MusicSearchResult[] | null>(null);

  const [history, setHistory] = useState<MusicHistoryItem[] | null>(null);
  const [leaders, setLeaders] = useState<{ users: MusicUserLeader[]; songs: MusicSongLeader[] } | null>(null);
  const [busyId, setBusyId] = useState<number | string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const noteTimerRef = useRef<number | null>(null);
  const showNote = useCallback((text: string, ok = true) => {
    setNote({ ok, text });
    if (noteTimerRef.current !== null) window.clearTimeout(noteTimerRef.current);
    noteTimerRef.current = window.setTimeout(() => setNote(null), 4000);
  }, []);

  const versionRef = useRef(0);
  const pollTimerRef = useRef<number | null>(null);

  const fetchState = useCallback(async (force = false) => {
    try {
      const qs = !force && versionRef.current > 0 ? `?since=${versionRef.current}` : '';
      const res = await api<StateResp>(`/api/music/state${qs}`, { auth: false });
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
  }, []);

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

  // Visibility-aware polling (pauses immediately when tab is hidden)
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
    start();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVis);
      if (noteTimerRef.current !== null) window.clearTimeout(noteTimerRef.current);
    };
  }, [fetchState]);

  // Lazy load tab data only when visited
  useEffect(() => {
    if (tab === 'history' && history === null) void loadHistory();
    if (tab === 'leaderboard' && leaders === null) void loadLeaders();
  }, [tab, history, leaders, loadHistory, loadLeaders]);

  const looksLikeUrlOrId = (val: string) =>
    /youtube\.com|youtu\.be|^[A-Za-z0-9_-]{11}$/i.test(val.trim());

  const submitSong = useCallback(
    async (urlOrId: string) => {
      if (!app.user) {
        showNote('請先用 LINE 登入再點歌', false);
        return;
      }
      setSubmitting(true);
      try {
        await api('/api/music/request', {
          method: 'POST',
          body: { url: urlOrId.trim() },
        });
        setQuery('');
        setSearchResults(null);
        showNote('已加入班級點歌清單！', true);
        await fetchState(true);
      } catch (err) {
        showNote(err instanceof ApiError ? err.message : '點歌失敗，請稍後再試', false);
      } finally {
        setSubmitting(false);
      }
    },
    [app.user, fetchState, showNote]
  );

  const handleFormSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const val = query.trim();
    if (!val) return;
    if (looksLikeUrlOrId(val)) {
      await submitSong(val);
      return;
    }
    setSearching(true);
    try {
      const res = await api<{
        success: true;
        searchConfigured: boolean;
        data: MusicSearchResult[];
      }>(`/api/music/search?q=${encodeURIComponent(val)}`, { auth: false });
      setSearchConfigured(res.searchConfigured);
      setSearchResults(res.data);
      if (res.data.length === 0) {
        showNote(
          res.searchConfigured
            ? '找不到相關影片，試試換關鍵字或貼上 YouTube 連結'
            : '尚未設定 YouTube 搜尋金鑰，目前僅搜尋點歌紀錄；請直接貼上 YouTube 網址',
          false
        );
      }
    } catch (err) {
      showNote(err instanceof ApiError ? err.message : '搜尋失敗', false);
    } finally {
      setSearching(false);
    }
  };

  const handleWithdraw = async (id: number) => {
    setBusyId(id);
    try {
      await api(`/api/music/queue/${id}`, { method: 'DELETE' });
      showNote('已撤回點歌', true);
      await fetchState(true);
    } catch (err) {
      showNote(err instanceof ApiError ? err.message : '撤回失敗', false);
    } finally {
      setBusyId(null);
    }
  };

  const handleVoteSkip = async () => {
    if (!app.user) {
      showNote('請先用 LINE 登入再投票切歌', false);
      return;
    }
    setBusyId('vote');
    try {
      const res = await api<{ success: true; message: string }>('/api/music/vote-skip', {
        method: 'POST',
      });
      showNote(res.message, true);
      await fetchState(true);
    } catch (err) {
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
                      : looksLikeUrlOrId(query)
                        ? '加入清單'
                        : '搜尋'}
                </button>
              </form>

              <Note note={note} />

              {!app.user && (
                <p className="hint" style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 4 }}>
                  <span>{'瀏覽清單免登入；要點歌或投票切歌請先'}</span>
                  <button
                    type="button"
                    className="link-button"
                    style={{ minHeight: 0, padding: '2px 4px', fontSize: 'inherit' }}
                    onClick={app.login}
                  >
                    {'用 LINE 登入'}
                  </button>
                </p>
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
                      const isMine = Boolean(app.user && item.requesterId === app.user.userId);
                      return (
                        <li key={item.id}>
                          <div className="row">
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
                                {item.requesterName || '同學'}
                                {item.channel ? ` · ${item.channel}` : ''}
                              </span>
                            </div>
                            {(isMine || app.isAdmin) && (
                              <button
                                type="button"
                                className="button small-button"
                                disabled={busyId === item.id}
                                onClick={() => void handleWithdraw(item.id)}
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
                    <span className="music-now-live-pill">
                      <span className="music-live-dot" aria-hidden="true" />
                      <span>{'教室播放中'}</span>
                    </span>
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
    </main>
  );
}
