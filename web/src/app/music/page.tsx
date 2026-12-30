'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Note, useConfirm } from '../../components/Confirm';
import { InlineError } from '../../components/Controls';
import { Group } from '../../components/Group';
import { Icon } from '../../components/Icon';
import { MoThinking } from '../../components/MoThinking';
import { Scene } from '../../components/Scene';
import { Sheet } from '../../components/Sheet';
import { BlankKey, BlankSay, ListSkeleton, useLikelySignedIn, useRowMemory } from '../../components/Skeleton';
import { api, ApiError } from '../../lib/api';
import { publicConfig } from '../../lib/auth';
import { useApp } from '../../lib/store';
import { loadTurnstileSdk, turnstileSdkFailureMessage } from '../../lib/turnstile';
import type {
  MusicHistoryItem,
  MusicQueueItem,
  MusicRecommendation,
  MusicRecommendPreset,
  MusicSearchResult,
  MusicSettings,
  MusicSongLeader,
  MusicUserLeader,
} from '../../../../shared/contracts';

type Tab = 'queue' | 'history' | 'leaderboard';

const REC_PRESETS: ReadonlyArray<{ id: MusicRecommendPreset; label: string }> = [
  { id: 'similar', label: '跟剛才同風格' },
  { id: 'discover', label: '換點不一樣的' },
  { id: 'energetic', label: '下課提神' },
  { id: 'chill', label: '放鬆抒情' },
  { id: 'mandopop', label: '華語熱門' },
  { id: 'jpop_kpop', label: '日韓動漫' },
  { id: 'western', label: '歐美流行' },
];
const REC_COUNTS = [3, 5, 8] as const;
const REC_THINKING_STEPS = [
  '正在分析你的條件與班級最近播過的歌…',
  '正在從曲庫與 YouTube 挑選適合的歌曲…',
  '正在確認可播放的影片與縮圖…',
  '快好了，正在整理推薦清單…',
] as const;

function formatDurationSec(sec?: number): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return '';
  const total = Math.round(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

const PENDING_MUSIC_KEY = 'morrow_pending_music';
const QR_TOKEN_KEY = 'morrow_music_qr_key';
const QR_NICK_KEY = 'morrow_music_nickname';
const LEGACY_CLIENT_KEY = 'morrow_music_client_id';
const GUEST_BADGE_KEY = 'morrow_music_guest_badge';
const GUEST_BADGE_MARGIN_MS = 30_000;

interface GuestBadge {
  guestId: string;
  guestToken: string;
  expiresAt: number;
}

function isUsableGuestBadge(badge: Partial<GuestBadge> | null | undefined): badge is GuestBadge {
  return Boolean(
    badge &&
      typeof badge.guestId === 'string' &&
      badge.guestId.startsWith('qr:') &&
      typeof badge.guestToken === 'string' &&
      badge.guestToken &&
      typeof badge.expiresAt === 'number' &&
      badge.expiresAt > Date.now() + GUEST_BADGE_MARGIN_MS
  );
}

function readStoredGuestBadge(): GuestBadge | null {
  try {
    const raw = localStorage.getItem(GUEST_BADGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GuestBadge> | null;
    return isUsableGuestBadge(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeStoredGuestBadge(badge: GuestBadge | null): void {
  try {
    if (badge) localStorage.setItem(GUEST_BADGE_KEY, JSON.stringify(badge));
    else localStorage.removeItem(GUEST_BADGE_KEY);
  } catch {
    // Storage can be disabled in restricted WebViews; in-memory state still works.
  }
}

function extractYouTubeUrlId(input: string): string | null {
  const s = input.trim();
  if (!s) return null;
  if (!/(?:youtu\.be|youtube\.com)/i.test(s)) return null;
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
  const [historyError, setHistoryError] = useState('');
  const [leaders, setLeaders] = useState<{ users: MusicUserLeader[]; songs: MusicSongLeader[] } | null>(null);
  const [leadersError, setLeadersError] = useState('');
  const [busyId, setBusyId] = useState<number | string | null>(null);
  const [qrToken, setQrToken] = useState('');
  const [guestId, setGuestId] = useState('');
  const [guestToken, setGuestToken] = useState('');
  const [nickname, setNickname] = useState('');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const noteTimerRef = useRef<number | null>(null);
  const showNote = useCallback((text: string, ok = true) => {
    setNote({ ok, text });
    if (noteTimerRef.current !== null) window.clearTimeout(noteTimerRef.current);
    noteTimerRef.current = window.setTimeout(() => setNote(null), 4200);
  }, []);

  const qrTokenRef = useRef('');
  const guestTokenRef = useRef('');
  useEffect(() => {
    qrTokenRef.current = qrToken;
  }, [qrToken]);
  useEffect(() => {
    guestTokenRef.current = guestToken;
  }, [guestToken]);

  const buildMusicHeaders = useCallback((): Record<string, string> => {
    const h: Record<string, string> = {};
    if (qrTokenRef.current) h['X-Music-Qr-Token'] = qrTokenRef.current;
    if (guestTokenRef.current) h['X-Music-Guest-Token'] = guestTokenRef.current;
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

  const applyGuestBadge = useCallback((badge: GuestBadge | null) => {
    guestTokenRef.current = badge?.guestToken ?? '';
    setGuestId(badge?.guestId ?? '');
    setGuestToken(badge?.guestToken ?? '');
    writeStoredGuestBadge(badge);
  }, []);

  const mintGuestBadge = useCallback(
    async (qr: string, announceSuccess = false): Promise<GuestBadge | null> => {
      const clean = qr.trim();
      if (!clean) return null;
      try {
        const res = await api<{ success: true; data: GuestBadge }>('/api/music/guest', {
          method: 'POST',
          auth: false,
          headers: { 'X-Music-Qr-Token': clean },
        });
        if (!isUsableGuestBadge(res.data)) return null;
        applyGuestBadge(res.data);
        if (announceSuccess) {
          showNote('掃到了，可以點歌了。', true);
        }
        return res.data;
      } catch (err) {
        if (err instanceof ApiError && err.code === 'QR_TOKEN_REQUIRED_OR_EXPIRED') {
          clearExpiredQr();
          applyGuestBadge(null);
          showNote('QR Code 已過期，請重新掃描大螢幕上的最新 QR Code。', false);
        } else {
          showNote(
            err instanceof ApiError && err.message
              ? err.message
              : '無法取得訪客身分，請重新整理頁面再試。',
            false
          );
        }
        return null;
      }
    },
    [applyGuestBadge, clearExpiredQr, showNote]
  );

  // Capture ?k=<rotating-token> from a scanned classroom QR code and make sure this
  // browser holds a server-issued guest badge (reused while still valid).
  useEffect(() => {
    try {
      localStorage.removeItem(LEGACY_CLIENT_KEY);
      const savedNick = localStorage.getItem(QR_NICK_KEY);
      if (savedNick) setNickname(savedNick);
    } catch {
      // ignore
    }
    const storedBadge = readStoredGuestBadge();
    applyGuestBadge(storedBadge);

    const params = new URLSearchParams(window.location.search);
    const k = params.get('k')?.trim() ?? '';
    let activeQr = '';
    const freshlyScanned = Boolean(k);
    if (k) {
      activeQr = k;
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
    } else {
      try {
        const stored = sessionStorage.getItem(QR_TOKEN_KEY);
        if (stored) {
          activeQr = stored.trim();
          setQrToken(stored);
          qrTokenRef.current = stored;
        }
      } catch {
        // ignore
      }
    }
    if (activeQr && (freshlyScanned || !storedBadge)) {
      void mintGuestBadge(activeQr, freshlyScanned);
    }
  }, [applyGuestBadge, mintGuestBadge]);

  const queueRef = useRef<MusicQueueItem[]>(queue);
  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  const versionRef = useRef(0);
  const pollTimerRef = useRef<number | null>(null);
  const loadedOnceRef = useRef(false);
  const stateInFlightRef = useRef(false);
  const pendingForceRef = useRef(false);

  const fetchState = useCallback(async (force = false): Promise<MusicQueueItem[] | null> => {
    if (stateInFlightRef.current) {
      if (force) pendingForceRef.current = true;
      return null;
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
        queueRef.current = res.data.queue;
        setQueue(res.data.queue);
        return res.data.queue;
      }
      return queueRef.current;
    } catch (err) {
      // Surface initial load failures clearly instead of pretending the queue is empty.
      if (!loadedOnceRef.current) {
        setLoadError(err instanceof ApiError ? err.message : '讀不到歌單，請再試一次。');
      }
      return null;
    } finally {
      stateInFlightRef.current = false;
      setLoading(false);
      if (pendingForceRef.current) {
        pendingForceRef.current = false;
        void fetchState(true);
      }
    }
  }, [buildMusicHeaders]);

  // The state API decides which requester IDs to show from the viewer's identity, so
  // refetch the full queue whenever that identity changes (login, badge mint or clear).
  const viewerKey = app.user?.userId ?? guestId;
  const lastViewerKeyRef = useRef(viewerKey);
  useEffect(() => {
    if (lastViewerKeyRef.current === viewerKey) return;
    lastViewerKeyRef.current = viewerKey;
    versionRef.current = 0;
    void fetchState(true);
  }, [viewerKey, fetchState]);

  const loadHistory = useCallback(async () => {
    setHistoryError('');
    try {
      const res = await api<{ success: true; data: MusicHistoryItem[] }>('/api/music/history', {
        auth: false,
      });
      setHistory(res.data);
    } catch (err) {
      setHistoryError(err instanceof ApiError ? err.message : '讀不到播放紀錄，請再試一次。');
    }
  }, []);

  const loadLeaders = useCallback(async () => {
    setLeadersError('');
    try {
      const res = await api<{
        success: true;
        data: { users: MusicUserLeader[]; songs: MusicSongLeader[] };
      }>('/api/music/leaderboards', { auth: false });
      setLeaders(res.data);
    } catch (err) {
      setLeadersError(err instanceof ApiError ? err.message : '讀不到排行榜，請再試一次。');
    }
  }, []);

  // When the server rejects a stale/unknown guest badge, drop it and try once more with
  // the QR token still in hand (a fresh badge is minted only if that QR is still valid).
  const refreshGuestBadge = useCallback(async (): Promise<boolean> => {
    applyGuestBadge(null);
    const qr = qrTokenRef.current.trim();
    if (!qr) {
      showNote('訪客身分已失效，請重新掃描大螢幕上的 QR Code。', false);
      return false;
    }
    return Boolean(await mintGuestBadge(qr));
  }, [applyGuestBadge, mintGuestBadge, showNote]);

  const withGuestRetry = useCallback(
    async <T,>(run: () => Promise<T>): Promise<T> => {
      try {
        return await run();
      } catch (err) {
        if (err instanceof ApiError && err.code === 'GUEST_TOKEN_REQUIRED' && !app.user) {
          if (await refreshGuestBadge()) {
            return await run();
          }
        }
        throw err;
      }
    },
    [app.user, refreshGuestBadge]
  );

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

  // Refresh history & leaderboards on tab visit, queue version changes, and periodically while visible (F51).
  useEffect(() => {
    if (tab !== 'history' && tab !== 'leaderboard') return;
    const refresh = () => {
      if (tab === 'history') void loadHistory();
      else void loadLeaders();
    };
    refresh();
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') refresh();
    }, 30_000);
    const onOnline = () => refresh();
    window.addEventListener('online', onOnline);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('online', onOnline);
    };
  }, [tab, settings.version, loadHistory, loadLeaders]);

  const parsedVideoId = useMemo(() => extractYouTubeUrlId(query), [query]);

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
      if (!app.user && !qrTokenRef.current && !guestTokenRef.current) {
        showNote('先掃大螢幕上的 QR Code，或用 LINE 登入。', false);
        return;
      }
      setSubmitting(true);
      try {
        const res = await withGuestRetry(() =>
          api<{ success: true; data?: MusicQueueItem }>('/api/music/request', {
            method: 'POST',
            auth: false,
            headers: buildMusicHeaders(),
            body: {
              url: urlOrId.trim(),
              requesterName: !app.user && nickname.trim() ? nickname.trim() : undefined,
            },
          })
        );
        setQuery('');
        setSearchResults(null);
        const beforeLen = queueRef.current.length;
        const latestQueue = await fetchState(true);
        const addedId = res.data?.id;
        const idx =
          addedId !== undefined && latestQueue
            ? latestQueue.findIndex((item) => item.id === addedId)
            : -1;
        const ahead = idx >= 0 ? idx : beforeLen;
        showNote(
          ahead === 0
            ? '排進去了，馬上就會播放'
            : `排進去了，前面還有 ${ahead} 首（約 ${ahead * 4} 分鐘後）`,
          true
        );
      } catch (err) {
        if (err instanceof ApiError && err.code === 'QR_TOKEN_REQUIRED_OR_EXPIRED') {
          clearExpiredQr();
          applyGuestBadge(null);
        }
        showNote(err instanceof ApiError ? err.message : '點歌失敗，請稍後再試', false);
      } finally {
        setSubmitting(false);
      }
    },
    [app.user, applyGuestBadge, buildMusicHeaders, clearExpiredQr, fetchState, nickname, showNote, withGuestRetry]
  );

  const handleFormSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const val = query.trim();
    if (!val) return;
    if (extractYouTubeUrlId(val)) {
      await submitSong(val);
      return;
    }
    if (!app.user && !qrTokenRef.current && !guestTokenRef.current) {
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
        // Search rejects the request only when both the QR token and guest badge are stale.
        clearExpiredQr();
        applyGuestBadge(null);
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
      await withGuestRetry(() =>
        api(`/api/music/queue/${item.id}`, {
          method: 'DELETE',
          auth: false,
          headers: buildMusicHeaders(),
        })
      );
      showNote('收回來了', true);
      await fetchState(true);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'QR_TOKEN_REQUIRED_OR_EXPIRED') {
        clearExpiredQr();
        applyGuestBadge(null);
      }
      showNote(err instanceof ApiError ? err.message : '撤回失敗', false);
    } finally {
      setBusyId(null);
    }
  };

  const handleVoteSkip = async () => {
    if (!app.user && !qrTokenRef.current && !guestTokenRef.current) {
      showNote('先掃大螢幕上的 QR Code，或用 LINE 登入。', false);
      return;
    }
    setBusyId('vote');
    try {
      const res = await withGuestRetry(() =>
        api<{ success: true; message: string }>('/api/music/vote-skip', {
          method: 'POST',
          auth: false,
          headers: buildMusicHeaders(),
        })
      );
      showNote(res.message, true);
      await fetchState(true);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'QR_TOKEN_REQUIRED_OR_EXPIRED') {
        clearExpiredQr();
        applyGuestBadge(null);
      }
      showNote(err instanceof ApiError ? err.message : '投票失敗', false);
    } finally {
      setBusyId(null);
    }
  };

  const [recOpen, setRecOpen] = useState(false);
  const [recPreset, setRecPreset] = useState<MusicRecommendPreset | null>('similar');
  const [recPrompt, setRecPrompt] = useState('');
  const [recCount, setRecCount] = useState<(typeof REC_COUNTS)[number]>(5);
  const [recLoading, setRecLoading] = useState(false);
  const [recError, setRecError] = useState('');
  const [recResults, setRecResults] = useState<MusicRecommendation[] | null>(null);
  const [recSelected, setRecSelected] = useState<Set<string>>(() => new Set());
  const [recSubmitting, setRecSubmitting] = useState(false);
  const recSeenTitlesRef = useRef<string[]>([]);
  const [recSiteKey, setRecSiteKey] = useState('');
  const [recConfigStatus, setRecConfigStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [recConfigError, setRecConfigError] = useState('');
  const [recConfigAttempt, setRecConfigAttempt] = useState(0);
  const [recWidgetStatus, setRecWidgetStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [recWidgetError, setRecWidgetError] = useState('');
  const [recWidgetAttempt, setRecWidgetAttempt] = useState(0);
  const [recToken, setRecToken] = useState('');
  const recWidgetRef = useRef<HTMLDivElement>(null);
  const recWidgetIdRef = useRef<string | null>(null);
  const recResetPendingRef = useRef(false);

  useEffect(() => {
    if (!recOpen) return;
    if (recConfigStatus === 'ready' && recConfigAttempt === 0) return;
    let cancelled = false;
    setRecConfigStatus('loading');
    setRecConfigError('');
    void publicConfig()
      .then((config) => {
        if (cancelled) return;
        setRecSiteKey(config.turnstileSiteKey.trim());
        setRecConfigStatus('ready');
      })
      .catch(() => {
        if (cancelled) return;
        setRecConfigStatus('error');
        setRecConfigError('人機驗證設定載入失敗，請再試一次。');
      });
    return () => {
      cancelled = true;
    };
  }, [recOpen, recConfigAttempt]);

  useEffect(() => {
    if (!recOpen || !recSiteKey) return;
    const container = recWidgetRef.current;
    if (!container) return;
    let cancelled = false;
    let renderFailed = false;
    setRecWidgetStatus('loading');
    setRecWidgetError('');

    void (async () => {
      try {
        const sdk = await loadTurnstileSdk();
        if (cancelled || !recWidgetRef.current) return;
        const id = sdk.render(recWidgetRef.current, {
          sitekey: recSiteKey,
          language: 'zh-tw',
          size: 'flexible',
          callback: (t) => {
            if (cancelled) return;
            setRecToken(t);
            setRecWidgetStatus('ready');
            setRecWidgetError('');
          },
          'expired-callback': () => {
            if (cancelled) return;
            setRecToken('');
            setRecWidgetStatus('ready');
          },
          'error-callback': (code) => {
            if (cancelled) return;
            renderFailed = true;
            setRecToken('');
            setRecWidgetStatus('error');
            const suffix = code ? `（代碼 ${String(code).slice(0, 32)}）` : '';
            setRecWidgetError(`人機驗證發生錯誤${suffix}，請重新驗證。`);
          },
          'timeout-callback': () => {
            if (cancelled) return;
            renderFailed = true;
            setRecToken('');
            setRecWidgetStatus('error');
            setRecWidgetError('人機驗證逾時，請重新驗證。');
          },
          'unsupported-callback': () => {
            if (cancelled) return;
            renderFailed = true;
            setRecToken('');
            setRecWidgetStatus('error');
            setRecWidgetError('此瀏覽器不支援人機驗證，請更換瀏覽器後重試。');
          },
        });
        if (cancelled) {
          try {
            sdk.remove(id);
          } catch {
            // ignore
          }
          return;
        }
        recWidgetIdRef.current = id;
        if (!renderFailed) setRecWidgetStatus('ready');
      } catch (err) {
        if (cancelled) return;
        setRecWidgetStatus('error');
        setRecWidgetError(turnstileSdkFailureMessage(err));
      }
    })();

    return () => {
      cancelled = true;
      recResetPendingRef.current = false;
      const id = recWidgetIdRef.current;
      recWidgetIdRef.current = null;
      setRecToken('');
      setRecWidgetStatus('idle');
      setRecWidgetError('');
      if (id && window.turnstile) {
        try {
          window.turnstile.remove(id);
        } catch {
          // ignore
        }
      }
      container.textContent = '';
    };
  }, [recOpen, recSiteKey, recWidgetAttempt]);

  // P07: Defer Turnstile reset until the container is visible again (display !== none),
  // avoiding stalled challenges on Safari / LINE in-app WebViews.
  useEffect(() => {
    if (!recOpen || recLoading || !recResetPendingRef.current) return;
    recResetPendingRef.current = false;
    const id = recWidgetIdRef.current;
    if (!id || !window.turnstile) return;
    const raf = window.requestAnimationFrame(() => {
      if (recWidgetIdRef.current !== id || !window.turnstile) return;
      try {
        window.turnstile.reset(id);
      } catch {
        // ignore
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [recOpen, recLoading]);

  const recConfigPending = recOpen && recConfigStatus !== 'ready';
  const recConfigFailed = recOpen && recConfigStatus === 'error';
  const recWidgetFailed = Boolean(recOpen && recSiteKey && recWidgetStatus === 'error');
  const recTurnstileLoading = Boolean(
    recOpen && (recConfigStatus === 'loading' || (recSiteKey && (recWidgetStatus === 'idle' || recWidgetStatus === 'loading')))
  );
  const needRecTurnstile = Boolean(recSiteKey && !recToken);
  const recVerificationBlocked = recConfigPending || recWidgetFailed || needRecTurnstile;

  const current = queue[0] ?? null;
  const waiting = queue.slice(1);
  useRowMemory('queue', loading || loadError ? null : waiting.length);
  const canAsk = Boolean(app.user || qrToken || guestToken);
  const myId = app.user?.userId ?? guestId;

  const openRecommendSheet = () => {
    if (!canAsk) {
      showNote('請先登入或掃描大螢幕上的 QR Code', false);
      return;
    }
    setRecError('');
    setRecOpen(true);
  };

  const closeRecommendSheet = () => {
    if (recSubmitting) return;
    setRecOpen(false);
  };

  const runRecommend = async (refresh: boolean) => {
    if (recLoading) return;
    if (recConfigPending) {
      setRecError('人機驗證還在載入，請稍等一下再試。');
      return;
    }
    if (recSiteKey && !recToken) {
      setRecError('請先完成下方的人機驗證。');
      return;
    }
    setRecLoading(true);
    setRecError('');
    try {
      const payload: {
        preset?: MusicRecommendPreset;
        prompt?: string;
        count: number;
        refresh?: boolean;
        excludeTitles?: string[];
        turnstileToken?: string;
      } = { count: recCount };
      if (recPreset) payload.preset = recPreset;
      if (recPrompt.trim()) payload.prompt = recPrompt.trim();
      if (refresh) payload.refresh = true;
      if (recSeenTitlesRef.current.length > 0) {
        payload.excludeTitles = recSeenTitlesRef.current.slice(-30);
      }
      if (recToken) payload.turnstileToken = recToken;
      const res = await withGuestRetry(() =>
        api<{ success: true; data: MusicRecommendation[] }>('/api/music/recommend', {
          method: 'POST',
          auth: false,
          headers: buildMusicHeaders(),
          body: payload,
        })
      );
      const list = res.data ?? [];
      if (list.length > 0) {
        const seen = new Set(recSeenTitlesRef.current);
        for (const item of list) seen.add(item.title.slice(0, 80));
        recSeenTitlesRef.current = Array.from(seen).slice(-40);
      }
      setRecResults(list);
      setRecSelected(new Set());
    } catch (err) {
      if (err instanceof ApiError && err.code === 'QR_TOKEN_REQUIRED_OR_EXPIRED') {
        clearExpiredQr();
        applyGuestBadge(null);
        setRecOpen(false);
        showNote(err.message, false);
        return;
      }
      setRecError(err instanceof ApiError ? err.message : '無法取得推薦歌曲，請稍後再試');
    } finally {
      setRecToken('');
      if (recWidgetIdRef.current) {
        recResetPendingRef.current = true;
      }
      setRecLoading(false);
    }
  };

  const toggleRecPick = (videoId: string) => {
    setRecSelected((prev) => {
      const next = new Set(prev);
      if (next.has(videoId)) next.delete(videoId);
      else next.add(videoId);
      return next;
    });
  };

  const submitRecommendedSongs = async () => {
    if (recSubmitting || !recResults || recSelected.size === 0) return;
    const picked = recResults.filter((song) => recSelected.has(song.videoId));
    if (picked.length === 0) return;
    setRecSubmitting(true);
    setRecError('');
    let okCount = 0;
    let lastError = '';
    const trimmedName = !app.user ? nickname.trim() : '';
    try {
      for (const song of picked) {
        try {
          await withGuestRetry(() =>
            api<{ success: true; message: string }>('/api/music/request', {
              method: 'POST',
              auth: false,
              headers: buildMusicHeaders(),
              body: trimmedName ? { url: song.videoId, requesterName: trimmedName } : { url: song.videoId },
            })
          );
          okCount += 1;
        } catch (err) {
          if (err instanceof ApiError && err.code === 'QR_TOKEN_REQUIRED_OR_EXPIRED') {
            clearExpiredQr();
            applyGuestBadge(null);
            setRecOpen(false);
            showNote(err.message, false);
            return;
          }
          lastError = err instanceof ApiError ? err.message : '點歌失敗';
          // F51: Stop batch submission immediately when banned or rate-limited.
          if (
            err instanceof ApiError &&
            (err.code === 'USER_BANNED' ||
              err.code === 'RATE_LIMITED' ||
              err.status === 403 ||
              err.status === 429)
          ) {
            break;
          }
        }
      }
      if (okCount > 0) {
        await fetchState(true);
        setRecOpen(false);
        setRecResults(null);
        setRecSelected(new Set());
        showNote(
          lastError ? `已點 ${okCount} 首（部分失敗：${lastError}）` : `已點 ${okCount} 首推薦歌曲`,
          true
        );
      } else {
        setRecError(lastError || '點歌失敗，請稍後再試');
      }
    } finally {
      setRecSubmitting(false);
    }
  };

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

  const skySay = !app.online ? (
    '沒有網路'
  ) : loading ? (
    <BlankSay />
  ) : loadError ? (
    '讀不到歌單'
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
          !app.online || loadError ? (
            <button type="button" className="key is-small is-sky" onClick={retryLoad}>
              <Icon name="refresh" />
              {'再試一次'}
            </button>
          ) : (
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
          )
        }
      />
      <div className={`ground is-narrow is-stack${!app.online ? ' is-stale' : ''}`}>
        {loadError && <InlineError message={loadError} onRetry={retryLoad} />}

        <div className="song-ask">
          <form className="add-line is-three" onSubmit={handleFormSubmit}>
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
              type="button"
              className="key add-key song-ai-key"
              aria-label="Gemini 推薦歌曲"
              title="Gemini 推薦歌曲"
              onClick={openRecommendSheet}
            >
              <Icon name="glow" />
            </button>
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
          {app.sessionReady && !app.user && (qrToken || guestToken) && (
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
              {searchResults.map((song) => {
                const dur = formatDurationSec(song.durationSec);
                return (
                  <li key={song.videoId}>
                    <span className="song-thumb-wrap">
                      <img src={song.thumbnail} alt="" className="song-picture" loading="lazy" decoding="async" />
                      {dur && (
                        <span className={`song-dur${(song.durationSec ?? 0) >= 600 ? ' is-long' : ''}`}>
                          {dur}
                        </span>
                      )}
                    </span>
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
                );
              })}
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
              ) : loadError ? null : (
                <ol className="list">
                  {waiting.length === 0 && <li className="board-empty">{'沒有人在排隊'}</li>}
                  {waiting.map((item, i) => {
                    const isMine = item.isMine || Boolean(myId && item.requesterId === myId);
                    return (
                      <li key={item.id} className={isMine ? 'is-me' : undefined}>
                        <span className="board-rank">{i + 1}</span>
                        <span className="song-name">{item.title}</span>
                        {isMine && <span className="tag">{`我點的 · 約 ${(i + 1) * 4} 分`}</span>}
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
              (historyError ? (
                <InlineError message={historyError} onRetry={() => void loadHistory()} />
              ) : history === null ? (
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
              (leadersError ? (
                <InlineError message={leadersError} onRetry={() => void loadLeaders()} />
              ) : leaders === null ? (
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
      {recOpen && (
        <Sheet
          title="Gemini 推薦歌曲"
          onClose={closeRecommendSheet}
          actions={
            recLoading ? undefined : (
              <div className="button-row" style={{ width: '100%' }}>
                {recResults === null ? (
                  <button
                    type="button"
                    className="key is-main"
                    disabled={recVerificationBlocked}
                    onClick={() => void runRecommend(false)}
                  >
                    {recConfigFailed
                      ? '驗證載入失敗'
                      : recWidgetFailed
                        ? '驗證沒過'
                        : recTurnstileLoading || recConfigPending
                          ? '載入驗證…'
                          : needRecTurnstile
                            ? '先完成驗證'
                            : '開始推薦'}
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="key"
                      disabled={recSubmitting || recVerificationBlocked}
                      onClick={() => void runRecommend(true)}
                    >
                      {recVerificationBlocked ? '先完成驗證' : '換一批'}
                    </button>
                    <button
                      type="button"
                      className="key is-main"
                      disabled={recSubmitting || recSelected.size === 0}
                      onClick={() => void submitRecommendedSongs()}
                    >
                      {recSubmitting ? '送出中…' : `送出 ${recSelected.size} 首`}
                    </button>
                  </>
                )}
              </div>
            )
          }
        >
          <div className="rec-body">
            {recError && <Note note={{ ok: false, text: recError }} />}

            {recLoading ? (
              <MoThinking title="Gemini 正在挑歌" steps={REC_THINKING_STEPS} />
            ) : recResults === null ? (
              <>
                <div className="rec-field">
                  <span className="rec-label">{'想推薦什麼（可不選）'}</span>
                  <div className="rec-chips" role="group" aria-label="推薦方向">
                    {REC_PRESETS.map((item) => {
                      const active = recPreset === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          className={`rec-chip${active ? ' is-on' : ''}`}
                          aria-pressed={active}
                          disabled={recLoading}
                          onClick={() => setRecPreset(active ? null : item.id)}
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="rec-field">
                  <label className="rec-label" htmlFor="music-rec-prompt">
                    {'想聽什麼感覺（可不填）'}
                  </label>
                  <input
                    id="music-rec-prompt"
                    type="text"
                    className="input"
                    value={recPrompt}
                    maxLength={120}
                    disabled={recLoading}
                    placeholder="例：周杰倫、下雨天、輕快吉他"
                    onChange={(e) => setRecPrompt(e.target.value)}
                  />
                </div>

                <div className="rec-field">
                  <span className="rec-label">{'推薦幾首'}</span>
                  <div className="segmented" role="radiogroup" aria-label="推薦首數">
                    {REC_COUNTS.map((n) => (
                      <button
                        key={n}
                        type="button"
                        role="radio"
                        aria-checked={recCount === n}
                        aria-selected={recCount === n}
                        disabled={recLoading}
                        onClick={() => setRecCount(n)}
                      >
                        {`${n} 首`}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="rec-bar">
                  <span>{recResults.length > 0 ? `已選 ${recSelected.size} / ${recResults.length} 首` : '沒有找到可播放的歌曲'}</span>
                  <button
                    type="button"
                    className="rec-link"
                    disabled={recLoading || recSubmitting}
                    onClick={() => {
                      setRecResults(null);
                      setRecSelected(new Set());
                      setRecError('');
                    }}
                  >
                    {'調整條件'}
                  </button>
                </div>

                {recResults.length > 0 && (
                  <ul className="list rec-list">
                    {recResults.map((song) => {
                      const checked = recSelected.has(song.videoId);
                      const dur = formatDurationSec(song.durationSec);
                      return (
                        <li key={song.videoId}>
                          <label className="rec-row">
                            <span className="check">
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={recSubmitting}
                                onChange={() => toggleRecPick(song.videoId)}
                              />
                            </span>
                            <span className="song-thumb-wrap">
                              <img
                                src={song.thumbnail}
                                alt=""
                                className="song-picture"
                                loading="lazy"
                                decoding="async"
                              />
                              {dur && (
                                <span className={`song-dur${(song.durationSec ?? 0) >= 600 ? ' is-long' : ''}`}>
                                  {dur}
                                </span>
                              )}
                            </span>
                            <span className="rec-info">
                              <span className="song-name">{song.title}</span>
                              {song.reason && <span className="rec-reason">{song.reason}</span>}
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </>
            )}

            {recSiteKey && (
              <div
                ref={recWidgetRef}
                className="turnstile"
                style={recLoading ? { display: 'none' } : undefined}
              />
            )}
            {recConfigFailed && (
              <div className="inline-error" role="alert">
                <Icon name="warning" />
                <span>{recConfigError || '人機驗證設定載入失敗，請再試一次。'}</span>
                <button type="button" className="link-button" onClick={() => setRecConfigAttempt((n) => n + 1)}>
                  {'重新載入'}
                </button>
              </div>
            )}
            {recWidgetFailed && (
              <div className="inline-error" role="alert">
                <Icon name="warning" />
                <span>{recWidgetError || '人機驗證暫時無法使用，請重試。'}</span>
                <button type="button" className="link-button" onClick={() => setRecWidgetAttempt((n) => n + 1)}>
                  {'重新驗證'}
                </button>
              </div>
            )}
          </div>
        </Sheet>
      )}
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
          <li key={`${row.id || 'row'}-${i}`}>
            <span className="board-rank">{i + 1}</span>
            <span className="song-name">{row.name}</span>
            <strong>{row.count}</strong>
          </li>
        ))}
      </ol>
    </Group>
  );
}
