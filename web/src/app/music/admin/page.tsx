'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { AdminKeyForm } from '../../../components/AdminKeyForm';
import { Note } from '../../../components/Confirm';
import { InlineError } from '../../../components/Controls';
import { Group, SetRow } from '../../../components/Group';
import { Icon } from '../../../components/Icon';
import { Scene } from '../../../components/Scene';
import { Sheet } from '../../../components/Sheet';
import { BlankSay, ListSkeleton } from '../../../components/Skeleton';
import { api, ApiError } from '../../../lib/api';
import { useApp } from '../../../lib/store';
import type { MusicBannedUser, MusicQueueItem, MusicSettings } from '../../../../../shared/contracts';

const BAN_MINUTES = 10;

type NumericSettingKey = 'skipThreshold' | 'voteTimeoutSec' | 'volume';
type SettingDrafts = Record<NumericSettingKey, string>;

const SETTING_BOUNDS: Record<NumericSettingKey, { min: number; max: number }> = {
  skipThreshold: { min: 1, max: 30 },
  voteTimeoutSec: { min: 15, max: 300 },
  volume: { min: 0, max: 100 },
};

function toDrafts(s: MusicSettings): SettingDrafts {
  return {
    skipThreshold: String(s.skipThreshold),
    voteTimeoutSec: String(s.voteTimeoutSec),
    volume: String(s.volume),
  };
}

function parseSettingDraft(raw: string, fallback: number, min: number, max: number): number {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

const BACK = (
  <Link href="/music/" className="key is-square is-sky" aria-label="回到點歌">
    <Icon name="chevronLeft" />
  </Link>
);

const STAGE = (
  <Link href="/music/play/" className="key is-square is-sky" aria-label="大螢幕播放">
    <Icon name="monitor" />
  </Link>
);

export default function MusicAdminPage() {
  const app = useApp();
  const [settings, setSettings] = useState<MusicSettings>({
    skipThreshold: 3,
    voteTimeoutSec: 60,
    volume: 100,
    version: 0,
  });
  const [drafts, setDrafts] = useState<SettingDrafts>({
    skipThreshold: '3',
    voteTimeoutSec: '60',
    volume: '100',
  });
  const [queue, setQueue] = useState<MusicQueueItem[]>([]);
  const [bannedWords, setBannedWords] = useState<string[]>([]);
  const [bannedUsers, setBannedUsers] = useState<MusicBannedUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [newWord, setNewWord] = useState('');
  const [saving, setSaving] = useState(false);
  const [addingWord, setAddingWord] = useState(false);
  const [busyWord, setBusyWord] = useState<string | null>(null);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [picked, setPicked] = useState<MusicQueueItem | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const noteTimerRef = useRef<number | null>(null);
  const showNote = useCallback((text: string, ok = true) => {
    setNote({ ok, text });
    if (noteTimerRef.current !== null) window.clearTimeout(noteTimerRef.current);
    noteTimerRef.current = window.setTimeout(() => setNote(null), 4000);
  }, []);

  const loadAll = useCallback(async () => {
    if (!app.isAdmin) {
      setLoaded(false);
      setLoading(false);
      setLoadError('');
      return;
    }
    setLoading(true);
    setLoadError('');
    try {
      const [st, words, users] = await Promise.all([
        api<{ success: true; data: { settings: MusicSettings; queue?: MusicQueueItem[] } }>('/api/music/state'),
        api<{ success: true; data: string[] }>('/api/music/admin/banned-words'),
        api<{ success: true; data: MusicBannedUser[] }>('/api/music/admin/banned-users'),
      ]);
      setSettings(st.data.settings);
      setDrafts(toDrafts(st.data.settings));
      setQueue(st.data.queue ?? []);
      setBannedWords(words.data);
      setBannedUsers(users.data);
      setLoaded(true);
      setLoadError('');
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : '載入管理資料失敗');
    } finally {
      setLoading(false);
    }
  }, [app.isAdmin]);

  useEffect(() => {
    void loadAll();
    return () => {
      if (noteTimerRef.current !== null) window.clearTimeout(noteTimerRef.current);
    };
  }, [loadAll]);

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (saving || !loaded) return;
    const nextSkip = parseSettingDraft(
      drafts.skipThreshold,
      settings.skipThreshold,
      SETTING_BOUNDS.skipThreshold.min,
      SETTING_BOUNDS.skipThreshold.max
    );
    const nextTimeout = parseSettingDraft(
      drafts.voteTimeoutSec,
      settings.voteTimeoutSec,
      SETTING_BOUNDS.voteTimeoutSec.min,
      SETTING_BOUNDS.voteTimeoutSec.max
    );
    const nextVolume = parseSettingDraft(
      drafts.volume,
      settings.volume,
      SETTING_BOUNDS.volume.min,
      SETTING_BOUNDS.volume.max
    );
    setSaving(true);
    try {
      const res = await api<{ success: true; data: MusicSettings }>('/api/music/settings', {
        method: 'PATCH',
        body: {
          skipThreshold: nextSkip,
          voteTimeoutSec: nextTimeout,
          volume: nextVolume,
        },
      });
      setSettings(res.data);
      setDrafts(toDrafts(res.data));
      showNote('存好了', true);
    } catch (err) {
      showNote(err instanceof ApiError ? err.message : '儲存失敗', false);
    } finally {
      setSaving(false);
    }
  };

  const handleAddWord = async (e: FormEvent) => {
    e.preventDefault();
    if (!newWord.trim() || addingWord) return;
    setAddingWord(true);
    try {
      const res = await api<{ success: true; data: string[] }>('/api/music/admin/banned-words', {
        method: 'POST',
        body: { word: newWord.trim() },
      });
      setBannedWords(res.data);
      setNewWord('');
    } catch (err) {
      showNote(err instanceof ApiError ? err.message : '新增失敗', false);
    } finally {
      setAddingWord(false);
    }
  };

  const handleRemoveWord = async (word: string) => {
    if (busyWord !== null) return;
    setBusyWord(word);
    try {
      const res = await api<{ success: true; data: string[] }>('/api/music/admin/banned-words', {
        method: 'DELETE',
        body: { word },
      });
      setBannedWords(res.data);
    } catch (err) {
      showNote(err instanceof ApiError ? err.message : '移除失敗', false);
    } finally {
      setBusyWord(null);
    }
  };

  const handleBanUser = async (userId: string, displayName: string) => {
    if (busyAction) return;
    setBusyAction(true);
    setPicked(null);
    try {
      const res = await api<{ success: true; data: MusicBannedUser[] }>('/api/music/admin/ban', {
        method: 'POST',
        body: { userId, displayName, minutes: BAN_MINUTES },
      });
      setBannedUsers(res.data);
      showNote(`${displayName || '這個人'} ${BAN_MINUTES} 分鐘不能點歌`, true);
    } catch (err) {
      showNote(err instanceof ApiError ? err.message : '停權失敗', false);
    } finally {
      setBusyAction(false);
    }
  };

  const handleUnban = async (userId: string) => {
    if (busyUserId !== null) return;
    setBusyUserId(userId);
    try {
      const res = await api<{ success: true; data: MusicBannedUser[] }>('/api/music/admin/unban', {
        method: 'POST',
        body: { userId },
      });
      setBannedUsers(res.data);
    } catch (err) {
      showNote(err instanceof ApiError ? err.message : '解除失敗', false);
    } finally {
      setBusyUserId(null);
    }
  };

  const handleDelete = async (item: MusicQueueItem) => {
    if (busyAction) return;
    setBusyAction(true);
    setPicked(null);
    try {
      await api(`/api/music/admin/queue/${item.id}`, { method: 'DELETE' });
      await loadAll();
    } catch (err) {
      showNote(err instanceof ApiError ? err.message : '刪除失敗', false);
    } finally {
      setBusyAction(false);
    }
  };

  if (!app.isAdmin) {
    return (
      <main className="page">
        <Scene title="點歌管理" say={app.sessionReady ? '這裡要管理員' : <BlankSay />} left={BACK} right={STAGE} />
        <div className="ground is-narrow is-stack">
          {!app.sessionReady ? <ListSkeleton rows={3} /> : <AdminKeyForm />}
        </div>
      </main>
    );
  }

  const number = (key: NumericSettingKey, label: string) => {
    const { min, max } = SETTING_BOUNDS[key];
    return (
      <input
        type="number"
        inputMode="numeric"
        className="input is-number"
        aria-label={label}
        min={min}
        max={max}
        value={drafts[key]}
        onChange={(e) => setDrafts((d) => ({ ...d, [key]: e.target.value }))}
        onBlur={() => {
          const parsed = parseSettingDraft(drafts[key], settings[key], min, max);
          setSettings((s) => ({ ...s, [key]: parsed }));
          setDrafts((d) => ({ ...d, [key]: String(parsed) }));
        }}
      />
    );
  };

  const skySay = !app.online ? (
    '沒有網路'
  ) : !loaded && loadError ? (
    '讀不到設定'
  ) : !loaded && loading ? (
    <BlankSay />
  ) : (
    '歌要怎麼放？'
  );

  return (
    <main className="page">
      <Scene
        title="點歌管理"
        say={skySay}
        left={BACK}
        right={STAGE}
        below={
          !app.online || (!loaded && loadError) ? (
            <button type="button" className="key is-small is-sky" onClick={() => void loadAll()}>
              <Icon name="refresh" />
              {'再試一次'}
            </button>
          ) : undefined
        }
      />
      <div className={`ground is-narrow is-stack${!app.online && loaded ? ' is-stale' : ''}`}>
        {loadError && <InlineError message={loadError} onRetry={() => void loadAll()} />}
        <Note note={note} />

        {!loaded ? (
          loading ? <ListSkeleton rows={4} /> : null
        ) : (
          <>
            <Group
              title="排隊"
              tool={
                <button type="button" className="key is-square" disabled={loading} onClick={() => void loadAll()} aria-label="重新整理">
                  <Icon name="refresh" />
                </button>
              }
            >
              <ol className="list">
                {queue.length === 0 && <li className="board-empty">{'沒有歌'}</li>}
                {queue.map((item, i) => (
                  <li key={item.id}>
                    <button type="button" className="list-main" onClick={() => setPicked(item)}>
                      <span className="song-name">{item.title}</span>
                    </button>
                    {i === 0 && <span className="tag cat-bring">{'播放中'}</span>}
                    <Icon name="chevronRight" />
                  </li>
                ))}
              </ol>
            </Group>

            <Group title="規則">
              <form onSubmit={handleSaveSettings}>
                <SetRow name="幾票切歌">{number('skipThreshold', '幾票切歌')}</SetRow>
                <SetRow name="幾秒內要投完">{number('voteTimeoutSec', '幾秒內要投完')}</SetRow>
                <SetRow name="一開始的音量">{number('volume', '一開始的音量')}</SetRow>
                <button type="submit" className="key is-main is-big" disabled={saving || !loaded}>
                  {saving ? '儲存中…' : '存好'}
                </button>
              </form>
            </Group>

            <Group title="不能點的字">
              <form className="add-line" onSubmit={handleAddWord}>
                <input
                  type="text"
                  className="input"
                  value={newWord}
                  onChange={(e) => setNewWord(e.target.value)}
                  placeholder="歌名裡的字"
                  aria-label="不能點的字"
                  maxLength={40}
                />
                <button type="submit" className="key add-key" disabled={!newWord.trim() || addingWord} aria-label="加進去">
                  <Icon name="plus" />
                </button>
              </form>
              {bannedWords.length > 0 && (
                <div className="words">
                  {bannedWords.map((word) => (
                    <button key={word} type="button" className="key" disabled={busyWord === word} onClick={() => void handleRemoveWord(word)} aria-label={`拿掉${word}`}>
                      <span className="board-name">{word}</span>
                      <Icon name="close" />
                    </button>
                  ))}
                </div>
              )}
            </Group>

            {bannedUsers.length > 0 && (
              <Group title="暫時不能點歌">
                <ul className="list">
                  {bannedUsers.map((u) => (
                    <li key={u.userId}>
                      <span className="board-name">{u.displayName}</span>
                      <span className="tag">{`剩 ${Math.max(1, Math.ceil((u.bannedUntil - Date.now()) / 60_000))} 分`}</span>
                      <button type="button" className="key is-small" disabled={busyUserId === u.userId} onClick={() => void handleUnban(u.userId)}>
                        {busyUserId === u.userId ? '放行中…' : '放行'}
                      </button>
                    </li>
                  ))}
                </ul>
              </Group>
            )}
          </>
        )}
      </div>

      {picked && (
        <Sheet title={picked.requesterName || '同學'} onClose={() => setPicked(null)}>
          <div className="edit">
            <p className="answer">{picked.title}</p>
            <div className="key-pair">
              {picked.requesterId && (
                <button type="button" className="key" disabled={busyAction} onClick={() => void handleBanUser(picked.requesterId, picked.requesterName)}>
                  {`停權 ${BAN_MINUTES} 分`}
                </button>
              )}
              <button type="button" className="key cat-exam" disabled={busyAction} onClick={() => void handleDelete(picked)}>
                {'刪掉'}
              </button>
            </div>
          </div>
        </Sheet>
      )}
    </main>
  );
}
