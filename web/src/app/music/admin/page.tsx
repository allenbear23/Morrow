'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Note } from '../../../components/Confirm';
import { Group, SetRow } from '../../../components/Group';
import { Icon } from '../../../components/Icon';
import { Scene } from '../../../components/Scene';
import { Sheet } from '../../../components/Sheet';
import { api, ApiError } from '../../../lib/api';
import { useApp } from '../../../lib/store';
import type { MusicBannedUser, MusicQueueItem, MusicSettings } from '../../../../../shared/contracts';

const BAN_MINUTES = 10;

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
  const [queue, setQueue] = useState<MusicQueueItem[]>([]);
  const [bannedWords, setBannedWords] = useState<string[]>([]);
  const [bannedUsers, setBannedUsers] = useState<MusicBannedUser[]>([]);
  const [newWord, setNewWord] = useState('');
  const [saving, setSaving] = useState(false);
  const [picked, setPicked] = useState<MusicQueueItem | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const noteTimerRef = useRef<number | null>(null);
  const showNote = useCallback((text: string, ok = true) => {
    setNote({ ok, text });
    if (noteTimerRef.current !== null) window.clearTimeout(noteTimerRef.current);
    noteTimerRef.current = window.setTimeout(() => setNote(null), 4000);
  }, []);

  const loadAll = useCallback(async () => {
    if (!app.isAdmin) return;
    try {
      const [st, words, users] = await Promise.all([
        api<{ success: true; data: { settings: MusicSettings; queue?: MusicQueueItem[] } }>('/api/music/state'),
        api<{ success: true; data: string[] }>('/api/music/admin/banned-words'),
        api<{ success: true; data: MusicBannedUser[] }>('/api/music/admin/banned-users'),
      ]);
      setSettings(st.data.settings);
      setQueue(st.data.queue ?? []);
      setBannedWords(words.data);
      setBannedUsers(users.data);
    } catch (err) {
      showNote(err instanceof ApiError ? err.message : '載入管理資料失敗', false);
    }
  }, [app.isAdmin, showNote]);

  useEffect(() => {
    void loadAll();
    return () => {
      if (noteTimerRef.current !== null) window.clearTimeout(noteTimerRef.current);
    };
  }, [loadAll]);

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await api<{ success: true; data: MusicSettings }>('/api/music/settings', {
        method: 'PATCH',
        body: {
          skipThreshold: settings.skipThreshold,
          voteTimeoutSec: settings.voteTimeoutSec,
          volume: settings.volume,
        },
      });
      setSettings(res.data);
      showNote('存好了', true);
    } catch (err) {
      showNote(err instanceof ApiError ? err.message : '儲存失敗', false);
    } finally {
      setSaving(false);
    }
  };

  const handleAddWord = async (e: FormEvent) => {
    e.preventDefault();
    if (!newWord.trim()) return;
    try {
      const res = await api<{ success: true; data: string[] }>('/api/music/admin/banned-words', {
        method: 'POST',
        body: { word: newWord.trim() },
      });
      setBannedWords(res.data);
      setNewWord('');
    } catch (err) {
      showNote(err instanceof ApiError ? err.message : '新增失敗', false);
    }
  };

  const handleRemoveWord = async (word: string) => {
    try {
      const res = await api<{ success: true; data: string[] }>('/api/music/admin/banned-words', {
        method: 'DELETE',
        body: { word },
      });
      setBannedWords(res.data);
    } catch (err) {
      showNote(err instanceof ApiError ? err.message : '移除失敗', false);
    }
  };

  const handleBanUser = async (userId: string, displayName: string) => {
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
    }
  };

  const handleUnban = async (userId: string) => {
    try {
      const res = await api<{ success: true; data: MusicBannedUser[] }>('/api/music/admin/unban', {
        method: 'POST',
        body: { userId },
      });
      setBannedUsers(res.data);
    } catch (err) {
      showNote(err instanceof ApiError ? err.message : '解除失敗', false);
    }
  };

  const handleDelete = async (item: MusicQueueItem) => {
    setPicked(null);
    try {
      await api(`/api/music/admin/queue/${item.id}`, { method: 'DELETE' });
      await loadAll();
    } catch (err) {
      showNote(err instanceof ApiError ? err.message : '刪除失敗', false);
    }
  };

  if (!app.isAdmin) {
    return (
      <main className="page">
        <Scene title="點歌管理" say={app.sessionReady ? '這裡要管理員' : ''} left={BACK} right={STAGE} />
        <div className="ground is-narrow is-stack">
          {app.sessionReady && !app.user && (
            <button type="button" className="key is-line is-big" onClick={app.login}>
              {'用 LINE 登入'}
            </button>
          )}
        </div>
      </main>
    );
  }

  const number = (key: 'skipThreshold' | 'voteTimeoutSec' | 'volume', min: number, max: number) => (
    <input
      type="number"
      inputMode="numeric"
      className="input is-number"
      min={min}
      max={max}
      value={settings[key]}
      onChange={(e) => setSettings((s) => ({ ...s, [key]: Math.min(max, Number(e.target.value) || 0) }))}
    />
  );

  return (
    <main className="page">
      <Scene title="點歌管理" say="歌要怎麼放？" left={BACK} right={STAGE} />
      <div className="ground is-narrow is-stack">
        <Note note={note} />

        <Group
          title="排隊"
          tool={
            <button type="button" className="key is-square" onClick={() => void loadAll()} aria-label="重新整理">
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
            <SetRow name="幾票切歌">{number('skipThreshold', 1, 30)}</SetRow>
            <SetRow name="幾秒內要投完">{number('voteTimeoutSec', 15, 300)}</SetRow>
            <SetRow name="一開始的音量">{number('volume', 0, 100)}</SetRow>
            <button type="submit" className="key is-main is-big" disabled={saving}>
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
            <button type="submit" className="key is-main add-key" disabled={!newWord.trim()} aria-label="加進去">
              <Icon name="plus" />
            </button>
          </form>
          {bannedWords.length > 0 && (
            <div className="words">
              {bannedWords.map((word) => (
                <button key={word} type="button" className="key" onClick={() => void handleRemoveWord(word)} aria-label={`拿掉${word}`}>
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
                  <button type="button" className="key is-small" onClick={() => void handleUnban(u.userId)}>
                    {'放行'}
                  </button>
                </li>
              ))}
            </ul>
          </Group>
        )}
      </div>

      {picked && (
        <Sheet title={picked.requesterName || '同學'} onClose={() => setPicked(null)}>
          <div className="edit">
            <p className="answer">{picked.title}</p>
            <div className="key-pair">
              {picked.requesterId && (
                <button type="button" className="key" onClick={() => void handleBanUser(picked.requesterId, picked.requesterName)}>
                  {`停權 ${BAN_MINUTES} 分`}
                </button>
              )}
              <button type="button" className="key cat-exam" onClick={() => void handleDelete(picked)}>
                {'刪掉'}
              </button>
            </div>
          </div>
        </Sheet>
      )}
    </main>
  );
}
