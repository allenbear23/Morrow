'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { InlineError } from '../../../components/Controls';
import { Icon, type AnyIconName } from '../../../components/Icon';
import { QrCode } from '../../../components/QrCode';
import { Sheet } from '../../../components/Sheet';
import { api, ApiError } from '../../../lib/api';
import { useTheme, type ThemePreference } from '../../../lib/theme';
import type { MusicQueueItem, MusicSettings } from '../../../../../shared/contracts';

const NEXT_THEME: Record<ThemePreference, ThemePreference> = {
  system: 'light',
  light: 'dark',
  dark: 'system',
};

const THEME_LABEL: Record<ThemePreference, string> = {
  system: '外觀：跟隨系統',
  light: '外觀：淺色',
  dark: '外觀：深色',
};

const THEME_ICON: Record<ThemePreference, AnyIconName> = {
  system: 'monitor',
  light: 'sun',
  dark: 'moon',
};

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

function formatClockTaipei(date: Date): string {
  return new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

export default function MusicPlayPage() {
  const { theme, setTheme } = useTheme();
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

  const [menuOpen, setMenuOpen] = useState(false);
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

  const menuWrapRef = useRef<HTMLDivElement | null>(null);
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

  // Close overflow menu on outside click or Escape
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onEsc);
    };
  }, [menuOpen]);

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
          showNotice('此影片無法播放，即將自動跳下一首');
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
      showNotice('此瀏覽器不支援自動全螢幕，可按 F11');
    }
  }, [showNotice]);

  const handleSkip = useCallback(async () => {
    if (!canControlRef.current) return;
    setBusy(true);
    try {
      await api('/api/music/skip', { method: 'POST', auth: false });
      showNotice('已切至下一首');
      await fetchState(true);
    } catch (err) {
      showNotice(err instanceof ApiError ? err.message : '無法切歌');
    } finally {
      setBusy(false);
    }
  }, [fetchState, showNotice]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (unlockOpen) return;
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
  }, [unlockOpen, togglePlayPause, toggleFullscreen, toggleMute, handleSkip, currentVideoId]);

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
      showNotice('已解鎖播放控制');
      await fetchState(true);
    } catch (err) {
      setUnlockError(err instanceof ApiError ? err.message : '金鑰無效或已過期');
    } finally {
      setUnlocking(false);
    }
  };

  const handleLock = async () => {
    setMenuOpen(false);
    try {
      await api('/api/classroom-desk/lock', { method: 'POST', auth: false });
    } catch {
      // ignore
    }
    showNotice('已鎖定播放控制');
    await fetchState(true);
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

  const requestUrl = qrToken
    ? `${siteOrigin}/music/?k=${encodeURIComponent(qrToken)}`
    : `${siteOrigin}/music/`;
  const qrCountdownText =
    qrRemainingSec > 0
      ? `${String(Math.floor(qrRemainingSec / 60)).padStart(2, '0')}:${String(qrRemainingSec % 60).padStart(2, '0')} 後更新`
      : '';
  const displayHostUrl = `${siteOrigin.replace(/^https?:\/\//, '')}/music`;
  const votePct = current
    ? Math.min(100, Math.round((current.votes / Math.max(1, settings.skipThreshold)) * 100))
    : 0;

  const metaParts: string[] = [];
  if (current) {
    metaParts.push(current.channel || 'YouTube');
    if (current.requesterName) metaParts.push(current.requesterName);
    if (current.votes > 0) metaParts.push(`切歌投票 ${current.votes}/${settings.skipThreshold}`);
  }

  return (
    <main className="tv-stage" aria-label="教室大螢幕點歌播放台">
      <header className="tv-topbar">
        <div className="tv-brand">
          <span className={`tv-presence-dot${current ? ' is-live' : ''}`} aria-hidden="true" />
          <h1 className="tv-brand-title">{'Morrow 點歌'}</h1>
          {offline && (
            <span className="tv-offline-pill" role="status">
              {'離線中 · 重連後自動恢復'}
            </span>
          )}
        </div>

        <div className="tv-topbar-right">
          {clockText && <time className="tv-clock" aria-label="目前時間">{clockText}</time>}

          {!canControl && (
            <button
              type="button"
              className="tv-icon-ctrl"
              onClick={() => {
                setUnlockError('');
                setUnlockOpen(true);
              }}
              aria-label="解鎖控制"
              title="輸入講台金鑰解鎖控制"
            >
              <Icon name="key" />
            </button>
          )}

          <div className="tv-menu-wrap" ref={menuWrapRef}>
            <button
              type="button"
              className={`tv-icon-ctrl${menuOpen ? ' is-active' : ''}`}
              aria-label="更多選項"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((o) => !o)}
            >
              <Icon name="more" />
            </button>

            {menuOpen && (
              <div className="tv-menu" role="menu" aria-label="播放器選單">
                <button
                  type="button"
                  role="menuitem"
                  className="tv-menu-item"
                  onClick={() => {
                    setTheater((v) => !v);
                    setMenuOpen(false);
                  }}
                >
                  <Icon name="panelRight" />
                  <span>{theater ? '顯示歌單' : '劇院模式'}</span>
                  <kbd>T</kbd>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="tv-menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    void toggleFullscreen();
                  }}
                >
                  <Icon name={isFullscreen ? 'fullscreenExit' : 'fullscreen'} />
                  <span>{isFullscreen ? '退出全螢幕' : '全螢幕'}</span>
                  <kbd>F</kbd>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="tv-menu-item"
                  onClick={() => {
                    setTheme(NEXT_THEME[theme]);
                  }}
                >
                  <Icon name={THEME_ICON[theme]} />
                  <span>{THEME_LABEL[theme]}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="tv-menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    void fetchState(true);
                    showNotice('已重新整理歌單');
                  }}
                >
                  <Icon name="refresh" />
                  <span>{'重新整理'}</span>
                </button>

                <div className="tv-menu-sep" role="separator" />

                <Link
                  href="/music/"
                  role="menuitem"
                  className="tv-menu-item"
                  onClick={() => setMenuOpen(false)}
                >
                  <Icon name="music" />
                  <span>{'前往點歌頁'}</span>
                </Link>
                <Link
                  href="/slides/desk/"
                  role="menuitem"
                  className="tv-menu-item"
                  onClick={() => setMenuOpen(false)}
                >
                  <Icon name="slides" />
                  <span>{'班級簡報台'}</span>
                </Link>

                <div className="tv-menu-sep" role="separator" />

                {canControl ? (
                  isAdmin ? (
                    <div className="tv-menu-note">{'管理員已授權控制'}</div>
                  ) : (
                    <button
                      type="button"
                      role="menuitem"
                      className="tv-menu-item is-danger"
                      onClick={() => void handleLock()}
                    >
                      <Icon name="lock" />
                      <span>{'鎖定控制'}</span>
                    </button>
                  )
                ) : (
                  <button
                    type="button"
                    role="menuitem"
                    className="tv-menu-item"
                    onClick={() => {
                      setMenuOpen(false);
                      setUnlockError('');
                      setUnlockOpen(true);
                    }}
                  >
                    <Icon name="key" />
                    <span>{'解鎖控制…'}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      <div className={`tv-body${theater ? ' is-theater' : ''}`}>
        <section className="tv-hero-col" aria-label="主播放畫面">
          <div className="tv-video-area">
            <div className={`tv-video-frame${current ? '' : ' is-idle'}`}>
              {current ? (
                <div ref={stageElRef} className="tv-yt-mount" />
              ) : (
                <div className="tv-idle">
                  <div className="tv-idle-qr">
                    <QrCode value={requestUrl} label="掃碼前往 Morrow 點歌頁" />
                  </div>
                  <div className="tv-idle-copy">
                    <h2>{'掃一下，點首歌'}</h2>
                    <span className="tv-idle-url">{displayHostUrl}</span>
                    {qrCountdownText && <span className="tv-qr-timer">{qrCountdownText}</span>}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="tv-nowbar tv-glass">
            {current && current.votes > 0 && (
              <div className="tv-vote-strip" aria-hidden="true">
                <span style={{ width: `${votePct}%` }} />
              </div>
            )}
            <div className="tv-now-info">
              <p className="tv-now-title" title={current?.title ?? ''}>
                {current ? current.title : '目前沒有播放中的歌曲'}
              </p>
              <p className="tv-now-meta">
                {current ? metaParts.join(' · ') : '等同學點第一首'}
              </p>
            </div>

            <div className="tv-transport">
              {current && autoplayBlocked && !isPlaying && (
                <button
                  type="button"
                  className="tv-autoplay-btn"
                  onClick={togglePlayPause}
                >
                  <Icon name="play" />
                  <span>{'點一下開始播放'}</span>
                </button>
              )}

              {current && (
                <button
                  type="button"
                  className="tv-icon-ctrl"
                  onClick={togglePlayPause}
                  aria-label={isPlaying ? '暫停' : '播放'}
                  title={isPlaying ? '暫停（空白鍵）' : '播放（空白鍵）'}
                >
                  <Icon name={isPlaying ? 'pause' : 'play'} />
                </button>
              )}

              {canControl && current && (
                <button
                  type="button"
                  className="tv-icon-ctrl"
                  disabled={busy}
                  onClick={() => void handleSkip()}
                  aria-label="下一首"
                  title="下一首（N）"
                >
                  <Icon name="skip" />
                </button>
              )}

              <div className="tv-volume-group" title={canControl ? '音量（同步班級設定）' : '本機音量'}>
                <button
                  type="button"
                  className="tv-icon-ctrl is-ghost"
                  onClick={toggleMute}
                  aria-label={muted ? '取消靜音' : '靜音'}
                >
                  <Icon name={muted || localVolume === 0 ? 'volumeMute' : 'volume'} />
                </button>
                <input
                  type="range"
                  className="tv-volume-slider"
                  aria-label="播放音量"
                  min={0}
                  max={100}
                  value={muted ? 0 : localVolume}
                  onChange={(e) => handleVolumeChange(Number(e.target.value))}
                />
              </div>
            </div>
          </div>
        </section>

        {!theater && (
          <aside className="tv-rail tv-glass" aria-label="待播歌單">
            <header className="tv-rail-head">
              <h2 className="tv-rail-title">{'接下來播放'}</h2>
              <span className="tv-rail-count">{waiting.length}</span>
            </header>

            {waiting.length === 0 ? (
              <div className="tv-rail-empty">
                <p style={{ margin: 0 }}>{'目前沒有待播歌曲'}</p>
              </div>
            ) : (
              <div className="tv-rail-scroll">
                {waiting.map((item, idx) => (
                  <div key={item.id} className={`tv-track${idx === 0 ? ' is-next' : ''}`}>
                    <span className="tv-track-index">{idx + 1}</span>
                    <img
                      src={item.thumbnail}
                      alt=""
                      className="tv-track-thumb"
                      loading="lazy"
                      decoding="async"
                    />
                    <div className="tv-track-meta">
                      <p className="tv-track-title">{item.title}</p>
                      <p className="tv-track-sub">
                        {idx === 0 ? `下一首 · ${item.requesterName || '同學'}` : item.requesterName || '同學'}
                      </p>
                    </div>
                    {canControl && (
                      <div className="tv-track-actions">
                        <button
                          type="button"
                          className="tv-mini-btn"
                          disabled={busy}
                          onClick={() => void handleJump(item.id)}
                          aria-label={`插播 ${item.title}`}
                        >
                          <Icon name="play" />
                        </button>
                        <button
                          type="button"
                          className="tv-mini-btn"
                          disabled={busy || idx === 0}
                          onClick={() => void handleMove(idx, -1)}
                          aria-label="上移"
                        >
                          <Icon name="chevronUp" />
                        </button>
                        <button
                          type="button"
                          className="tv-mini-btn"
                          disabled={busy || idx === waiting.length - 1}
                          onClick={() => void handleMove(idx, 1)}
                          aria-label="下移"
                        >
                          <Icon name="chevronDown" />
                        </button>
                        <button
                          type="button"
                          className="tv-mini-btn is-danger"
                          disabled={busy}
                          onClick={() => void handleDelete(item.id)}
                          aria-label="移除"
                        >
                          <Icon name="close" />
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {current && (
              <footer className="tv-rail-foot tv-rail-qr-foot">
                <div className="tv-rail-qr-box">
                  <QrCode value={requestUrl} size={128} label="掃碼點歌" />
                </div>
                <div className="tv-rail-qr-copy">
                  <span className="tv-rail-qr-title">{'掃碼免登入點歌'}</span>
                  {qrCountdownText && (
                    <span className="tv-qr-timer">{qrCountdownText}</span>
                  )}
                  <code>{displayHostUrl}</code>
                </div>
              </footer>
            )}
          </aside>
        )}
      </div>

      {notice && (
        <div className="tv-toast" role="status" aria-live="polite">
          {notice}
        </div>
      )}

      {unlockOpen && (
        <Sheet title="解鎖播放控制" onClose={() => setUnlockOpen(false)}>
          <p className="sheet-sub">
            {'輸入管理員產生的 6 碼講台限時金鑰（與簡報講台共用）。'}
          </p>
          <form className="admin-form" onSubmit={handleUnlock}>
            <label className="field">
              <span className="field-label">{'限時金鑰'}</span>
              <input
                type="text"
                className="input desk-code-input"
                value={passkey}
                onChange={(e) => setPasskey(e.target.value.toUpperCase())}
                placeholder="K7M-9P2"
                maxLength={16}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                autoFocus
              />
            </label>
            {unlockError && <InlineError message={unlockError} />}
            <div className="button-row">
              <button type="button" className="button" onClick={() => setUnlockOpen(false)}>
                {'取消'}
              </button>
              <button type="submit" className="button primary" disabled={unlocking || !passkey.trim()}>
                {unlocking ? '驗證中…' : '解鎖'}
              </button>
            </div>
          </form>
        </Sheet>
      )}
    </main>
  );
}
