'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { PageHead } from '../../../components/PageHead';
import { Icon } from '../../../components/Icon';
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
  const [notice, setNotice] = useState<string | null>(null);
  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((cur) => (cur === msg ? null : cur)), 3500);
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
      showNotice(err instanceof ApiError ? err.message : '載入管理資料失敗');
    }
  }, [app]);

  useEffect(() => {
    void loadAll();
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
      showNotice('已儲存點歌設定');
    } catch (err) {
      showNotice(err instanceof ApiError ? err.message : '儲存失敗');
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
      showNotice('已新增違禁詞');
    } catch (err) {
      showNotice(err instanceof ApiError ? err.message : '新增失敗');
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
      showNotice(err instanceof ApiError ? err.message : '移除失敗');
    }
  };

  const handleBanUser = async (userId: string, displayName: string) => {
    try {
      const res = await api<{ success: true; data: MusicBannedUser[] }>('/api/music/admin/ban', {
        method: 'POST',
        body: { userId, displayName, minutes: 10 },
      });
      setBannedUsers(res.data);
      showNotice(`已停權「${displayName || userId}」10 分鐘`);
    } catch (err) {
      showNotice(err instanceof ApiError ? err.message : '停權失敗');
    }
  };

  const handleUnban = async (userId: string) => {
    try {
      const res = await api<{ success: true; data: MusicBannedUser[] }>('/api/music/admin/unban', {
        method: 'POST',
        body: { userId },
      });
      setBannedUsers(res.data);
      showNotice('已解除停權');
    } catch (err) {
      showNotice(err instanceof ApiError ? err.message : '解除失敗');
    }
  };

  if (!app.isAdmin) {
    return (
      <main className="page">
        <div className="page-inner music-shell">
          <PageHead title="點歌管理" sub="僅限管理員操作" />
          <section className="card">
            <p className="music-sub" style={{ marginBottom: 12 }}>
              請先登入管理員帳號；若只要在班級電腦切歌、插播與排序，可直接前往播放頁輸入講台限時金鑰。
            </p>
            <div style={{ display: 'flex', gap: 8 }}>
              <Link href="/music/play/" className="button primary small">
                <Icon name="play" />
                <span>前往播放頁</span>
              </Link>
              <Link href="/music/" className="button small">
                返回點歌頁
              </Link>
            </div>
          </section>
        </div>
      </main>
    );
  }

  return (
    <main className="page">
      <div className="page-inner music-shell">
        <PageHead
          title="點歌管理"
          sub="設定、違禁詞與停權名單"
          actions={
            <>
              <Link href="/music/play/" className="button small">
                <Icon name="play" />
                <span>播放頁</span>
              </Link>
              <Link href="/music/" className="button small">
                <Icon name="music" />
                <span>點歌頁</span>
              </Link>
            </>
          }
        />

        {notice && (
          <div className="card" role="status" style={{ padding: '10px 14px', fontSize: '0.88rem' }}>
            {notice}
          </div>
        )}

        <section className="card">
          <strong style={{ display: 'block', marginBottom: 12 }}>播放與投票設定</strong>
          <form className="music-input-row" onSubmit={handleSaveSettings}>
            <label className="music-sub">
              切歌門檻（票）
              <input
                type="number"
                className="input"
                style={{ width: 90, marginLeft: 6 }}
                min={1}
                max={30}
                value={settings.skipThreshold}
                onChange={(e) =>
                  setSettings((s) => ({ ...s, skipThreshold: Number(e.target.value) || 1 }))
                }
              />
            </label>
            <label className="music-sub">
              投票有效（秒）
              <input
                type="number"
                className="input"
                style={{ width: 96, marginLeft: 6 }}
                min={15}
                max={300}
                value={settings.voteTimeoutSec}
                onChange={(e) =>
                  setSettings((s) => ({ ...s, voteTimeoutSec: Number(e.target.value) || 60 }))
                }
              />
            </label>
            <label className="music-sub">
              預設音量（%）
              <input
                type="number"
                className="input"
                style={{ width: 90, marginLeft: 6 }}
                min={0}
                max={100}
                value={settings.volume}
                onChange={(e) =>
                  setSettings((s) => ({ ...s, volume: Math.min(100, Math.max(0, Number(e.target.value) || 0)) }))
                }
              />
            </label>
            <button type="submit" className="button primary small" disabled={saving}>
              {saving ? '儲存中…' : '儲存設定'}
            </button>
          </form>
        </section>

        <div className="music-player-grid">
          <section className="card">
            <strong style={{ display: 'block', marginBottom: 10 }}>違禁詞清單</strong>
            <form className="music-input-row" onSubmit={handleAddWord} style={{ marginBottom: 12 }}>
              <input
                type="text"
                className="input"
                value={newWord}
                onChange={(e) => setNewWord(e.target.value)}
                placeholder="輸入要封鎖的歌名關鍵字"
                maxLength={40}
              />
              <button type="submit" className="button small primary" disabled={!newWord.trim()}>
                新增
              </button>
            </form>
            {bannedWords.length === 0 ? (
              <p className="music-sub">目前沒有設定違禁詞。</p>
            ) : (
              <div className="music-chip-list">
                {bannedWords.map((w) => (
                  <span key={w} className="music-chip">
                    <span>{w}</span>
                    <button
                      type="button"
                      style={{ border: 0, background: 'transparent', cursor: 'pointer', padding: 0 }}
                      onClick={() => void handleRemoveWord(w)}
                      aria-label={`移除 ${w}`}
                    >
                      ✕
                    </button>
                  </span>
                ))}
              </div>
            )}
          </section>

          <section className="card">
            <strong style={{ display: 'block', marginBottom: 10 }}>停權名單</strong>
            {bannedUsers.length === 0 ? (
              <p className="music-sub">目前沒有停權中的使用者。</p>
            ) : (
              <div className="music-list">
                {bannedUsers.map((u) => {
                  const minsLeft = Math.max(1, Math.ceil((u.bannedUntil - Date.now()) / 60_000));
                  return (
                    <div key={u.userId} className="music-row">
                      <div className="music-meta" style={{ flex: 1 }}>
                        <p className="music-title">{u.displayName}</p>
                        <p className="music-sub">剩餘約 {minsLeft} 分鐘</p>
                      </div>
                      <button
                        type="button"
                        className="button small"
                        onClick={() => void handleUnban(u.userId)}
                      >
                        解除
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        <section className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <strong>目前排隊佇列（{queue.length}）</strong>
            <button type="button" className="button small" onClick={() => void loadAll()}>
              重新整理
            </button>
          </div>
          {queue.length === 0 ? (
            <p className="music-sub">目前沒有歌曲。</p>
          ) : (
            <div className="music-list">
              {queue.map((item, idx) => (
                <div key={item.id} className="music-row">
                  <span className="music-rank">{idx === 0 ? '▶' : idx}</span>
                  <div className="music-meta" style={{ flex: 1 }}>
                    <p className="music-title">{item.title}</p>
                    <p className="music-sub">點歌人：{item.requesterName || '同學'}</p>
                  </div>
                  <div className="music-row-actions">
                    {item.requesterId && (
                      <button
                        type="button"
                        className="button small"
                        onClick={() => void handleBanUser(item.requesterId, item.requesterName)}
                      >
                        停權 10 分
                      </button>
                    )}
                    <button
                      type="button"
                      className="button small"
                      onClick={async () => {
                        await api(`/api/music/admin/queue/${item.id}`, { method: 'DELETE' });
                        void loadAll();
                      }}
                    >
                      刪除
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
