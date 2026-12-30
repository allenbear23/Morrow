'use client';

import type { ClassroomAccessKey, CreateClassroomKeyResponse } from '@shared/contracts';
import { useMemo, useState } from 'react';
import { InlineError } from '../Controls';
import { SetRow } from '../Group';
import { QrCode } from '../QrCode';
import { Sheet } from '../Sheet';
import { api } from '../../lib/api';
import { formatRemainingTimeShort, formatTimestampTaipei } from '../../lib/slides';

const KEY_TTL_OPTIONS = [
  { minutes: 30, label: '30 分鐘' },
  { minutes: 60, label: '1 小時' },
  { minutes: 120, label: '2 小時' },
  { minutes: 240, label: '4 小時' },
  { minutes: 480, label: '8 小時' },
  { minutes: 720, label: '12 小時' },
] as const;

/** Makes and stops the short codes that open the class computer without an account. */
export function ClassroomKeys({ keys, onChanged, onClose }: { keys: ClassroomAccessKey[]; onChanged: () => void; onClose: () => void }) {
  const [error, setError] = useState('');
  const [label, setLabel] = useState('');
  const [ttlMinutes, setTtlMinutes] = useState<number>(120);
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<number | null>(null);
  const [freshCode, setFreshCode] = useState<{ code: string; expiresAt: number; label: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const shortDeskUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/d`
      : 'https://morrow.allenwesu.workers.dev/d';
  const shortDeskDisplay = shortDeskUrl.replace(/^https?:\/\//, '');

  const activeKeys = useMemo(() => keys.filter((k) => k.isActive), [keys]);

  const handleGenerate = async () => {
    if (creating) return;
    setCreating(true);
    setError('');
    try {
      const res = await api<CreateClassroomKeyResponse>('/api/presentations/classroom-keys', {
        method: 'POST',
        body: {
          label: label.trim(),
          ttlMinutes,
        },
      });
      setFreshCode({
        code: res.data.code,
        expiresAt: res.data.key.expiresAt,
        label: res.data.key.label,
      });
      setLabel('');
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (keyId: number) => {
    if (revokingId !== null) return;
    setRevokingId(keyId);
    try {
      await api(`/api/presentations/classroom-keys/${keyId}`, { method: 'DELETE' });
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRevokingId(null);
    }
  };

  const copyBundle = async () => {
    if (!freshCode) return;
    const text = `${shortDeskUrl}\n金鑰 ${freshCode.code}，用到 ${formatTimestampTaipei(freshCode.expiresAt)}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('無法寫入剪貼簿，請手動複製。');
    }
  };

  if (freshCode) {
    return (
      <Sheet title="電腦金鑰" onClose={onClose}>
        <div className="edit">
          <div className="login-code">
            <strong className="login-pin">{freshCode.code}</strong>
            <QrCode value={shortDeskUrl} size={132} label="班級電腦網址的 QR Code" />
            <p>{`在班級電腦打開 ${shortDeskDisplay}，輸入這組金鑰。關掉這張卡片就看不到了。`}</p>
          </div>
          <button type="button" className="key is-main is-big" onClick={() => void copyBundle()}>
            {copied ? '複製好了' : '複製網址和金鑰'}
          </button>
          {error && <InlineError message={error} />}
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet title="電腦金鑰" onClose={onClose}>
      <form
        className="edit"
        onSubmit={(e) => {
          e.preventDefault();
          void handleGenerate();
        }}
      >
        <div>
          <SetRow name="可以用多久">
            <select className="input" value={ttlMinutes} onChange={(e) => setTtlMinutes(Number(e.target.value))}>
              {KEY_TTL_OPTIONS.map((opt) => (
                <option key={opt.minutes} value={opt.minutes}>
                  {opt.label}
                </option>
              ))}
            </select>
          </SetRow>
          <SetRow name="給誰用">
            <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} placeholder="可不填" />
          </SetRow>
        </div>
        <button type="submit" className="key is-main is-big" disabled={creating}>
          {creating ? '產生中…' : '產生金鑰'}
        </button>
        {error && <InlineError message={error} />}
        {activeKeys.length > 0 && (
          <ul className="list">
            {activeKeys.map((k) => (
              <li key={k.id}>
                <span className="board-name">{k.label || k.keyHint}</span>
                <span className="tag">{formatRemainingTimeShort(k.expiresAt)}</span>
                <button type="button" className="key is-small" disabled={revokingId === k.id} onClick={() => void handleRevoke(k.id)}>
                  {revokingId === k.id ? '停用中' : '停用'}
                </button>
              </li>
            ))}
          </ul>
        )}
      </form>
    </Sheet>
  );
}
