'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { InlineError } from '../../../components/Controls';
import { Icon } from '../../../components/Icon';
import { QrCode } from '../../../components/QrCode';
import { Mo } from '../../../components/Scene';
import { Sheet } from '../../../components/Sheet';
import { ListSkeleton } from '../../../components/Skeleton';
import { api, ApiError } from '../../../lib/api';
import type { MusicHistoryItem, MusicQueueItem, MusicSettings } from '../../../../../shared/contracts';

interface YTPlayer {
  loadVideoById: (videoId: string) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  mute: () => void;
  unMute: () => void;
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
    isAdmin?: boolean;
  };
}

/** The screen asks for songs as itself, with the code it is showing. */
const STAGE_CLIENT_ID = 'classroom-stage';
const STAGE_NAME = '大螢幕';

function formatClockTaipei(date: Date): string {
  return new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

export default function MusicPlayPage() {
  const [queue, setQueue] = useState<MusicQueueItem[]>([]);
  const [settings, setSettings] = useState<MusicSettings>({
    skipThreshold: 3,
    voteTimeoutSec: 60,
    volume: 100,
    version: 0,
  });
  const [localVolume, setLocalVolume] = useState<number>(100);
  const [canControl, setCanControl] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);

  const [tab, setTab] = useState<'next' | 'played'>('next');
  const [played, setPlayed] = useState<MusicHistoryItem[] | null>(null);
  const [pickedId, setPickedId] = useState<number | null>(null);
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [passkey, setPasskey] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState('');

  const [ytReady, setYtReady] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [muted, setMuted] = useState(false);
  const [theater, setTheater] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [clockText, setClockText] = useState('');
  const [busy, setBusy] = useState(false);
  const [offline, setOffline] = useState(false);
  const [siteOrigin, setSiteOrigin] = useState('https://morrow.allenwesu.workers.dev');
  const [qrToken, setQrToken] = useState<string>('');
  const [qrExpiresAt, setQrExpiresAt] = useState<number>(0);
  const [qrRemainingSec, setQrRemainingSec] = useState<number>(0);

  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), 3200);
  }, []);

  const playerRef = useRef<YTPlayer | null>(null);
  const stageElRef = useRef<HTMLDivElement | null>(null);
  const currentVideoRef = useRef<string | null>(null);
  const currentItemIdRef = useRef<number | null>(null);
  const currentQueueItemRef = useRef<{ id: number; videoId: string } | null>(null);
  const versionRef = useRef(0);
  const finishingRef = useRef(false);
  const canControlRef = useRef(false);
  const volumeRef = useRef(100);
  const lastServerVolRef = useRef<number | null>(null);
  const volSaveTimerRef = useRef<number | null>(null);
  const autoplayTimerRef = useRef<number | null>(null);
  const errorSkipTimerRef = useRef<number | null>(null);
  const siteOriginRef = useRef('https://morrow.allenwesu.workers.dev');

  useEffect(() => {
    canControlRef.current = canControl;
  }, [canControl]);

  useEffect(() => {
    volumeRef.current = localVolume;
  }, [localVolume]);

  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.origin) {
      setSiteOrigin(window.location.origin);
      siteOriginRef.current = window.location.origin;
    }
  }, []);

  // Live classroom clock
  useEffect(() => {
    const tick = () => setClockText(formatClockTaipei(new Date()));
    tick();
    const id = window.setInterval(tick, 15_000);
    return () => {
      window.clearInterval(id);
    };
  }, []);

  // Track Fullscreen API state
  useEffect(() => {
    const syncFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    syncFs();
    document.addEventListener('fullscreenchange', syncFs);
    return () => document.removeEventListener('fullscreenchange', syncFs);
  }, []);

  const fetchQrToken = useCallback(async () => {
    try {
      const res = await api<{
        success: true;
        data: { token: string; expiresAt: number; rotateSec: number };
      }>('/api/music/qr', { auth: false });
      setQrToken(res.data.token);
      setQrExpiresAt(res.data.expiresAt);
      setQrRemainingSec(Math.max(0, Math.ceil((res.data.expiresAt - Date.now()) / 1000)));
    } catch {
      // keep previous token on transient network error
    }
  }, []);

  // Fetch rotating QR code on mount & refresh immediately on reconnect / visibility
  useEffect(() => {
    void fetchQrToken();
    const onOnline = () => void fetchQrToken();
    const onVis = () => {
      if (document.visibilityState === 'visible') void fetchQrToken();
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [fetchQrToken]);

  // 1-second countdown and automatic rotation when expired
  useEffect(() => {
    if (!qrExpiresAt) return;
    const tick = () => {
      const rem = Math.max(0, Math.ceil((qrExpiresAt - Date.now()) / 1000));
      setQrRemainingSec(rem);
      if (rem <= 0) {
        void fetchQrToken();
      }
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [qrExpiresAt, fetchQrToken]);

  const fetchState = useCallback(async (force = false) => {
    try {
      const qs = !force && versionRef.current > 0 ? `?since=${versionRef.current}` : '';
      const res = await api<StateResp>(`/api/music/state${qs}`, { auth: false });
      setOffline(false);
      versionRef.current = res.data.version;
      setSettings(res.data.settings);
      setCanControl(Boolean(res.data.canControl));
      setIsAdmin(Boolean(res.data.isAdmin));
      if (!res.unchanged && res.data.queue) {
        setQueue(res.data.queue);
      }
      // Only overwrite local volume when the server's volume setting actually changed
      if (lastServerVolRef.current !== res.data.settings.volume) {
        lastServerVolRef.current = res.data.settings.volume;
        setLocalVolume(res.data.settings.volume);
        if (playerRef.current) {
          try {
            playerRef.current.setVolume(res.data.settings.volume);
          } catch {
            // ignore until ready
          }
        }
      }
    } catch {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setOffline(true);
      }
    }
  }, []);

  const advanceSong = useCallback(
    async (reason: 'ended' | 'error' = 'ended', endedVideoId?: string | null) => {
      if (finishingRef.current) return;
      const targetVideoId = endedVideoId ?? currentQueueItemRef.current?.videoId ?? null;
      if (!targetVideoId && !canControlRef.current) return;

      finishingRef.current = true;
      try {
        await api('/api/music/finish', {
          method: 'POST',
          auth: false,
          body: targetVideoId ? { videoId: targetVideoId, reason } : undefined,
        });
        await fetchState(true);
      } catch (err) {
        if (err instanceof ApiError && err.status !== 401) {
          showNotice(err.message || '無法自動切換至下一首');
        }
        // Always refresh queue state in case another display already advanced it
        await fetchState(true);
      } finally {
        finishingRef.current = false;
      }
    },
    [fetchState, showNotice]
  );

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

  // Visibility-aware 4s state polling + instant recovery on network reconnect
  useEffect(() => {
    void fetchState(true);
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchState(false);
      }
    }, 4000);
    const onOnline = () => {
      setOffline(false);
      void fetchState(true);
    };
    const onOffline = () => setOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    if (typeof navigator !== 'undefined' && !navigator.onLine) setOffline(true);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [fetchState]);

  const current = queue[0] ?? null;
  const waiting = queue.slice(1);
  const currentVideoId = current?.videoId ?? null;
  const currentItemId = current?.id ?? null;

  useEffect(() => {
    currentQueueItemRef.current =
      currentItemId !== null && currentVideoId
        ? { id: currentItemId, videoId: currentVideoId }
        : null;
  }, [currentItemId, currentVideoId]);

  useEffect(() => {
    if (autoplayTimerRef.current !== null) {
      window.clearTimeout(autoplayTimerRef.current);
      autoplayTimerRef.current = null;
    }
    if (errorSkipTimerRef.current !== null) {
      window.clearTimeout(errorSkipTimerRef.current);
      errorSkipTimerRef.current = null;
    }
    setAutoplayBlocked(false);

    if (!currentVideoId || currentItemId === null) {
      if (playerRef.current) {
        try {
          playerRef.current.destroy();
        } catch {
          // ignore
        }
        playerRef.current = null;
      }
      currentVideoRef.current = null;
      currentItemIdRef.current = null;
      setIsPlaying(false);
      return;
    }

    if (!ytReady || !stageElRef.current) return;
    if (
      currentItemIdRef.current === currentItemId &&
      currentVideoRef.current === currentVideoId &&
      playerRef.current
    ) {
      return;
    }

    currentItemIdRef.current = currentItemId;
    currentVideoRef.current = currentVideoId;
    const armAutoplayCheck = () => {
      if (autoplayTimerRef.current !== null) window.clearTimeout(autoplayTimerRef.current);
      autoplayTimerRef.current = window.setTimeout(() => {
        setAutoplayBlocked(true);
      }, 2200);
    };

    if (playerRef.current) {
      try {
        playerRef.current.loadVideoById(currentVideoId);
        armAutoplayCheck();
        return;
      } catch {
        try {
          playerRef.current.destroy();
        } catch {
          // ignore
        }
        playerRef.current = null;
      }
    }

    if (!window.YT?.Player) return;
    armAutoplayCheck();
    playerRef.current = new window.YT.Player(stageElRef.current, {
      videoId: currentVideoId,
      playerVars: {
        autoplay: 1,
        enablejsapi: 1,
        origin: siteOriginRef.current,
        rel: 0,
        modestbranding: 1,
        playsinline: 1,
      },
      events: {
        onReady: (e) => {
          e.target.setVolume(volumeRef.current);
        },
        onStateChange: (e) => {
          if (e.data === 1 || e.data === 3) {
            if (autoplayTimerRef.current !== null) {
              window.clearTimeout(autoplayTimerRef.current);
              autoplayTimerRef.current = null;
            }
            if (errorSkipTimerRef.current !== null) {
              window.clearTimeout(errorSkipTimerRef.current);
              errorSkipTimerRef.current = null;
            }
            setAutoplayBlocked(false);
            if (e.data === 1) setIsPlaying(true);
          } else if (e.data === 2 || e.data === -1) {
            setIsPlaying(false);
          } else if (e.data === 0) {
            setIsPlaying(false);
            const active = currentQueueItemRef.current;
            void advanceSong('ended', active?.videoId ?? null);
          }
        },
        onError: () => {
          setIsPlaying(false);
          const active = currentQueueItemRef.current;
          showNotice('這首不能播，換下一首');
          if (errorSkipTimerRef.current !== null) window.clearTimeout(errorSkipTimerRef.current);
          errorSkipTimerRef.current = window.setTimeout(() => {
            errorSkipTimerRef.current = null;
            void advanceSong('error', active?.videoId ?? null);
          }, 1500);
        },
      },
    });
  }, [ytReady, currentVideoId, currentItemId, advanceSong, showNotice]);

  useEffect(() => {
    return () => {
      if (volSaveTimerRef.current !== null) window.clearTimeout(volSaveTimerRef.current);
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
      if (autoplayTimerRef.current !== null) window.clearTimeout(autoplayTimerRef.current);
      if (errorSkipTimerRef.current !== null) window.clearTimeout(errorSkipTimerRef.current);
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

  const togglePlayPause = useCallback(() => {
    const p = playerRef.current;
    if (!p || !currentVideoId) return;
    try {
      if (isPlaying) p.pauseVideo();
      else p.playVideo();
    } catch {
      // ignore
    }
  }, [isPlaying, currentVideoId]);

  const toggleMute = useCallback(() => {
    const p = playerRef.current;
    setMuted((prev) => {
      const next = !prev;
      if (p) {
        try {
          if (next) p.mute();
          else p.unMute();
        } catch {
          // ignore
        }
      }
      return next;
    });
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      showNotice('這個瀏覽器要按 F11');
    }
  }, [showNotice]);

  const handleSkip = useCallback(async () => {
    if (!canControlRef.current) return;
    setBusy(true);
    try {
      await api('/api/music/skip', { method: 'POST', auth: false });
      showNotice('換下一首');
      await fetchState(true);
    } catch (err) {
      showNotice(err instanceof ApiError ? err.message : '無法切歌');
    } finally {
      setBusy(false);
    }
  }, [fetchState, showNotice]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.code === 'Space') {
        e.preventDefault();
        togglePlayPause();
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        void toggleFullscreen();
      } else if (e.key === 't' || e.key === 'T') {
        e.preventDefault();
        setTheater((v) => !v);
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        toggleMute();
      } else if ((e.key === 'n' || e.key === 'N') && canControlRef.current && currentVideoId) {
        e.preventDefault();
        void handleSkip();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [togglePlayPause, toggleFullscreen, toggleMute, handleSkip, currentVideoId]);

  const handleUnlock = async (e: FormEvent) => {
    e.preventDefault();
    if (!passkey.trim()) return;
    setUnlocking(true);
    setUnlockError('');
    try {
      await api('/api/classroom-desk/unlock', {
        method: 'POST',
        body: { code: passkey.trim() },
        auth: false,
      });
      setPasskey('');
      setUnlockOpen(false);
      showNotice('可以控制了');
      await fetchState(true);
    } catch (err) {
      setUnlockError(err instanceof ApiError ? err.message : '金鑰無效或已過期');
    } finally {
      setUnlocking(false);
    }
  };

  const handleLock = async () => {
    try {
      await api('/api/classroom-desk/lock', { method: 'POST', auth: false });
    } catch {
      // ignore
    }
    showNotice('鎖起來了');
    await fetchState(true);
  };

  const handleJump = async (id: number) => {
    setBusy(true);
    try {
      await api(`/api/music/jump/${id}`, { method: 'POST', auth: false });
      showNotice('換這首');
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

  const handleVolumeChange = (vol: number) => {
    setLocalVolume(vol);
    if (muted && vol > 0) setMuted(false);
    if (playerRef.current) {
      try {
        playerRef.current.unMute();
        playerRef.current.setVolume(vol);
      } catch {
        // ignore
      }
    }
    if (!canControl) return;
    lastServerVolRef.current = vol;
    setSettings((s) => ({ ...s, volume: vol }));
    if (volSaveTimerRef.current !== null) window.clearTimeout(volSaveTimerRef.current);
    volSaveTimerRef.current = window.setTimeout(() => {
      void api('/api/music/settings', {
        method: 'PATCH',
        body: { volume: vol },
        auth: false,
      }).catch(() => {});
    }, 250);
  };

  useEffect(() => {
    if (tab !== 'played') return;
    let live = true;
    api<{ success: true; data: MusicHistoryItem[] }>('/api/music/history', { auth: false })
      .then((res) => live && setPlayed(res.data))
      .catch(() => live && showNotice('讀不到播過的歌'));
    return () => {
      live = false;
    };
  }, [tab, currentItemId, showNotice]);

  const playAgain = async (song: MusicHistoryItem) => {
    setBusy(true);
    try {
      await api('/api/music/request', {
        method: 'POST',
        auth: false,
        headers: { 'X-Music-Qr-Token': qrToken, 'X-Music-Client-Id': STAGE_CLIENT_ID },
        body: { url: song.videoId, requesterName: STAGE_NAME },
      });
      showNotice('排進去了');
      await fetchState(true);
    } catch (err) {
      showNotice(err instanceof ApiError ? err.message : '沒有排進去');
    } finally {
      setBusy(false);
    }
  };

  const pickedAt = waiting.findIndex((song) => song.id === pickedId);
  const picked = waiting[pickedAt];

  const requestUrl = qrToken
    ? `${siteOrigin}/music/?k=${encodeURIComponent(qrToken)}`
    : `${siteOrigin}/music/`;
  const displayHostUrl = `${siteOrigin.replace(/^https?:\/\//, '')}/music`;
  const about = current
    ? [current.requesterName, current.votes > 0 && `切歌 ${current.votes}/${settings.skipThreshold}`].filter(Boolean).join('，')
    : '';
  const minutes = Math.floor(qrRemainingSec / 60);
  const seconds = String(qrRemainingSec % 60).padStart(2, '0');

  return (
    <main className={`stage${theater ? ' is-theater' : ''}`} aria-label="大螢幕點歌">
      <section className="stage-film" aria-label="影片">
        {current ? (
          <div className="stage-frame">
            <div ref={stageElRef} />
          </div>
        ) : (
          <div className="stage-idle">
            <div className="stage-code">
              <QrCode value={requestUrl} label="掃碼點歌" />
            </div>
            <div className="stage-ask">
              <h1>{'掃一下，點首歌'}</h1>
              <p>{displayHostUrl}</p>
            </div>
            <div className="stage-mo" aria-hidden="true">
              <Mo rising />
            </div>
          </div>
        )}
      </section>

      {!theater && (
        <aside className="stage-side" aria-label="歌單">
          <div className="segmented" role="tablist" aria-label="歌單">
            <button type="button" role="tab" aria-selected={tab === 'next'} onClick={() => setTab('next')}>
              {`接下來 ${waiting.length}`}
            </button>
            <button type="button" role="tab" aria-selected={tab === 'played'} onClick={() => setTab('played')}>
              {'播過'}
            </button>
          </div>
          <div className="stage-songs">
            {tab === 'next' ? (
              <ol className="list">
                {waiting.length === 0 && <li className="board-empty">{'沒有人在排隊'}</li>}
                {waiting.map((song, i) => (
                  <li key={song.id}>
                    <span className="board-rank">{i + 1}</span>
                    {canControl ? (
                      <button type="button" className="list-main" onClick={() => setPickedId(song.id)}>
                        <span className="song-name">{song.title}</span>
                      </button>
                    ) : (
                      <span className="song-name">{song.title}</span>
                    )}
                    {canControl && <Icon name="chevronRight" />}
                  </li>
                ))}
              </ol>
            ) : !played ? (
              <ListSkeleton rows={4} />
            ) : (
              <ul className="list">
                {played.length === 0 && <li className="board-empty">{'還沒播過歌'}</li>}
                {played.map((song) => (
                  <li key={song.id}>
                    <span className="song-name">{song.title}</span>
                    <button
                      type="button"
                      className="list-tool"
                      disabled={busy || !qrToken}
                      aria-label={`再播一次${song.title}`}
                      onClick={() => void playAgain(song)}
                    >
                      <Icon name="plus" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {current && (
            <div className="stage-scan">
              <div className="stage-code">
                <QrCode value={requestUrl} size={112} label="掃碼點歌" />
              </div>
              <p>
                <strong>{'掃碼點歌'}</strong>
                {qrRemainingSec > 0 && <span>{`${minutes}:${seconds} 後換新的`}</span>}
              </p>
            </div>
          )}
        </aside>
      )}

      <footer className="stage-bar">
        <Link href="/music/" className="key is-square" aria-label="回到點歌">
          <Icon name="chevronLeft" />
        </Link>
        <div className="stage-now">
          <p>{current ? current.title : 'Morrow 點歌'}</p>
          {offline ? <span role="status">{'沒有網路，連上就會繼續'}</span> : about && <span>{about}</span>}
        </div>
        {current && (
          <div className="stage-keys">
            {autoplayBlocked && !isPlaying ? (
              <button type="button" className="key is-main" onClick={togglePlayPause}>
                <Icon name="play" />
                {'開始播'}
              </button>
            ) : (
              <button type="button" className="key is-square" onClick={togglePlayPause} aria-label={isPlaying ? '暫停' : '播放'}>
                <Icon name={isPlaying ? 'pause' : 'play'} />
              </button>
            )}
            {canControl && (
              <button type="button" className="key is-square" disabled={busy} onClick={() => void handleSkip()} aria-label="下一首">
                <Icon name="skip" />
              </button>
            )}
          </div>
        )}
        <div className="stage-sound">
          <button type="button" className="key is-square" onClick={toggleMute} aria-label={muted ? '打開聲音' : '靜音'}>
            <Icon name={muted || localVolume === 0 ? 'volumeMute' : 'volume'} />
          </button>
          <input
            type="range"
            aria-label="音量"
            min={0}
            max={100}
            value={muted ? 0 : localVolume}
            onChange={(e) => handleVolumeChange(Number(e.target.value))}
          />
        </div>
        <div className="stage-keys">
          <button type="button" className="key is-square" aria-pressed={theater} onClick={() => setTheater((v) => !v)} aria-label={theater ? '打開歌單' : '收起歌單'}>
            <Icon name="panelRight" />
          </button>
          <button type="button" className="key is-square" onClick={() => void toggleFullscreen()} aria-label={isFullscreen ? '離開全螢幕' : '全螢幕'}>
            <Icon name={isFullscreen ? 'fullscreenExit' : 'fullscreen'} />
          </button>
          <Link href="/slides/desk/" className="key is-square" aria-label="班級電腦的簡報">
            <Icon name="slides" />
          </Link>
          {!canControl && (
            <button
              type="button"
              className="key is-square"
              onClick={() => {
                setUnlockError('');
                setUnlockOpen(true);
              }}
              aria-label="輸入金鑰來控制"
            >
              <Icon name="key" />
            </button>
          )}
          {canControl && !isAdmin && (
            <button type="button" className="key is-square" onClick={() => void handleLock()} aria-label="鎖起來">
              <Icon name="lock" />
            </button>
          )}
        </div>
        {clockText && <time className="stage-clock">{clockText}</time>}
      </footer>

      {notice && (
        <p className="stage-notice" role="status">
          {notice}
        </p>
      )}

      {picked && (
        <Sheet title={`第 ${pickedAt + 1} 首`} onClose={() => setPickedId(null)}>
          <div className="edit">
            <p className="answer">{picked.title}</p>
            <div className="keys-by-two">
              <button
                type="button"
                className="key is-main"
                disabled={busy}
                onClick={() => {
                  setPickedId(null);
                  void handleJump(picked.id);
                }}
              >
                {'現在播'}
              </button>
              <button
                type="button"
                className="key cat-exam"
                disabled={busy}
                onClick={() => {
                  setPickedId(null);
                  void handleDelete(picked.id);
                }}
              >
                {'拿掉'}
              </button>
              <button type="button" className="key" disabled={busy || pickedAt === 0} onClick={() => void handleMove(pickedAt, -1)}>
                {'往前'}
              </button>
              <button type="button" className="key" disabled={busy || pickedAt === waiting.length - 1} onClick={() => void handleMove(pickedAt, 1)}>
                {'往後'}
              </button>
            </div>
          </div>
        </Sheet>
      )}

      {unlockOpen && (
        <Sheet title="輸入金鑰" onClose={() => setUnlockOpen(false)}>
          <form className="edit" onSubmit={handleUnlock}>
            <input
              type="text"
              className="input seat-input"
              aria-label="電腦金鑰"
              value={passkey}
              onChange={(e) => setPasskey(e.target.value.toUpperCase())}
              placeholder="K7M-9P2"
              maxLength={16}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              autoFocus
            />
            {unlockError && <InlineError message={unlockError} />}
            <button type="submit" className="key is-main is-big" disabled={unlocking || !passkey.trim()}>
              {unlocking ? '打開中…' : '打開'}
            </button>
          </form>
        </Sheet>
      )}
    </main>
  );
}
