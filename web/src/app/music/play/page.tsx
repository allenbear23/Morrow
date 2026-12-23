'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { PageHead } from '../../../components/PageHead';
import { Icon } from '../../../components/Icon';
import { api, ApiError } from '../../../lib/api';
import { useApp } from '../../../lib/store';
import type { MusicQueueItem, MusicSettings } from '../../../../../shared/contracts';

interface YTPlayer {
  loadVideoById: (videoId: string) => void;
  setVolume: (vol: number) => void;
  destroy: () => void;
}

declare global {
  interface Window {
    YT?: {
      Player: new (
        el: HTMLElement | string,
        opts: {
          videoId?: string;
          playerVars?: Record<string, number | string>;
          events?: {
            onReady?: (e: { target: YTPlayer }) => void;
            onStateChange?: (e: { data: number }) => void;
            onError?: () => void;
          };
        }
      ) => YTPlayer;
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

interface StateResp {
  success: true;
  unchanged?: boolean;
  data: {
    version: number;
    settings: MusicSettings;
    queue?: MusicQueueItem[];
    canControl?: boolean;
  };
}

export default function MusicPlayPage() {
  const app = useApp();
  const [queue, setQueue] = useState<MusicQueueItem[]>([]);
  const [settings, setSettings] = useState<MusicSettings>({
    skipThreshold: 3,
    voteTimeoutSec: 60,
    volume: 100,
    version: 0,
  });
  const [canControl, setCanControl] = useState(false);
  const [passkey, setPasskey] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [ytReady, setYtReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), 3500);
  }, []);

  const playerRef = useRef<YTPlayer | null>(null);
  const stageElRef = useRef<HTMLDivElement | null>(null);
  const currentVideoRef = useRef<string | null>(null);
  const versionRef = useRef(0);
  const finishingRef = useRef(false);
  const canControlRef = useRef(false);

  useEffect(() => {
    canControlRef.current = canControl;
  }, [canControl]);

  const fetchState = useCallback(async (force = false) => {
    try {
      const qs = !force && versionRef.current > 0 ? `?since=${versionRef.current}` : '';
      const res = await api<StateResp>(`/api/music/state${qs}`, { auth: false });
      versionRef.current = res.data.version;
      setSettings(res.data.settings);
      setCanControl(Boolean(res.data.canControl));
      if (!res.unchanged && res.data.queue) {
        setQueue(res.data.queue);
      }
      if (playerRef.current) {
        try {
          playerRef.current.setVolume(res.data.settings.volume);
        } catch {
          // ignore until player ready
        }
      }
    } catch {
      // keep existing UI
    }
  }, []);

  const advanceSong = useCallback(async () => {
    if (!canControlRef.current || finishingRef.current) return;
    finishingRef.current = true;
    try {
      await api('/api/music/finish', { method: 'POST', auth: false });
      await fetchState(true);
    } catch {
      // ignore
    } finally {
      finishingRef.current = false;
    }
  }, [fetchState]);

  // Lazy-load YouTube IFrame API only on /music/play/
  useEffect(() => {
    if (window.YT?.Player) {
      setYtReady(true);
      return;
    }
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (prev) prev();
      setYtReady(true);
    };
    const existing = document.querySelector('script[src="https://www.youtube.com/iframe_api"]');
    if (!existing) {
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      document.head.appendChild(script);
    }
  }, []);

  // Poll every 4s only when visible
  useEffect(() => {
    void fetchState(true);
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchState(false);
      }
    }, 4000);
    return () => window.clearInterval(id);
  }, [fetchState]);

  const current = queue[0] ?? null;
  const waiting = queue.slice(1);

  // Create or update YouTube player when current video changes
  useEffect(() => {
    if (!ytReady || !stageElRef.current || !current) return;
    if (currentVideoRef.current === current.videoId && playerRef.current) return;

    currentVideoRef.current = current.videoId;
    if (playerRef.current) {
      try {
        playerRef.current.loadVideoById(current.videoId);
        return;
      } catch {
        playerRef.current.destroy();
        playerRef.current = null;
      }
    }

    if (!window.YT?.Player) return;
    playerRef.current = new window.YT.Player(stageElRef.current, {
      videoId: current.videoId,
      playerVars: {
        autoplay: 1,
        rel: 0,
        modestbranding: 1,
        playsinline: 1,
      },
      events: {
        onReady: (e) => {
          e.target.setVolume(settings.volume);
        },
        onStateChange: (e) => {
          // 0 = ENDED
          if (e.data === 0) void advanceSong();
        },
        onError: () => {
          void advanceSong();
        },
      },
    });
  }, [ytReady, current, advanceSong, settings.volume]);

  useEffect(() => {
    return () => {
      if (playerRef.current) {
        try {
          playerRef.current.destroy();
        } catch {
          // ignore
        }
        playerRef.current = null;
      }
    };
  }, []);

  const handleUnlock = async (e: FormEvent) => {
    e.preventDefault();
    if (!passkey.trim()) return;
    setUnlocking(true);
    try {
      await api('/api/classroom-desk/unlock', {
        method: 'POST',
        body: { code: passkey.trim() },
        auth: false,
      });
      setPasskey('');
      showNotice('已解鎖播放控制權限');
      await fetchState(true);
    } catch (err) {
      showNotice(err instanceof ApiError ? err.message : '金鑰無效或已過期');
    } finally {
      setUnlocking(false);
    }
  };

  const handleSkip = async () => {
    setBusy(true);
    try {
      await api('/api/music/skip', { method: 'POST', auth: false });
      showNotice('已跳過目前歌曲');
      await fetchState(true);
    } catch (err) {
      showNotice(err instanceof ApiError ? err.message : '無法跳過');
    } finally {
      setBusy(false);
    }
  };

  const handleJump = async (id: number) => {
    setBusy(true);
    try {
      await api(`/api/music/jump/${id}`, { method: 'POST', auth: false });
      showNotice('已插播該首歌曲');
      await fetchState(true);
    } catch (err) {
      showNotice(err instanceof ApiError ? err.message : '插播失敗');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: number) => {
    setBusy(true);
    try {
      await api(`/api/music/admin/queue/${id}`, { method: 'DELETE', auth: false });
      await fetchState(true);
    } catch (err) {
      showNotice(err instanceof ApiError ? err.message : '刪除失敗');
    } finally {
      setBusy(false);
    }
  };

  const handleMove = async (waitingIdx: number, dir: -1 | 1) => {
    const nextIdx = waitingIdx + dir;
    if (!current || nextIdx < 0 || nextIdx >= waiting.length) return;
    const nextWaiting = [...waiting];
    const [moved] = nextWaiting.splice(waitingIdx, 1);
    nextWaiting.splice(nextIdx, 0, moved!);
    const orderedIds = [current.id, ...nextWaiting.map((x) => x.id)];
    setBusy(true);
    try {
      await api('/api/music/reorder', {
        method: 'POST',
        body: { orderedIds },
        auth: false,
      });
      await fetchState(true);
    } catch (err) {
      showNotice(err instanceof ApiError ? err.message : '排序失敗');
    } finally {
      setBusy(false);
    }
  };

  const handleVolumeChange = async (vol: number) => {
    setSettings((s) => ({ ...s, volume: vol }));
    if (playerRef.current) {
      try {
        playerRef.current.setVolume(vol);
      } catch {
        // ignore
      }
    }
    if (!canControl) return;
    try {
      await api('/api/music/settings', {
        method: 'PATCH',
        body: { volume: vol },
        auth: false,
      });
    } catch {
      // ignore
    }
  };

  return (
    <main className="page">
      <div className="page-inner music-shell">
        <PageHead
          title="播放頁"
          sub="班級電腦點歌播放器"
          actions={
            <>
              <Link href="/music/" className="button small">
                <Icon name="music" />
                <span>點歌頁</span>
              </Link>
              <Link href="/slides/desk/" className="button small">
                <Icon name="monitor" />
                <span>簡報講台</span>
              </Link>
            </>
          }
        />

        {notice && (
          <div className="card" role="status" style={{ padding: '10px 14px', fontSize: '0.88rem' }}>
            {notice}
          </div>
        )}

        {!canControl && (
          <section className="card">
            <form className="music-input-row" onSubmit={handleUnlock}>
              <span className="music-sub" style={{ whiteSpace: 'normal' }}>
                輸入講台限時金鑰即可解鎖切歌、插播與排序（與簡報講台共用同一組金鑰）：
              </span>
              <input
                type="text"
                className="input"
                style={{ maxWidth: 160 }}
                value={passkey}
                onChange={(e) => setPasskey(e.target.value)}
                placeholder="例如 ABC-234"
                maxLength={16}
              />
              <button type="submit" className="button small primary" disabled={unlocking || !passkey.trim()}>
                <Icon name="key" />
                <span>{unlocking ? '驗證中…' : '解鎖控制'}</span>
              </button>
            </form>
          </section>
        )}

        <div className="music-player-grid">
          <section className="card">
            <div className="music-stage">
              {current ? (
                <div ref={stageElRef} />
              ) : (
                <div
                  style={{
                    display: 'grid',
                    placeItems: 'center',
                    color: '#a1a1aa',
                    fontSize: '0.95rem',
                  }}
                >
                  目前沒有排隊中的歌曲
                </div>
              )}
            </div>

            {current && (
              <div style={{ marginTop: 12 }}>
                <p className="music-title" style={{ fontSize: '1.08rem' }}>{current.title}</p>
                <p className="music-sub" style={{ marginTop: 4 }}>
                  {current.channel || 'YouTube'} · 點歌人：{current.requesterName || '同學'} · 投票切歌 {current.votes}/{settings.skipThreshold}
                </p>
              </div>
            )}

            <div className="music-controls-bar">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <label htmlFor="music-vol" className="music-sub">音量 {settings.volume}%</label>
                <input
                  id="music-vol"
                  type="range"
                  min={0}
                  max={100}
                  value={settings.volume}
                  onChange={(e) => void handleVolumeChange(Number(e.target.value))}
                  disabled={!canControl}
                />
              </div>

              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="button small"
                  onClick={() => void fetchState(true)}
                >
                  重新整理
                </button>
                {canControl && current && (
                  <button
                    type="button"
                    className="button small primary"
                    disabled={busy}
                    onClick={() => void handleSkip()}
                  >
                    <Icon name="skip" />
                    <span>下一首</span>
                  </button>
                )}
              </div>
            </div>
          </section>

          <section className="card">
            <strong style={{ display: 'block', marginBottom: 10 }}>
              接下來播放（{waiting.length}）
            </strong>
            {waiting.length === 0 ? (
              <p className="music-sub">清單已空，請同學到點歌頁加歌。</p>
            ) : (
              <div className="music-list">
                {waiting.map((item, idx) => (
                  <div key={item.id} className="music-row">
                    <span className="music-rank">{idx + 1}</span>
                    <div className="music-meta" style={{ flex: 1 }}>
                      <p className="music-title">{item.title}</p>
                      <p className="music-sub">{item.requesterName || '同學'}</p>
                    </div>
                    {canControl && (
                      <div className="music-row-actions">
                        <button
                          type="button"
                          className="button small"
                          disabled={busy}
                          onClick={() => void handleJump(item.id)}
                          title="插播"
                        >
                          插播
                        </button>
                        <button
                          type="button"
                          className="button small"
                          disabled={busy || idx === 0}
                          onClick={() => void handleMove(idx, -1)}
                          aria-label="上移"
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="button small"
                          disabled={busy || idx === waiting.length - 1}
                          onClick={() => void handleMove(idx, 1)}
                          aria-label="下移"
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          className="button small"
                          disabled={busy}
                          onClick={() => void handleDelete(item.id)}
                          aria-label="刪除"
                        >
                          ✕
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
