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
  const [adminName, setAdminName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const turnstile = useTurnstile(true);
  const blocked = Boolean(turnstile.siteKey) && !turnstile.token;

  const submit = async () => {
    if (!adminKey.trim() || busy || blocked) return;
    setBusy(true);
    setError('');
    try {
      const adminUser = await loginWithAdminKey(adminKey, adminName.trim() || '管理員', turnstile.token || undefined);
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
      <input
        className="input"
        aria-label="名字"
        value={adminName}
        onChange={(e) => setAdminName(e.target.value)}
        placeholder="名字，可不填"
        maxLength={30}
      />
      {turnstile.siteKey && <div ref={turnstile.widgetRef} className="turnstile" />}
      {turnstile.hint && <InlineError message={turnstile.hint} onRetry={turnstile.retry} />}
      <button type="submit" className="key is-main is-big" disabled={!adminKey.trim() || busy || blocked}>
        {busy ? '登入中…' : '登入'}
      </button>
      {error && <InlineError message={error} />}
    </form>
  );
}
