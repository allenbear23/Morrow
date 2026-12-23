'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { PageHead } from '../../components/PageHead';
import { Icon } from '../../components/Icon';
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
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), 3500);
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
      // Keep previous UI state silently on transient poll error.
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
      showNotice('無法載入播放紀錄');
    }
  }, [app]);

  const loadLeaders = useCallback(async () => {
    try {
      const res = await api<{
        success: true;
        data: { users: MusicUserLeader[]; songs: MusicSongLeader[] };
      }>('/api/music/leaderboards', { auth: false });
      setLeaders(res.data);
    } catch {
      showNotice('無法載入排行榜');
    }
  }, [app]);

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
        showNotice('請先用 LINE 登入再點歌');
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
        showNotice('已加入點歌清單！');
        await fetchState(true);
      } catch (err) {
        showNotice(err instanceof ApiError ? err.message : '點歌失敗，請稍後再試');
      } finally {
        setSubmitting(false);
      }
    },
    [app, fetchState]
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
        showNotice(
          res.searchConfigured
            ? '找不到相關影片，試試換關鍵字或貼上 YouTube 連結'
            : '尚未設定 YouTube 搜尋金鑰，目前僅搜尋點歌紀錄；請直接貼上 YouTube 網址'
        );
      }
    } catch (err) {
      showNotice(err instanceof ApiError ? err.message : '搜尋失敗');
    } finally {
      setSearching(false);
    }
  };

  const handleWithdraw = async (id: number) => {
    setBusyId(id);
    try {
      await api(`/api/music/queue/${id}`, { method: 'DELETE' });
      showNotice('已撤回點歌');
      await fetchState(true);
    } catch (err) {
      showNotice(err instanceof ApiError ? err.message : '撤回失敗');
    } finally {
      setBusyId(null);
    }
  };

  const handleVoteSkip = async () => {
    if (!app.user) {
      showNotice('請先用 LINE 登入再投票');
      return;
    }
    setBusyId('vote');
    try {
      const res = await api<{ success: true; message: string }>('/api/music/vote-skip', {
        method: 'POST',
      });
      showNotice(res.message);
      await fetchState(true);
    } catch (err) {
      showNotice(err instanceof ApiError ? err.message : '投票失敗');
    } finally {
      setBusyId(null);
    }
  };

  const current = queue[0] ?? null;
  const waiting = queue.slice(1);

  return (
    <main className="page">
      <div className="page-inner music-shell">
        <PageHead
          title="點歌"
          sub="班級點歌系統"
          actions={
            <>
              <Link href="/music/play/" className="button small">
                <Icon name="play" />
                <span>播放頁</span>
              </Link>
              {app.isAdmin && (
                <Link href="/music/admin/" className="button small">
                  <Icon name="settings" />
                  <span>管理</span>
                </Link>
              )}
            </>
          }
        />

        {notice && (
          <div className="card" role="status" style={{ padding: '10px 14px', fontSize: '0.88rem' }}>
            {notice}
          </div>
        )}

        <section className="card">
          <form className="music-input-row" onSubmit={handleFormSubmit}>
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
                  ? '貼上 YouTube 網址 / ID，或輸入歌名搜尋'
                  : '貼上 YouTube 網址或影片 ID（也可用關鍵字找點過的歌）'
              }
              maxLength={300}
            />
            <button
              type="submit"
              className="button primary"
              disabled={submitting || searching || !query.trim()}
            >
              {submitting ? '加入中…' : searching ? '搜尋中…' : looksLikeUrlOrId(query) ? '點歌' : '搜尋 / 點歌'}
            </button>
          </form>

          {!app.user && (
            <p className="music-sub" style={{ marginTop: 8 }}>
              瀏覽清單免登入；要點歌或投票切歌請先
              <button
                type="button"
                className="link-button"
                style={{ marginLeft: 4 }}
                onClick={app.login}
              >
                用 LINE 登入
              </button>
              。
            </p>
          )}

          {searchResults && (
            <div style={{ marginTop: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <span className="music-sub">
                  搜尋結果（{searchResults.length}）
                  {!searchConfigured && ' · 來自點歌紀錄'}
                </span>
                <button
                  type="button"
                  className="button small"
                  onClick={() => setSearchResults(null)}
                >
                  清除
                </button>
              </div>
              <div className="music-list">
                {searchResults.map((r) => (
                  <div key={r.videoId} className="music-row">
                    <img
                      src={r.thumbnail}
                      alt=""
                      className="music-thumb-sm"
                      loading="lazy"
                      decoding="async"
                    />
                    <div className="music-meta" style={{ flex: 1 }}>
                      <p className="music-title">{r.title}</p>
                      <p className="music-sub">{r.channel || 'YouTube'}</p>
                    </div>
                    <button
                      type="button"
                      className="button small primary"
                      disabled={submitting}
                      onClick={() => void submitSong(r.videoId)}
                    >
                      點播
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        <section className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <strong>正在播放</strong>
            {current && (
              <button
                type="button"
                className="button small"
                disabled={busyId === 'vote' || current.votedByMe}
                onClick={() => void handleVoteSkip()}
              >
                <Icon name="skip" />
                <span>
                  {current.votedByMe ? '已投切歌' : '投票切歌'}（{current.votes}/{settings.skipThreshold}）
                </span>
              </button>
            )}
          </div>

          {loading ? (
            <p className="music-sub">載入中…</p>
          ) : current ? (
            <div className="music-now">
              <img
                src={current.thumbnail}
                alt=""
                className="music-thumb"
                loading="lazy"
                decoding="async"
              />
              <div className="music-meta">
                <p className="music-title">{current.title}</p>
                <p className="music-sub">{current.channel || 'YouTube'}</p>
                <p className="music-sub">點歌人：{current.requesterName || '同學'}</p>
              </div>
            </div>
          ) : (
            <p className="music-sub">目前沒有歌曲，快來點第一首歌吧！</p>
          )}
        </section>

        <div className="music-tabs" role="tablist" aria-label="點歌資訊分頁">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'queue'}
            className={`music-tab${tab === 'queue' ? ' is-active' : ''}`}
            onClick={() => setTab('queue')}
          >
            排隊中（{waiting.length}）
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'history'}
            className={`music-tab${tab === 'history' ? ' is-active' : ''}`}
            onClick={() => setTab('history')}
          >
            播放紀錄
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'leaderboard'}
            className={`music-tab${tab === 'leaderboard' ? ' is-active' : ''}`}
            onClick={() => setTab('leaderboard')}
          >
            排行榜
          </button>
        </div>

        {tab === 'queue' && (
          <section className="card">
            {waiting.length === 0 ? (
              <p className="music-sub">目前沒有排隊等待中的歌曲。</p>
            ) : (
              <div className="music-list">
                {waiting.map((item, idx) => {
                  const isMine = Boolean(app.user && item.requesterId === app.user.userId);
                  return (
                    <div key={item.id} className="music-row">
                      <span className="music-rank">{idx + 1}</span>
                      <img
                        src={item.thumbnail}
                        alt=""
                        className="music-thumb-sm"
                        loading="lazy"
                        decoding="async"
                      />
                      <div className="music-meta" style={{ flex: 1 }}>
                        <p className="music-title">{item.title}</p>
                        <p className="music-sub">
                          {item.requesterName || '同學'}
                          {item.channel ? ` · ${item.channel}` : ''}
                        </p>
                      </div>
                      {(isMine || app.isAdmin) && (
                        <button
                          type="button"
                          className="button small"
                          disabled={busyId === item.id}
                          onClick={() => void handleWithdraw(item.id)}
                        >
                          撤回
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {tab === 'history' && (
          <section className="card">
            {history === null ? (
              <p className="music-sub">載入播放紀錄中…</p>
            ) : history.length === 0 ? (
              <p className="music-sub">尚無播放紀錄。</p>
            ) : (
              <div className="music-list">
                {history.map((item) => (
                  <div key={item.id} className="music-row">
                    <img
                      src={item.thumbnail}
                      alt=""
                      className="music-thumb-sm"
                      loading="lazy"
                      decoding="async"
                    />
                    <div className="music-meta" style={{ flex: 1 }}>
                      <p className="music-title">{item.title}</p>
                      <p className="music-sub">{item.requesterName || '同學'}</p>
                    </div>
                    <button
                      type="button"
                      className="button small"
                      disabled={submitting}
                      onClick={() => void submitSong(item.videoId)}
                    >
                      再點一次
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {tab === 'leaderboard' && (
          <div className="music-player-grid">
            <section className="card">
              <strong style={{ display: 'block', marginBottom: 10 }}>熱門歌曲榜</strong>
              {leaders === null ? (
                <p className="music-sub">載入中…</p>
              ) : leaders.songs.length === 0 ? (
                <p className="music-sub">尚無統計資料。</p>
              ) : (
                <div className="music-list">
                  {leaders.songs.map((s, i) => (
                    <div key={s.videoId} className="music-row">
                      <span className="music-rank">{i + 1}</span>
                      <img
                        src={s.thumbnail}
                        alt=""
                        className="music-thumb-sm"
                        loading="lazy"
                        decoding="async"
                      />
                      <div className="music-meta" style={{ flex: 1 }}>
                        <p className="music-title">{s.title}</p>
                        <p className="music-sub">{s.requestCount} 次點播</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="card">
              <strong style={{ display: 'block', marginBottom: 10 }}>點歌達人榜</strong>
              {leaders === null ? (
                <p className="music-sub">載入中…</p>
              ) : leaders.users.length === 0 ? (
                <p className="music-sub">尚無統計資料。</p>
              ) : (
                <div className="music-list">
                  {leaders.users.map((u, i) => (
                    <div key={u.userId} className="music-row">
                      <span className="music-rank">{i + 1}</span>
                      <div className="music-meta" style={{ flex: 1 }}>
                        <p className="music-title">{u.displayName}</p>
                        <p className="music-sub">{u.requestCount} 首</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </main>
  );
}
