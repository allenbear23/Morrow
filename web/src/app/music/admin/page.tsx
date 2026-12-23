'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Note } from '../../../components/Confirm';
import { Icon } from '../../../components/Icon';
import { PageHead } from '../../../components/PageHead';
import { api, ApiError } from '../../../lib/api';
import { useApp } from '../../../lib/store';
import type { MusicBannedUser, MusicQueueItem, MusicSettings } from '../../../../../shared/contracts';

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
        api<{ success: true; data: { settings: MusicSettings; queue?: MusicQueueItem[] } }>(
          '/api/music/state'
        ),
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
      showNote('已儲存點歌設定', true);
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
      showNote('已新增違禁詞', true);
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
    try {
      const res = await api<{ success: true; data: MusicBannedUser[] }>('/api/music/admin/ban', {
        method: 'POST',
        body: { userId, displayName, minutes: 10 },
      });
      setBannedUsers(res.data);
      showNote(`已停權「${displayName || userId}」10 分鐘`, true);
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
      showNote('已解除停權', true);
    } catch (err) {
      showNote(err instanceof ApiError ? err.message : '解除失敗', false);
    }
  };

  if (!app.isAdmin) {
    return (
      <main>
        <PageHead title="點歌管理" sub="僅限班級管理員操作" />
        <div className="page-body">
          <section className="signin-gate glass">
            <span className="signin-gate-icon" aria-hidden="true">
              <Icon name="lock" />
            </span>
            <h2 className="section-title">{'需要管理員權限'}</h2>
            <p className="hint">
              {app.user
                ? '目前帳號不是管理員。若只要在教室電腦控播，可前往大螢幕播放頁輸入限時金鑰。'
                : '請先用管理員帳號登入；若只要在教室電腦控播，可前往大螢幕播放頁輸入限時金鑰。'}
            </p>
            <div className="button-row" style={{ justifyContent: 'center' }}>
              {!app.user && (
                <button type="button" className="button primary" onClick={app.login}>
                  {'用 LINE 登入'}
                </button>
              )}
              <Link href="/music/play/" className={app.user ? 'button primary' : 'button'}>
                <Icon name="monitor" />
                <span>{'大螢幕播放'}</span>
              </Link>
              {app.user && (
                <Link href="/music/" className="button">
                  {'返回點歌頁'}
                </Link>
              )}
            </div>
          </section>
        </div>
      </main>
    );
  }

  return (
    <main>
      <PageHead
        title="點歌管理"
        sub="播放設定、違禁詞與停權名單"
        actions={
          <>
            <Link href="/music/play/" className="pill-link glass">
              <Icon name="monitor" />
              <span>{'大螢幕播放'}</span>
            </Link>
            <Link href="/music/" className="pill-link glass">
              <Icon name="music" />
              <span>{'點歌頁'}</span>
            </Link>
          </>
        }
      />

      <div className="page-body">
        <Note note={note} />

        <section className="panel glass">
          <div className="panel-head">
            <h2>{'播放與投票設定'}</h2>
          </div>
          <form className="admin-form" onSubmit={handleSaveSettings}>
            <div className="music-settings-grid">
              <label className="field">
                <span className="field-label">{'切歌門檻（票）'}</span>
                <input
                  type="number"
                  className="input"
                  min={1}
                  max={30}
                  value={settings.skipThreshold}
                  onChange={(e) =>
                    setSettings((s) => ({ ...s, skipThreshold: Number(e.target.value) || 1 }))
                  }
                />
              </label>
              <label className="field">
                <span className="field-label">{'投票有效時間（秒）'}</span>
                <input
                  type="number"
                  className="input"
                  min={15}
                  max={300}
                  value={settings.voteTimeoutSec}
                  onChange={(e) =>
                    setSettings((s) => ({ ...s, voteTimeoutSec: Number(e.target.value) || 60 }))
                  }
                />
              </label>
              <label className="field">
                <span className="field-label">{'預設音量（%）'}</span>
                <input
                  type="number"
                  className="input"
                  min={0}
                  max={100}
                  value={settings.volume}
                  onChange={(e) =>
                    setSettings((s) => ({
                      ...s,
                      volume: Math.min(100, Math.max(0, Number(e.target.value) || 0)),
                    }))
                  }
                />
              </label>
            </div>
            <div>
              <button type="submit" className="button primary" disabled={saving}>
                {saving ? '儲存中…' : '儲存設定'}
              </button>
            </div>
          </form>
        </section>

        <div className="music-admin-grid">
          <section className="panel glass">
            <div className="panel-head">
              <h2>{'違禁詞清單'}</h2>
              <span className="badge tone-muted">{`${bannedWords.length} 筆`}</span>
            </div>
            <form className="inline-form" onSubmit={handleAddWord}>
              <input
                type="text"
                className="input"
                value={newWord}
                onChange={(e) => setNewWord(e.target.value)}
                placeholder="輸入要封鎖的歌名關鍵字…"
                maxLength={40}
              />
              <button type="submit" className="button primary small-button" disabled={!newWord.trim()}>
                {'新增'}
              </button>
            </form>
            {bannedWords.length === 0 ? (
              <p className="empty">{'目前沒有設定違禁詞。'}</p>
            ) : (
              <div className="music-chip-list">
                {bannedWords.map((w) => (
                  <span key={w} className="music-word-pill">
                    <span>{w}</span>
                    <button
                      type="button"
                      className="music-word-remove"
                      onClick={() => void handleRemoveWord(w)}
                      aria-label={`移除 ${w}`}
                    >
                      <Icon name="close" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </section>

          <section className="panel glass">
            <div className="panel-head">
              <h2>{'停權名單'}</h2>
              <span className={`badge ${bannedUsers.length > 0 ? 'tone-warn' : 'tone-muted'}`}>
                {`${bannedUsers.length} 人`}
              </span>
            </div>
            {bannedUsers.length === 0 ? (
              <p className="empty">{'目前沒有停權中的使用者。'}</p>
            ) : (
              <ul className="rows" style={{ padding: 0 }}>
                {bannedUsers.map((u) => {
                  const minsLeft = Math.max(1, Math.ceil((u.bannedUntil - Date.now()) / 60_000));
                  return (
                    <li key={u.userId}>
                      <div className="row">
                        <div className="row-main">
                          <span className="row-title">{u.displayName}</span>
                          <span className="row-sub">{`剩餘約 ${minsLeft} 分鐘`}</span>
                        </div>
                        <button
                          type="button"
                          className="button small-button"
                          onClick={() => void handleUnban(u.userId)}
                        >
                          {'解除'}
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>

        <section className="panel glass">
          <div className="panel-head">
            <h2>{`目前排隊佇列（${queue.length}）`}</h2>
            <button type="button" className="button small-button" onClick={() => void loadAll()}>
              <Icon name="refresh" />
              <span>{'重新整理'}</span>
            </button>
          </div>
          {queue.length === 0 ? (
            <p className="empty">{'目前沒有歌曲。'}</p>
          ) : (
            <ul className="rows" style={{ padding: 0 }}>
              {queue.map((item, idx) => (
                <li key={item.id}>
                  <div className="row">
                    <span className={`board-rank${idx === 0 ? ' top' : ''}`}>
                      {idx === 0 ? '▶' : idx}
                    </span>
                    <img
                      src={item.thumbnail}
                      alt=""
                      className="music-thumb-sm"
                      loading="lazy"
                      decoding="async"
                    />
                    <div className="row-main">
                      <span className="row-title music-track-title">{item.title}</span>
                      <span className="row-sub">{`點歌人：${item.requesterName || '同學'}`}</span>
                    </div>
                    <div className="slides-sub-actions">
                      {item.requesterId && (
                        <button
                          type="button"
                          className="button small-button"
                          onClick={() => void handleBanUser(item.requesterId, item.requesterName)}
                        >
                          {'停權 10 分'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="button danger small-button"
                        onClick={async () => {
                          await api(`/api/music/admin/queue/${item.id}`, { method: 'DELETE' });
                          void loadAll();
                        }}
                      >
                        {'刪除'}
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}
