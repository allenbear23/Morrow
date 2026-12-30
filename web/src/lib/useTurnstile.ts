'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { publicConfig } from './auth';
import { loadTurnstileSdk, turnstileSdkFailureMessage } from './turnstile';

export type TurnstileConfigStatus = 'loading' | 'ready' | 'error';

/** Renders Cloudflare Turnstile explicitly when a site key is configured; dev builds without one skip it. */
export function useTurnstile(active: boolean) {
  const [siteKey, setSiteKey] = useState<string | null>(null);
  const [configStatus, setConfigStatus] = useState<TurnstileConfigStatus>('loading');
  const [token, setToken] = useState('');
  const [hint, setHint] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [configAttempt, setConfigAttempt] = useState(0);
  const widgetRef = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setConfigStatus('loading');
    void publicConfig()
      .then((config) => {
        if (!cancelled) {
          setSiteKey(config.turnstileSiteKey.trim());
          setConfigStatus('ready');
        }
      })
      .catch(() => {
        if (!cancelled) {
          // Fail closed: keep siteKey null and record error status so callers stay blocked until retry succeeds.
          setSiteKey(null);
          setConfigStatus('error');
          setHint('無法取得人機驗證設定，請點此重試。');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [active, configAttempt]);

  useEffect(() => {
    if (!active || !siteKey) return;
    const container = widgetRef.current;
    if (!container) return;
    let cancelled = false;
    setToken('');
    setHint('');
    void (async () => {
      try {
        const sdk = await loadTurnstileSdk();
        if (cancelled || !widgetRef.current) return;
        const id = sdk.render(container, {
          sitekey: siteKey,
          language: 'zh-tw',
          size: 'flexible',
          callback: (value) => {
            if (cancelled) return;
            setToken(value);
            setHint('');
          },
          'expired-callback': () => {
            if (cancelled) return;
            setToken('');
            setHint('人機驗證已逾時，請重新驗證。');
          },
          'error-callback': () => {
            if (cancelled) return;
            setToken('');
            setHint('人機驗證發生錯誤，請重新驗證。');
          },
          'timeout-callback': () => {
            if (cancelled) return;
            setToken('');
            setHint('人機驗證逾時，請重新驗證。');
          },
          'unsupported-callback': () => {
            if (cancelled) return;
            setToken('');
            setHint('此瀏覽器不支援人機驗證，請更換瀏覽器後重試。');
          },
        });
        if (cancelled) {
          try {
            sdk.remove(id);
          } catch {
            // Widget was already detached.
          }
          return;
        }
        widgetId.current = id;
      } catch (error) {
        if (cancelled) return;
        setToken('');
        setHint(turnstileSdkFailureMessage(error));
      }
    })();
    return () => {
      cancelled = true;
      const id = widgetId.current;
      widgetId.current = null;
      setToken('');
      if (id && window.turnstile) {
        try {
          window.turnstile.remove(id);
        } catch {
          // Ignore cleanup errors for an already-removed widget.
        }
      }
      container.textContent = '';
    };
  }, [active, siteKey, attempt]);

  const reset = useCallback(() => {
    setToken('');
    const id = widgetId.current;
    if (id && window.turnstile) {
      try {
        window.turnstile.reset(id);
        return;
      } catch {
        // Fall through to a fresh render.
      }
    }
    setAttempt((n) => n + 1);
  }, []);

  const retry = useCallback(() => {
    setHint('');
    setConfigStatus('loading');
    setConfigAttempt((n) => n + 1);
    setAttempt((n) => n + 1);
  }, []);

  return { siteKey, configStatus, widgetRef, token, hint, reset, retry };
}
