'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { InlineError } from '../../components/Controls';
import { Icon } from '../../components/Icon';
import { Scene } from '../../components/Scene';
import { BlankSay, ListSkeleton } from '../../components/Skeleton';
import { api } from '../../lib/api';
import { useApp } from '../../lib/store';

type GrantMode = 'admin' | 'desk';
type ChallengeStatus = 'pending' | 'approved' | 'rejected' | 'consumed' | 'expired';

interface ChallengeInfo {
  id: string;
  target: GrantMode;
  status: ChallengeStatus;
  expiresAt: number;
}

const TOKEN_RE = /^[a-f0-9]{32}$/;

function extractChallengeId(raw: string): string | null {
  const trimmed = raw.trim();
  if (TOKEN_RE.test(trimmed)) return trimmed;
  try {
    const u = new URL(trimmed);
    const t = u.searchParams.get('t')?.trim() ?? '';
    if (TOKEN_RE.test(t)) return t;
  } catch {
    // ignore
  }
  return null;
}

function readTokenFromLocation(): string | null {
  try {
    const t = new URLSearchParams(window.location.search).get('t')?.trim() ?? '';
    return TOKEN_RE.test(t) ? t : null;
  } catch {
    return null;
  }
}

export default function QrLoginApprovePage() {
  const app = useApp();
  const [token, setToken] = useState<string | null>(null);
  const [tokenReady, setTokenReady] = useState(false);
  const [info, setInfo] = useState<ChallengeInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [grantMode, setGrantMode] = useState<GrantMode>('admin');
  const [ttlMinutes, setTtlMinutes] = useState(120);
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [result, setResult] = useState<'approved' | 'rejected' | null>(null);

  useEffect(() => {
    setToken(readTokenFromLocation());
    setTokenReady(true);
  }, []);

  const selectToken = useCallback((id: string) => {
    setToken(id);
    setResult(null);
    setError('');
    try {
      const u = new URL(window.location.href);
      u.searchParams.set('t', id);
      window.history.replaceState(null, '', `${u.pathname}${u.search}`);
    } catch {
      // ignore
    }
  }, []);

  const resetToScanner = useCallback(() => {
    setToken(null);
    setInfo(null);
    setResult(null);
    setError('');
    try {
      window.history.replaceState(null, '', window.location.pathname);
    } catch {
      // ignore
    }
  }, []);

  const loadInfo = useCallback(async (id: string) => {
    setLoading(true);
    setError('');
    try {
      const res = await api<{ success: true; data: ChallengeInfo }>(`/api/auth/qr-login/${id}`);
      setInfo(res.data);
      setGrantMode(res.data.target);
    } catch (e) {
      setInfo(null);
      setError((e as Error).message || '讀取登入請求失敗。');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!app.sessionReady || !app.isAdmin || !token) return;
    void loadInfo(token);
  }, [app.sessionReady, app.isAdmin, token, loadInfo]);

  const handleApprove = async () => {
    if (!token || busy) return;
    setBusy('approve');
    setError('');
    try {
      await api(`/api/auth/qr-login/${token}/approve`, {
        method: 'POST',
        body: { grantMode, ttlMinutes },
      });
      setResult('approved');
    } catch (e) {
      setError((e as Error).message || '授權失敗，請重新掃描。');
    } finally {
      setBusy(null);
    }
  };

  const handleReject = async () => {
    if (!token || busy) return;
    setBusy('reject');
    setError('');
    try {
      await api(`/api/auth/qr-login/${token}/reject`, { method: 'POST' });
      setResult('rejected');
    } catch (e) {
      setError((e as Error).message || '操作失敗。');
    } finally {
      setBusy(null);
    }
  };

  const say = !app.sessionReady || !tokenReady
    ? <BlankSay />
    : !app.user
      ? '請先登入'
      : !app.isAdmin
        ? '需要管理員'
        : result === 'approved'
          ? '電腦已登入'
          : result === 'rejected'
            ? '已拒絕登入'
            : token
              ? '確認登入電腦？'
              : '掃描電腦 QR';

  return (
    <main className="page">
      <Scene
        title="掃碼登入電腦"
        say={say}
        left={
          <Link href="/me/" className="key is-square is-sky" aria-label="回到我的">
            <Icon name="chevronLeft" />
          </Link>
        }
      />
      <div className="ground is-narrow is-stack">
        {!app.sessionReady || !tokenReady ? (
          <ListSkeleton rows={3} />
        ) : !app.user ? (
          <div className="zone-panel">
            <div className="zone-panel-body">
              <p className="is-centred-text">{'請先用已具有管理員權限的 LINE 帳號登入，才能授權電腦端登入。'}</p>
              <button type="button" className="key is-line is-big" onClick={app.login}>
                {'用 LINE 登入'}
              </button>
            </div>
          </div>
        ) : !app.isAdmin ? (
          <div className="zone-panel">
            <div className="zone-panel-body">
              <p className="is-centred-text">{'目前的帳號不是管理員，無法授權電腦掃碼登入。'}</p>
              <Link href="/me/" className="key is-big">
                {'回到個人頁面'}
              </Link>
            </div>
          </div>
        ) : result === 'approved' ? (
          <div className="zone-panel">
            <div className="zone-panel-head is-done">
              <div className="zone-panel-dest">
                <span className="zone-panel-dest-left">
                  <Icon name="checkCircle" />
                  <span className="zone-panel-dest-name">
                    {grantMode === 'desk' ? `已解鎖班級電腦（${ttlMinutes / 60} 小時）` : '已授權管理員登入'}
                  </span>
                </span>
              </div>
            </div>
            <div className="zone-panel-body">
              <p className="is-centred-text">{'電腦畫面會在 2 秒內自動完成登入，現在可以關閉此頁面了。'}</p>
              <button type="button" className="key is-big" onClick={resetToScanner}>
                <Icon name="qr" />
                {'再掃另一台電腦'}
              </button>
            </div>
          </div>
        ) : result === 'rejected' ? (
          <div className="zone-panel">
            <div className="zone-panel-body">
              <p className="is-centred-text">{'已拒絕這台電腦的登入請求。'}</p>
              <button type="button" className="key is-big" onClick={resetToScanner}>
                {'重新掃描'}
              </button>
            </div>
          </div>
        ) : !token ? (
          <InlineQrScanner onDetected={selectToken} />
        ) : loading ? (
          <ListSkeleton rows={3} />
        ) : error && !info ? (
          <div className="zone-panel">
            <div className="zone-panel-body">
              <InlineError message={error} onRetry={() => void loadInfo(token)} />
              <button type="button" className="key is-big" onClick={resetToScanner}>
                <Icon name="qr" />
                {'改掃新的 QR Code'}
              </button>
            </div>
          </div>
        ) : info && info.status !== 'pending' ? (
          <div className="zone-panel">
            <div className="zone-panel-body">
              <p className="is-centred-text">
                {info.status === 'expired'
                  ? '這個 QR Code 已經過期，請在電腦上點「重新產生」後再掃一次。'
                  : info.status === 'rejected'
                    ? '這個登入請求已被拒絕。'
                    : '這個 QR Code 已經使用過了。'}
              </p>
              <button type="button" className="key is-main is-big" onClick={resetToScanner}>
                <Icon name="qr" />
                {'掃描新的 QR Code'}
              </button>
            </div>
          </div>
        ) : info ? (
          <div className="zone-panel">
            <div className="zone-panel-head">
              <div className="zone-panel-dest">
                <span className="zone-panel-dest-left">
                  <Icon name="monitor" />
                  <span className="zone-panel-dest-name">
                    {info.target === 'desk' ? '來自班級電腦／點歌台' : '來自管理員登入頁'}
                  </span>
                </span>
              </div>
            </div>
            <div className="zone-panel-body">
              <div className="segmented" role="radiogroup" aria-label="授權範圍">
                <button
                  type="button"
                  role="radio"
                  aria-checked={grantMode === 'desk'}
                  disabled={busy !== null}
                  onClick={() => setGrantMode('desk')}
                >
                  {'班級電腦（限時）'}
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={grantMode === 'admin'}
                  disabled={busy !== null}
                  onClick={() => setGrantMode('admin')}
                >
                  {'完整管理員'}
                </button>
              </div>

              {grantMode === 'desk' ? (
                <>
                  <p className="zone-quiet-note">
                    {'只解鎖這台電腦的「班級電腦簡報」與「點歌播放台」，不會把你的管理員帳號留在公用電腦上。'}
                  </p>
                  <div className="rec-chips" role="radiogroup" aria-label="有效時間">
                    {[60, 120, 240, 480].map((mins) => (
                      <button
                        key={mins}
                        type="button"
                        role="radio"
                        aria-checked={ttlMinutes === mins}
                        className={`rec-chip${ttlMinutes === mins ? ' is-on' : ''}`}
                        disabled={busy !== null}
                        onClick={() => setTtlMinutes(mins)}
                      >
                        {`${mins / 60} 小時`}
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <p className="zone-quiet-note">
                  {`會讓這台電腦以「${app.user.displayName}（管理員）」身分登入所有功能，公用電腦使用完請記得登出。`}
                </p>
              )}

              {error && <InlineError message={error} />}

              <button
                type="button"
                className="key is-main is-big"
                disabled={busy !== null}
                onClick={() => void handleApprove()}
              >
                {busy === 'approve'
                  ? '授權中…'
                  : grantMode === 'desk'
                    ? `確認解鎖班級電腦（${ttlMinutes / 60} 小時）`
                    : '確認登入這台電腦'}
              </button>
              <button
                type="button"
                className="key is-big cat-exam"
                disabled={busy !== null}
                onClick={() => void handleReject()}
              >
                {busy === 'reject' ? '處理中…' : '不是我，拒絕登入'}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </main>
  );
}

interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<Array<{ rawValue?: string }>>;
}

function InlineQrScanner({ onDetected }: { onDetected: (id: string) => void }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [cameraState, setCameraState] = useState<'idle' | 'starting' | 'active' | 'unsupported' | 'error'>('idle');
  const [cameraError, setCameraError] = useState('');
  const onDetectedRef = useRef(onDetected);
  onDetectedRef.current = onDetected;

  const stopRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      stopRef.current?.();
      stopRef.current = null;
    };
  }, []);

  const startCamera = async () => {
    if (cameraState === 'starting' || cameraState === 'active') return;
    const DetectorCtor = (
      window as unknown as { BarcodeDetector?: new (opts: { formats: string[] }) => BarcodeDetectorLike }
    ).BarcodeDetector;
    if (!DetectorCtor || !navigator.mediaDevices?.getUserMedia) {
      setCameraState('unsupported');
      return;
    }

    setCameraState('starting');
    setCameraError('');
    try {
      const detector = new DetectorCtor({ formats: ['qr_code'] });
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      const video = videoRef.current;
      if (!video) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      video.srcObject = stream;
      await video.play();
      setCameraState('active');

      let cancelled = false;
      let rafId = 0;
      let lastScan = 0;

      const stop = () => {
        cancelled = true;
        window.cancelAnimationFrame(rafId);
        stream.getTracks().forEach((t) => t.stop());
        if (video.srcObject === stream) video.srcObject = null;
      };
      stopRef.current = stop;

      const loop = async (ts: number) => {
        if (cancelled) return;
        if (ts - lastScan >= 220 && video.readyState >= 2) {
          lastScan = ts;
          try {
            const found = await detector.detect(video);
            for (const code of found) {
              const id = code.rawValue ? extractChallengeId(code.rawValue) : null;
              if (id) {
                stop();
                onDetectedRef.current(id);
                return;
              }
            }
          } catch {
            // ignore transient frame errors
          }
        }
        rafId = window.requestAnimationFrame((nextTs) => void loop(nextTs));
      };
      rafId = window.requestAnimationFrame((nextTs) => void loop(nextTs));
    } catch (e) {
      setCameraError((e as Error).message || '無法開啟相機，請確認已允許相機權限。');
      setCameraState('error');
    }
  };

  return (
    <div className="zone-panel">
      <div className="zone-panel-body">
        <p className="is-centred-text">
          {'對準電腦螢幕上的登入 QR Code，即可免密碼讓電腦完成登入。'}
        </p>

        <div className={`qr-scanner-box${cameraState === 'active' ? ' is-live' : ''}`}>
          <video ref={videoRef} playsInline muted className="qr-scanner-video" />
          {cameraState !== 'active' && (
            <div className="qr-scanner-cover">
              <Icon name="qr" />
              <button
                type="button"
                className="key is-main"
                disabled={cameraState === 'starting'}
                onClick={() => void startCamera()}
              >
                {cameraState === 'starting' ? '開啟相機中…' : '開啟相機掃描'}
              </button>
            </div>
          )}
        </div>

        {cameraState === 'unsupported' && (
          <p className="zone-quiet-note">
            {'這個瀏覽器不支援網頁內建掃碼，請直接用手機內建相機或 LINE 掃描電腦螢幕上的 QR Code，就會自動開啟確認頁！'}
          </p>
        )}
        {cameraState === 'error' && <InlineError message={cameraError} />}
        <p className="zone-quiet-note">
          {'小提示：平常也可以直接用 iPhone／Android 相機或 LINE 掃描電腦上的 QR Code，點開網址按一下確認即可登入。'}
        </p>
      </div>
    </div>
  );
}
