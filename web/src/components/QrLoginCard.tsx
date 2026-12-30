'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import type { User } from '../lib/auth';
import { InlineError } from './Controls';
import { Icon } from './Icon';
import { QrCode } from './QrCode';

export type QrLoginTarget = 'admin' | 'desk';

interface InitResponse {
  success: true;
  data: {
    challengeId: string;
    claimSecret: string;
    target: QrLoginTarget;
    expiresAt: number;
  };
}

interface PollResponse {
  success: true;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  grantMode?: QrLoginTarget;
  expiresAt?: number;
  user?: User;
}

function formatCountdown(ms: number): string {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function QrLoginCard({
  target,
  onApproved,
  compact = false,
}: {
  target: QrLoginTarget;
  onApproved: (result: { grantMode: QrLoginTarget; user?: User }) => void;
  compact?: boolean;
}) {
  const [challenge, setChallenge] = useState<{
    id: string;
    secret: string;
    expiresAt: number;
  } | null>(null);
  const [status, setStatus] = useState<'loading' | 'pending' | 'approved' | 'rejected' | 'expired' | 'error'>('loading');
  const [error, setError] = useState('');
  const [remainingMs, setRemainingMs] = useState(0);
  const onApprovedRef = useRef(onApproved);
  onApprovedRef.current = onApproved;
  const seqRef = useRef(0);

  const startChallenge = useCallback(async () => {
    const seq = ++seqRef.current;
    setStatus('loading');
    setError('');
    try {
      const res = await api<InitResponse>('/api/auth/qr-login/init', {
        method: 'POST',
        body: { target },
        auth: false,
      });
      if (seq !== seqRef.current) return;
      setChallenge({
        id: res.data.challengeId,
        secret: res.data.claimSecret,
        expiresAt: res.data.expiresAt,
      });
      setRemainingMs(Math.max(0, res.data.expiresAt - Date.now()));
      setStatus('pending');
    } catch (e) {
      if (seq !== seqRef.current) return;
      setError((e as Error).message || '無法產生登入 QR Code。');
      setStatus('error');
    }
  }, [target]);

  useEffect(() => {
    void startChallenge();
    return () => {
      seqRef.current += 1;
    };
  }, [startChallenge]);

  // 1-second local countdown
  useEffect(() => {
    if (status !== 'pending' || !challenge) return;
    const tick = () => {
      const rem = challenge.expiresAt - Date.now();
      if (rem <= 0) {
        setRemainingMs(0);
        setStatus('expired');
      } else {
        setRemainingMs(rem);
      }
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [status, challenge]);

  // Poll server while pending and tab is visible
  useEffect(() => {
    if (status !== 'pending' || !challenge) return;
    let active = true;
    let inFlight = false;
    let timer: number | null = null;

    const poll = async () => {
      if (!active || inFlight || document.hidden) return;
      inFlight = true;
      try {
        const res = await api<PollResponse>('/api/auth/qr-login/poll', {
          method: 'POST',
          body: { challengeId: challenge.id, claimSecret: challenge.secret },
          auth: false,
        });
        if (!active) return;
        if (res.status === 'approved') {
          setStatus('approved');
          onApprovedRef.current({
            grantMode: res.grantMode ?? target,
            user: res.user,
          });
          return;
        }
        if (res.status === 'rejected') {
          setStatus('rejected');
          return;
        }
        if (res.status === 'expired') {
          setStatus('expired');
          return;
        }
      } catch {
        // Transient network hiccup — keep polling until expiry
      } finally {
        inFlight = false;
      }
    };

    const start = () => {
      if (timer !== null) return;
      void poll();
      timer = window.setInterval(() => void poll(), 2200);
    };
    const stop = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const onVis = () => {
      if (document.hidden) stop();
      else start();
    };

    if (!document.hidden) start();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      active = false;
      stop();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [status, challenge, target]);

  const qrUrl =
    challenge && typeof window !== 'undefined'
      ? `${window.location.origin}/qr-login/?t=${challenge.id}`
      : '';

  return (
    <div className={`qr-login-card${compact ? ' is-compact' : ''}`}>
      <div className="qr-login-head">
        <strong>{'手機管理員掃碼登入'}</strong>
        <span>
          {target === 'desk'
            ? '用已登入管理員帳號的手機掃描，免輸入金鑰即可解鎖'
            : '用已登入管理員帳號的手機掃描，免輸入密碼直接登入'}
        </span>
      </div>

      <div className={`qr-login-stage${status === 'expired' || status === 'rejected' ? ' is-dim' : ''}`}>
        {status === 'loading' ? (
          <div className="qr-login-placeholder">{'產生 QR Code 中…'}</div>
        ) : status === 'approved' ? (
          <div className="qr-login-placeholder is-ok">
            <Icon name="checkCircle" />
            <span>{'已核准，正在進入…'}</span>
          </div>
        ) : qrUrl ? (
          <QrCode value={qrUrl} size={compact ? 180 : 208} label="手機管理員掃碼登入 QR Code" />
        ) : (
          <div className="qr-login-placeholder">{'無法顯示 QR Code'}</div>
        )}
      </div>

      {status === 'pending' && (
        <div className="qr-login-foot">
          <span>{`有效時間 ${formatCountdown(remainingMs)}`}</span>
          <button type="button" className="link-button" onClick={() => void startChallenge()}>
            {'換一個'}
          </button>
        </div>
      )}

      {status === 'expired' && (
        <div className="qr-login-foot is-action">
          <span>{'QR Code 已過期'}</span>
          <button type="button" className="key is-small is-main" onClick={() => void startChallenge()}>
            <Icon name="refresh" />
            {'重新產生'}
          </button>
        </div>
      )}

      {status === 'rejected' && (
        <div className="qr-login-foot is-action">
          <span>{'手機端已拒絕這次登入'}</span>
          <button type="button" className="key is-small" onClick={() => void startChallenge()}>
            <Icon name="refresh" />
            {'重新產生'}
          </button>
        </div>
      )}

      {status === 'error' && (
        <InlineError message={error} onRetry={() => void startChallenge()} />
      )}
    </div>
  );
}
