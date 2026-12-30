'use client';

import { useState } from 'react';
import { InlineError } from './Controls';
import { loginWithAdminKey, type User } from '../lib/auth';
import { useApp } from '../lib/store';
import { useTurnstile } from '../lib/useTurnstile';

/** Signs an administrator in with the class's key. */
export function AdminKeyForm({ onSuccess }: { onSuccess?: (user: User) => void } = {}) {
  const app = useApp();
  const [adminKey, setAdminKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const turnstile = useTurnstile(true);
  const configLoading = turnstile.configStatus === 'loading';
  const configFailed = turnstile.configStatus === 'error';
  const blocked = configLoading || configFailed || (Boolean(turnstile.siteKey) && !turnstile.token);

  const submit = async () => {
    if (!adminKey.trim() || busy || blocked) return;
    setBusy(true);
    setError('');
    try {
      const adminUser = await loginWithAdminKey(adminKey, turnstile.token || undefined);
      app.setUser(adminUser, true);
      onSuccess?.(adminUser);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
      turnstile.reset();
    }
  };

  return (
    <form
      className="edit"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <input
        className="input"
        type="password"
        aria-label="管理員金鑰"
        placeholder="管理員金鑰"
        autoComplete="current-password"
        value={adminKey}
        onChange={(e) => setAdminKey(e.target.value)}
        autoFocus
      />
      {turnstile.siteKey && <div ref={turnstile.widgetRef} className="turnstile" />}
      {turnstile.hint && <InlineError message={turnstile.hint} onRetry={turnstile.retry} />}
      <button type="submit" className="key is-main is-big" disabled={!adminKey.trim() || busy || blocked}>
        {busy ? '登入中…' : configFailed ? '驗證失敗' : configLoading ? '載入驗證…' : '登入'}
      </button>
      {error && <InlineError message={error} />}
    </form>
  );
}
