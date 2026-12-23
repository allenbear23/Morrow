'use client';

import type {
  ListGroupsResponse,
  ListUsersResponse,
  SecondaryBotGroup,
  SecondaryBotGroupsResponse,
  SecondaryBotLogoutResponse,
  SecondaryBotQrResponse,
  SecondaryBotQrState,
  SecondaryBotSendRequest,
  SecondaryBotSendResponse,
  SecondaryBotSettingsPatch,
  SecondaryBotStatusResponse,
  SecondaryBotTriggerResponse,
  SettingsPayload,
  UserRecord,
} from '@shared/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { Note, useConfirm } from '../Confirm';
import { Icon } from '../Icon';
import { Sheet } from '../Sheet';
import { Panel } from './Panel';

type BotStatus = SecondaryBotStatusResponse['data'];

const STATUS_LABEL: Record<BotStatus['status'], { text: string; tone: string }> = {
  connected: { text: '已連線', tone: 'ok' },
  disconnected: { text: '未連線', tone: 'warn' },
  waking: { text: '喚醒中…', tone: 'warn' },
  disabled: { text: '未啟用', tone: 'muted' },
  not_configured: { text: '尚未設定橋接', tone: 'warn' },
};

const POLL_MS = 2000;
const WAKING_RETRY_MS = 4000;
const WAKING_MAX_RETRIES = 15;
const LINE_USER_ID = /^U[0-9a-f]{32}$/i;
const DEFAULT_MENTION_MESSAGE =
  '【系統測試】這是一則由副帳號發送的 @ 標記測試訊息，收到請確認藍字標註是否正常。';

type SettingsForm = {
  enabled: boolean;
  targetGroupId: string;
  bridgeUrl: string;
};

/** 副帳號模組：透過外部橋接服務操作第二個 LINE 帳號。 */
export function SecondaryBotTab() {
  const [status, setStatus] = useState<BotStatus | null>(null);
  const [form, setForm] = useState<SettingsForm | null>(null);
  const [hasBridgeToken, setHasBridgeToken] = useState(false);
  const [loadedBridgeUrl, setLoadedBridgeUrl] = useState('');
  const [bridgeGroups, setBridgeGroups] = useState<SecondaryBotGroup[]>([]);
  const [officialGroups, setOfficialGroups] = useState<ListGroupsResponse['data']>([]);
  const [error, setError] = useState('');
  const [wakeRetryExhausted, setWakeRetryExhausted] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [saveNote, setSaveNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyAction, setBusyAction] = useState<'' | 'trigger' | 'logout'>('');
  const [qrOpen, setQrOpen] = useState(false);
  const [mentionOpen, setMentionOpen] = useState(false);
  const { confirm, sheet } = useConfirm();

  const wakeTimer = useRef<number | null>(null);
  const wakeAttempts = useRef(0);
  const statusSeq = useRef(0);
  const mounted = useRef(true);
  const loadStatusRef = useRef<
    ((options?: { auto?: boolean }) => Promise<BotStatus | null>) | null
  >(null);

  const clearWakeTimer = useCallback(() => {
    if (wakeTimer.current !== null) {
      window.clearTimeout(wakeTimer.current);
      wakeTimer.current = null;
    }
  }, []);

  const loadStatus = useCallback(
    async (options?: { auto?: boolean }): Promise<BotStatus | null> => {
      const auto = options?.auto === true;
      clearWakeTimer();
      if (!auto) {
        wakeAttempts.current = 0;
        setWakeRetryExhausted(false);
      }
      const seq = ++statusSeq.current;
      setError('');
      try {
        const r = await api<SecondaryBotStatusResponse>('/api/secondary-bot/status');
        if (!mounted.current || seq !== statusSeq.current) return null;
        setStatus(r.data);
        if (r.data.connected) {
          const groups = await api<SecondaryBotGroupsResponse>('/api/secondary-bot/groups').catch(() => null);
          if (!mounted.current || seq !== statusSeq.current) return null;
          if (groups) setBridgeGroups(groups.data);
        }
        if (r.data.status === 'waking') {
          clearWakeTimer();
          if (wakeAttempts.current < WAKING_MAX_RETRIES) {
            wakeAttempts.current += 1;
            setWakeRetryExhausted(false);
            wakeTimer.current = window.setTimeout(() => {
              wakeTimer.current = null;
              void loadStatusRef.current?.({ auto: true });
            }, WAKING_RETRY_MS);
          } else {
            setWakeRetryExhausted(true);
          }
        } else {
          clearWakeTimer();
          wakeAttempts.current = 0;
          setWakeRetryExhausted(false);
        }
        return r.data;
      } catch (e) {
        if (!mounted.current || seq !== statusSeq.current) return null;
        wakeAttempts.current = 0;
        setWakeRetryExhausted(false);
        setError((e as Error).message);
        return null;
      }
    },
    [clearWakeTimer]
  );

  useEffect(() => {
    loadStatusRef.current = loadStatus;
  }, [loadStatus]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearWakeTimer();
    };
  }, [clearWakeTimer]);

  const loadSettings = useCallback(async () => {
    try {
      const r = await api<{ data: SettingsPayload }>('/api/settings');
      setForm({
        enabled: r.data.secondary_bot_enabled,
        targetGroupId: r.data.secondary_bot_target,
        bridgeUrl: r.data.secondary_bot_url,
      });
      setLoadedBridgeUrl(r.data.secondary_bot_url ?? '');
      setHasBridgeToken(r.data.has_secondary_bot_token);
    } catch (e) {
      setSaveNote({ ok: false, text: `讀不到副帳號設定：${(e as Error).message}` });
    }
    const groups = await api<ListGroupsResponse>('/api/groups').catch(() => null);
    if (groups) setOfficialGroups(groups.data);
  }, []);

  useEffect(() => {
    void loadSettings();
    void loadStatus();
  }, [loadSettings, loadStatus]);

  const refresh = useCallback(async () => {
    setNote(null);
    await loadStatus();
  }, [loadStatus]);

  const save = async () => {
    if (!form) return;
    setSaving(true);
    setSaveNote(null);
    try {
      const bridgeUrl = form.bridgeUrl.trim();
      const payload: SecondaryBotSettingsPatch = {
        enabled: form.enabled,
        targetGroupId: form.targetGroupId.trim() ? form.targetGroupId.trim() : null,
      };
      // The bridge URL may be locked by the Worker env var SECONDARY_BOT_URL;
      // omit it when unchanged so unrelated settings still save.
      if (bridgeUrl !== loadedBridgeUrl.trim()) {
        payload.bridgeUrl = bridgeUrl ? bridgeUrl : null;
      }
      await api('/api/secondary-bot/settings', { method: 'PATCH', body: payload });
      setLoadedBridgeUrl(bridgeUrl);
      setSaveNote({ ok: true, text: '副帳號設定已儲存。' });
      await loadStatus();
    } catch (e) {
      setSaveNote({ ok: false, text: `沒有儲存：${(e as Error).message}` });
    } finally {
      setSaving(false);
    }
  };

  const badge = status ? STATUS_LABEL[status.status] : { text: '查詢中…', tone: 'muted' };
  const ready = Boolean(status?.connected);
  const groupOptions =
    bridgeGroups.length > 0
      ? bridgeGroups.map((g) => ({ id: g.id, name: g.name }))
      : officialGroups.map((g) => ({ id: g.group_id, name: g.group_name || g.group_id }));
  const groupNameOf = (id: string) => groupOptions.find((g) => g.id === id)?.name ?? id;

  const trigger = async () => {
    const target = status?.targetGroupId ?? form?.targetGroupId ?? '';
    const ok = await confirm(
      '用副帳號發課表指令？',
      target
        ? `會在群組「${groupNameOf(target)}」發送課表指令，並在幾秒後自動收回。`
        : '會在設定的推播群組發送課表指令，並在幾秒後自動收回。',
      '發送'
    );
    if (!ok) return;
    setBusyAction('trigger');
    setNote(null);
    try {
      const r = await api<SecondaryBotTriggerResponse>('/api/secondary-bot/trigger', {
        method: 'POST',
        body: { force: true },
      });
      setNote({ ok: true, text: r.message || '已由副帳號發送課表指令。' });
      await loadStatus();
    } catch (e) {
      setNote({ ok: false, text: `沒有發送：${(e as Error).message}` });
    } finally {
      setBusyAction('');
    }
  };

  const logout = async () => {
    const ok = await confirm(
      '登出副帳號？',
      '會清除橋接服務保存的登入資料，之後要重新掃碼才能使用。',
      '登出',
      true
    );
    if (!ok) return;
    setBusyAction('logout');
    setNote(null);
    try {
      const r = await api<SecondaryBotLogoutResponse>('/api/secondary-bot/logout', { method: 'POST' });
      setNote({ ok: true, text: r.message || '副帳號已登出。' });
      setBridgeGroups([]);
      await loadStatus();
    } catch (e) {
      setNote({ ok: false, text: `沒有登出：${(e as Error).message}` });
    } finally {
      setBusyAction('');
    }
  };

  return (
    <>
      <Panel
        title="副帳號模組"
        note="副帳號由外部橋接服務操作；Cloudflare Worker 只透過加密權杖呼叫橋接服務，不會執行 LINE 輪詢或掃碼登入。"
        actions={
          <span className={`badge tone-${badge.tone}`}>{badge.text}</span>
        }
      >
        {error ? (
          <p className="inline-error" role="alert">
            <span>{error}</span>
            <button type="button" className="link-button" onClick={() => void refresh()}>
              <Icon name="refresh" /> {'重新整理'}
            </button>
          </p>
        ) : !status ? (
          <p className="hint">{'正在查詢副帳號狀態…'}</p>
        ) : (
          <div className="reserved-card">
            <div className="reserved-kv">
              <span>{'連線狀態'}</span>
              <span className={`badge tone-${badge.tone}`}>{badge.text}</span>
            </div>
            <div className="reserved-kv">
              <span>{'登入帳號'}</span>
              <span>{status.user?.displayName || '尚未登入'}</span>
            </div>
            <div className="reserved-kv">
              <span>{'登入階段'}</span>
              <span>{status.loginStatus || '—'}</span>
            </div>
            <div className="reserved-kv">
              <span>{'裝置設定'}</span>
              <span>{status.deviceProfile || '—'}</span>
            </div>
            <div className="reserved-kv">
              <span>{'推播目標群組'}</span>
              <span>{status.targetGroupId ? groupNameOf(status.targetGroupId) : '跟隨主推播群組'}</span>
            </div>
            <div className="reserved-kv">
              <span>{'橋接網址'}</span>
              <span>
                {status.bridgeUrlConfigured
                  ? status.bridgeUrlEnvLocked
                    ? '已設定（環境變數鎖定）'
                    : '已設定'
                  : '尚未設定'}
              </span>
            </div>
            <div className="reserved-kv">
              <span>{'橋接權杖'}</span>
              <span>{status.tokenConfigured ? '已設定' : '尚未設定'}</span>
            </div>
            {status.lastError && (
              <p className="inline-error" role="alert">
                {status.lastError}
              </p>
            )}
            <p className="hint" style={{ marginTop: 4 }}>
              {status.message}
            </p>
            {status.status === 'waking' && (
              <p className="hint" style={{ marginTop: 4 }}>
                {wakeRetryExhausted
                  ? '免費方案休眠後會自動喚醒（約 1 分鐘），請稍後再按「重新整理」。'
                  : '免費方案休眠後會自動喚醒（約 1 分鐘），正在自動重試…'}
              </p>
            )}
          </div>
        )}

        <div className="button-row">
          <button
            type="button"
            className="button"
            onClick={() => void refresh()}
            disabled={!status}
          >
            <Icon name="refresh" /> {'重新整理'}
          </button>
          <button type="button" className="button" onClick={() => setQrOpen(true)}>
            {'掃碼登入'}
          </button>
          <button
            type="button"
            className="button"
            onClick={() => void trigger()}
            disabled={!ready || busyAction === 'trigger'}
          >
            {busyAction === 'trigger' ? '發送中…' : '測試發課表'}
          </button>
          <button
            type="button"
            className="button"
            onClick={() => setMentionOpen(true)}
            disabled={!ready}
          >
            {'測試 @標記'}
          </button>
          <button
            type="button"
            className="button danger"
            onClick={() => void logout()}
            disabled={!ready || busyAction === 'logout'}
          >
            {busyAction === 'logout' ? '登出中…' : '登出'}
          </button>
        </div>
        <Note note={note} />
      </Panel>

      <Panel title="副帳號設定" note="修改後請儲存。橋接權杖只能以環境變數設定，不會顯示或儲存在資料庫。">
        {!form ? (
          <p className="hint">{'載入中…'}</p>
        ) : (
          <form
            className="admin-form"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <div className="field-pair">
              <label className="field">
                <span className="field-label">{'副帳號功能'}</span>
                <select
                  className="input"
                  value={form.enabled ? '1' : '0'}
                  onChange={(e) => setForm({ ...form, enabled: e.target.value === '1' })}
                >
                  <option value="1">{'開啟'}</option>
                  <option value="0">{'關閉'}</option>
                </select>
              </label>
              <label className="field">
                <span className="field-label">{'推播目標群組'}</span>
                <select
                  className="input"
                  value={form.targetGroupId}
                  onChange={(e) => setForm({ ...form, targetGroupId: e.target.value })}
                >
                  <option value="">{'跟隨主推播群組'}</option>
                  {groupOptions.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                  {form.targetGroupId && !groupOptions.some((g) => g.id === form.targetGroupId) && (
                    <option value={form.targetGroupId}>{form.targetGroupId}</option>
                  )}
                </select>
              </label>
            </div>

            <label className="field">
              <span className="field-label">{'橋接服務網址'}</span>
              <input
                className="input"
                type="url"
                inputMode="url"
                placeholder="https://your-secondary-bridge.example.com"
                value={form.bridgeUrl}
                disabled={status?.bridgeUrlEnvLocked === true}
                onChange={(e) => setForm({ ...form, bridgeUrl: e.target.value })}
              />
              <span className="hint">
                {status?.bridgeUrlEnvLocked === true
                  ? '已由環境變數 SECONDARY_BOT_URL 鎖定，無法在後台修改。'
                  : '留空時改用環境變數 SECONDARY_BOT_URL。網址需為不含帳密的公開 https:// 位址。'}
              </span>
            </label>

            <div className="reserved-kv">
              <span>{'橋接權杖狀態'}</span>
              <span className={`badge tone-${hasBridgeToken ? 'ok' : 'warn'}`}>
                {hasBridgeToken ? '已由環境變數設定' : '尚未設定 SECONDARY_BOT_TOKEN'}
              </span>
            </div>

            <button type="submit" className="button primary wide" disabled={saving}>
              {saving ? '儲存中…' : '儲存副帳號設定'}
            </button>
            <Note note={saveNote} />
          </form>
        )}
      </Panel>

      {qrOpen && (
        <QrSheet
          onClose={() => {
            setQrOpen(false);
            void loadStatus();
          }}
        />
      )}
      {mentionOpen && status && (
        <MentionSheet
          defaultTarget={status.targetGroupId ?? form?.targetGroupId ?? ''}
          groupOptions={groupOptions}
          onClose={() => {
            setMentionOpen(false);
            void loadStatus();
          }}
        />
      )}
      {sheet}
    </>
  );
}

function emptyQrState(status: SecondaryBotQrState['status'], error: string | null = null): SecondaryBotQrState {
  return { status, url: null, qrDataUrl: null, pin: null, error, user: null, deviceProfile: null };
}

function isQrPolling(status: SecondaryBotQrState['status']): boolean {
  return (
    status === 'idle' ||
    status === 'initializing' ||
    status === 'waiting_scan' ||
    status === 'waiting_pin'
  );
}

function QrSheet({ onClose }: { onClose: () => void }) {
  const [qr, setQr] = useState<SecondaryBotQrState>(() => emptyQrState('initializing'));
  const qrRef = useRef(qr);
  const generation = useRef(0);
  const requestInFlight = useRef(false);
  const pollInFlight = useRef(false);
  const mounted = useRef(true);

  const applyQr = useCallback((next: SecondaryBotQrState) => {
    qrRef.current = next;
    setQr(next);
  }, []);

  const request = useCallback(
    async (force = false) => {
      const gen = ++generation.current;
      requestInFlight.current = true;
      applyQr(emptyQrState('initializing'));
      try {
        const r = await api<SecondaryBotQrResponse>(
          `/api/secondary-bot/login-qr${force ? '?force=1' : ''}`,
          { method: 'POST' }
        );
        if (!mounted.current || gen !== generation.current) return;
        applyQr(r.data);
      } catch (e) {
        if (!mounted.current || gen !== generation.current) return;
        applyQr(emptyQrState('error', (e as Error).message));
      } finally {
        if (gen === generation.current) requestInFlight.current = false;
      }
    },
    [applyQr]
  );

  useEffect(() => {
    mounted.current = true;
    void request();
    return () => {
      mounted.current = false;
    };
  }, [request]);

  const polling = isQrPolling(qr.status);

  useEffect(() => {
    if (!polling) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      if (cancelled || pollInFlight.current || requestInFlight.current) return;
      if (!isQrPolling(qrRef.current.status)) return;
      const gen = generation.current;
      pollInFlight.current = true;
      api<SecondaryBotQrResponse>('/api/secondary-bot/poll-status')
        .then((r) => {
          if (cancelled || !mounted.current || gen !== generation.current) return;
          if (!isQrPolling(qrRef.current.status)) return;
          applyQr(r.data);
        })
        .catch(() => {
          // Transient poll failures (network blip, Worker 5xx, waking bridge)
          // keep the current QR state and polling alive so the login can still
          // recover; a terminal app error arrives as a status:'error' payload.
          // The next successful poll (or the bridge's own error payload) decides.
        })
        .finally(() => {
          pollInFlight.current = false;
        });
    }, POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [polling, applyQr]);

  const waiting = qr.status === 'waiting_scan' || qr.status === 'waiting_pin';
  const who = qr.user?.displayName;

  return (
    <Sheet title="副帳號掃碼登入" onClose={onClose}>
      {(qr.status === 'initializing' || qr.status === 'idle') && (
        <p className="sheet-sub">{'正在產生登入碼…'}</p>
      )}
      {qr.status === 'logged_in' && (
        <p className="done-note">{who ? `已登入：${who}` : '登入完成。'}</p>
      )}
      {waiting && (
        <div className="qr">
          <p className="sheet-sub">
            {qr.status === 'waiting_pin'
              ? '請在手機上輸入下方驗證碼完成登入。'
              : '請用副帳號的 LINE 掃描這個 QR Code。'}
          </p>
          {qr.qrDataUrl && (
            <img src={qr.qrDataUrl} alt="LINE 登入 QR Code" width={220} height={220} />
          )}
          {qr.url && (
            <a className="button" href={qr.url} target="_blank" rel="noopener noreferrer">
              {'在手機上直接開啟'}
            </a>
          )}
          {qr.pin && (
            <p className="qr-pin">
              {'手機上要輸入的碼：'}
              <strong>{qr.pin}</strong>
            </p>
          )}
        </div>
      )}
      {qr.status === 'error' && (
        <p className="inline-error" role="alert">
          {qr.error || '登入碼產生失敗，請再試一次。'}
        </p>
      )}
      <button type="button" className="button wide" onClick={() => void request(true)}>
        {'重新產生登入碼'}
      </button>
    </Sheet>
  );
}

function MentionSheet({
  defaultTarget,
  groupOptions,
  onClose,
}: {
  defaultTarget: string;
  groupOptions: Array<{ id: string; name: string }>;
  onClose: () => void;
}) {
  const [target, setTarget] = useState(defaultTarget || groupOptions[0]?.id || '');
  const [kind, setKind] = useState<'all' | 'student' | 'custom'>('all');
  const [users, setUsers] = useState<UserRecord[]>([]);
  const [student, setStudent] = useState('');
  const [mid, setMid] = useState('');
  const [name, setName] = useState('');
  const [message, setMessage] = useState(DEFAULT_MENTION_MESSAGE);
  const [unsend, setUnsend] = useState('0');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    api<ListUsersResponse>('/api/users')
      .then((r) =>
        setUsers(
          [...r.data].sort((a, b) => (a.seat_number ?? 999) - (b.seat_number ?? 999))
        )
      )
      .catch(() => undefined);
  }, []);

  const chosen = users.find((u) => u.user_id === student);
  const targetName = groupOptions.find((g) => g.id === target)?.name || target;

  const send = async () => {
    if (!target.trim()) {
      setNote({ ok: false, text: '請先選擇要發送的群組。' });
      return;
    }
    const body: SecondaryBotSendRequest = {
      target: target.trim(),
      message: message.trim(),
      unsendAfterMs: Number(unsend),
    };
    if (kind === 'all') {
      body.mentionType = 'all';
    } else if (kind === 'student') {
      if (!chosen) {
        setNote({ ok: false, text: '請選一位學生。' });
        return;
      }
      body.mentionType = 'user';
      body.mentionMid = chosen.user_id;
      body.mentionName = chosen.display_name || '同學';
    } else {
      if (!mid.trim().startsWith('U')) {
        setNote({ ok: false, text: 'LINE User ID 要以 U 開頭。' });
        return;
      }
      body.mentionType = 'user';
      body.mentionMid = mid.trim();
      body.mentionName = name.trim() || '同學';
    }

    setBusy(true);
    setNote(null);
    try {
      const r = await api<SecondaryBotSendResponse>('/api/secondary-bot/send', {
        method: 'POST',
        body,
      });
      setNote({
        ok: true,
        text: `已發送到「${targetName}」${
          Number(unsend) > 0 ? `，${Number(unsend) / 1000} 秒後收回` : ''
        }。${r.data.messageId ? `訊息編號 ${r.data.messageId}` : ''}`,
      });
    } catch (e) {
      setNote({ ok: false, text: `沒有發送：${(e as Error).message}` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet title="測試 @標記" onClose={onClose}>
      <form
        className="admin-form"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <p className="hint">{'這則訊息會真的發到群組，群組裡的人都看得到。'}</p>
        <label className="field">
          <span className="field-label">{'發到哪個群組'}</span>
          {groupOptions.length > 0 ? (
            <select
              className="input"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              required
            >
              <option value="">{'請選擇群組'}</option>
              {groupOptions.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
              {target && !groupOptions.some((g) => g.id === target) && (
                <option value={target}>{target}</option>
              )}
            </select>
          ) : (
            <input
              className="input"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              placeholder="群組 ID"
              required
            />
          )}
        </label>

        <div className="segmented" role="radiogroup" aria-label="標記誰">
          <button
            type="button"
            role="radio"
            aria-checked={kind === 'all'}
            onClick={() => setKind('all')}
          >
            {'全體'}
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={kind === 'student'}
            onClick={() => setKind('student')}
          >
            {'班上同學'}
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={kind === 'custom'}
            onClick={() => setKind('custom')}
          >
            {'自己輸入'}
          </button>
        </div>

        {kind === 'student' && (
          <label className="field">
            <span className="field-label">{'同學'}</span>
            <select
              className="input"
              value={student}
              onChange={(e) => setStudent(e.target.value)}
            >
              <option value="">{'請選擇'}</option>
              {users.map((u) => (
                <option key={u.user_id} value={u.user_id}>
                  {u.seat_number != null ? `${u.seat_number} 號 ` : ''}
                  {u.display_name || '未命名'}
                  {LINE_USER_ID.test(u.user_id) ? '' : '（只能文字標記）'}
                </option>
              ))}
            </select>
          </label>
        )}

        {kind === 'custom' && (
          <div className="field-pair">
            <label className="field">
              <span className="field-label">{'LINE User ID'}</span>
              <input
                className="input"
                value={mid}
                onChange={(e) => setMid(e.target.value)}
                placeholder="U 開頭的 33 碼"
              />
            </label>
            <label className="field">
              <span className="field-label">{'顯示名字'}</span>
              <input
                className="input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="同學"
              />
            </label>
          </div>
        )}

        <label className="field">
          <span className="field-label">{'訊息內容'}</span>
          <textarea
            className="input"
            rows={3}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            maxLength={2000}
            required
          />
        </label>

        <label className="field">
          <span className="field-label">{'發出後收回'}</span>
          <select className="input" value={unsend} onChange={(e) => setUnsend(e.target.value)}>
            <option value="0">{'不收回'}</option>
            <option value="3000">{'3 秒後'}</option>
            <option value="5000">{'5 秒後'}</option>
            <option value="10000">{'10 秒後'}</option>
          </select>
        </label>

        <button
          type="submit"
          className="button primary wide"
          disabled={busy || !target.trim()}
        >
          {busy ? '發送中…' : '發送'}
        </button>
        <Note note={note} />
      </form>
    </Sheet>
  );
}
