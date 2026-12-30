'use client';

import {
  buildAdminGroupOptions,
  resolveAdminGroupTarget,
} from '@shared/adminGroups';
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
import { InlineError } from '../Controls';
import { Facts, Group, SetRow, Switch } from '../Group';
import { Sheet } from '../Sheet';
import { ListSkeleton } from '../Skeleton';

type BotStatus = SecondaryBotStatusResponse['data'];

const STATUS_LABEL: Record<BotStatus['status'], string> = {
  connected: '連上了',
  disconnected: '沒連上',
  waking: '叫醒中…',
  disabled: '關著',
  not_configured: '還沒設定',
};

const DEVICE_PROFILE_LABEL: Record<string, string> = {
  android_secondary: 'Android 追加裝置',
  android_tablet: 'Android 追加裝置',
};

/** 將裝置 profile 代碼轉成易讀名稱；未知值原樣顯示。 */
function deviceProfileLabel(profile: string): string {
  return DEVICE_PROFILE_LABEL[profile.trim().toLowerCase()] ?? profile;
}

const POLL_MS = 2000;
const AUTO_REFRESH_MS = 30000;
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
  // True while the wake retry timer is scheduled or the retry-triggered status
  // request is in flight, so background refreshes don't duplicate the wake flow.
  const wakeRetryActive = useRef(false);
  const statusSeq = useRef(0);
  const autoRefreshInFlight = useRef(false);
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
        wakeRetryActive.current = false;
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
            wakeRetryActive.current = true;
            wakeTimer.current = window.setTimeout(() => {
              wakeTimer.current = null;
              // Keep wakeRetryActive true until this retry's result settles.
              void loadStatusRef.current?.({ auto: true });
            }, WAKING_RETRY_MS);
          } else {
            setWakeRetryExhausted(true);
            wakeRetryActive.current = false;
          }
        } else {
          clearWakeTimer();
          wakeAttempts.current = 0;
          setWakeRetryExhausted(false);
          wakeRetryActive.current = false;
        }
        return r.data;
      } catch (e) {
        if (!mounted.current || seq !== statusSeq.current) return null;
        wakeAttempts.current = 0;
        setWakeRetryExhausted(false);
        wakeRetryActive.current = false;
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

  // Refresh the group lists in the background so new groups show up in the
  // target picker without a manual reload. The wake flow drives its own timer,
  // so auto polling pauses only while that retry flow is actually active;
  // once retries are exhausted, background polling resumes.
  useEffect(() => {
    let cancelled = false;

    const refreshIfVisible = () => {
      if (cancelled || document.visibilityState !== 'visible') return;
      if (autoRefreshInFlight.current) return;
      if (wakeRetryActive.current) return;
      autoRefreshInFlight.current = true;
      void (async () => {
        try {
          await loadStatusRef.current?.({ auto: true });
          if (cancelled || !mounted.current) return;
          const groups = await api<ListGroupsResponse>('/api/groups').catch(() => null);
          if (groups && !cancelled && mounted.current) setOfficialGroups(groups.data);
        } catch {
          // Transient refresh failures keep the last known group lists.
        } finally {
          autoRefreshInFlight.current = false;
        }
      })();
    };

    const timer = window.setInterval(refreshIfVisible, AUTO_REFRESH_MS);
    document.addEventListener('visibilitychange', refreshIfVisible);
    window.addEventListener('focus', refreshIfVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshIfVisible);
      window.removeEventListener('focus', refreshIfVisible);
    };
  }, []);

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
      setSaveNote({ ok: true, text: '存好了。' });
      await loadStatus();
    } catch (e) {
      setSaveNote({ ok: false, text: `沒有儲存：${(e as Error).message}` });
    } finally {
      setSaving(false);
    }
  };

  const badge = status ? STATUS_LABEL[status.status] : '查詢中…';
  const ready = Boolean(status?.connected);
  const groupOptions = buildAdminGroupOptions(officialGroups, bridgeGroups);
  const groupNameOf = (id: string) =>
    resolveAdminGroupTarget(groupOptions, bridgeGroups, id).option?.name ?? id;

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
      <Group title="副帳號" tool={<span className={`tag${ready ? ' cat-bring' : ''}`}>{badge}</span>}>
        <div className="edit">
          {error && <InlineError message={error} onRetry={() => void refresh()} />}
          {!status ? (
            error ? null : <ListSkeleton rows={3} />
          ) : (
            <>
              <Facts
                rows={[
                  ['帳號', status.user?.displayName || '還沒登入'],
                  ['發到', status.targetGroupId ? groupNameOf(status.targetGroupId) : '跟推播一樣'],
                  status.loginStatus ? ['登入階段', status.loginStatus] : null,
                  status.deviceProfile ? ['裝置', deviceProfileLabel(status.deviceProfile)] : null,
                  ['橋接網址', status.bridgeUrlConfigured ? '設定好了' : '還沒設定'],
                  ['橋接權杖', status.tokenConfigured ? '設定好了' : '還沒設定'],
                ]}
              />
              {status.lastError && <InlineError message={status.lastError} />}
              {status.message && <p>{status.message}</p>}
              {status.status === 'waking' && (
                <p>{wakeRetryExhausted ? '大約要一分鐘，等等再按「重新整理」。' : '正在叫醒它，大約要一分鐘…'}</p>
              )}
            </>
          )}
          <p className="hint">
            {'固定使用 Android 追加裝置（ANDROIDSECONDARY），可與 LINE 電腦版同時登入；登入成功後請勿短時間內重複掃碼。'}
          </p>
          <div className="keys-by-two">
            <button type="button" className={`key${ready ? '' : ' is-main'}`} onClick={() => setQrOpen(true)}>
              {'掃碼登入'}
            </button>
            <button type="button" className="key" onClick={() => void refresh()} disabled={!status}>
              {'重新整理'}
            </button>
            <button type="button" className="key" onClick={() => void trigger()} disabled={!ready || busyAction === 'trigger'}>
              {busyAction === 'trigger' ? '發送中…' : '試發課表'}
            </button>
            <button type="button" className="key" onClick={() => setMentionOpen(true)} disabled={!ready}>
              {'試標人'}
            </button>
          </div>
          {ready && (
            <button type="button" className="key cat-exam is-big" onClick={() => void logout()} disabled={busyAction === 'logout'}>
              {busyAction === 'logout' ? '登出中…' : '登出副帳號'}
            </button>
          )}
          <Note note={note} />
        </div>
      </Group>

      <Group title="設定">
        {!form ? (
          saveNote ? <Note note={saveNote} /> : <ListSkeleton rows={3} />
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <SetRow name="開著">
              <Switch on={form.enabled} onChange={(on) => setForm({ ...form, enabled: on })} />
            </SetRow>
            <SetRow name="發到">
              <select className="input" value={form.targetGroupId} onChange={(e) => setForm({ ...form, targetGroupId: e.target.value })}>
                <option value="">{'跟推播一樣'}</option>
                {groupOptions.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
                {form.targetGroupId && !groupOptions.some((g) => g.id === form.targetGroupId) && (
                  <option value={form.targetGroupId}>{groupNameOf(form.targetGroupId)}</option>
                )}
              </select>
            </SetRow>
            {status !== null && !status.bridgeUrlEnvLocked && (
              <SetRow name="橋接網址">
                <input
                  className="input"
                  type="url"
                  inputMode="url"
                  placeholder="https://"
                  value={form.bridgeUrl}
                  onChange={(e) => setForm({ ...form, bridgeUrl: e.target.value })}
                />
              </SetRow>
            )}
            {!hasBridgeToken && <InlineError message="伺服器還沒有 SECONDARY_BOT_TOKEN。" />}
            <button type="submit" className={`key${ready ? ' is-main' : ''} is-big`} disabled={saving}>
              {saving ? '儲存中…' : '存好'}
            </button>
            <Note note={saveNote} />
          </form>
        )}
      </Group>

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
  const safeQrDataUrl =
    qr.qrDataUrl && /^data:image\/(?:png|webp);base64,[A-Za-z0-9+/=]+$/.test(qr.qrDataUrl) ? qr.qrDataUrl : null;
  const safeQrUrl =
    qr.url && /^(?:https:\/\/line\.me\/|line:\/\/)/i.test(qr.url) ? qr.url : null;

  return (
    <Sheet title="掃碼登入副帳號" onClose={onClose}>
      <div className="edit">
        {(qr.status === 'initializing' || qr.status === 'idle') && <p className="is-centred-text">{'正在產生登入碼…'}</p>}
        {qr.status === 'logged_in' && <p className="done-note">{who ? `登入好了：${who}` : '登入好了。'}</p>}
        {waiting && (
          <div className="login-code">
            <p>{qr.status === 'waiting_pin' ? '在手機上輸入這個碼。' : '用副帳號的 LINE 掃這個。'}</p>
            {safeQrDataUrl && <img src={safeQrDataUrl} alt="LINE 登入 QR Code" width={220} height={220} />}
            {qr.pin && <strong className="login-pin">{qr.pin}</strong>}
            {safeQrUrl && (
              <a className="key is-big" href={safeQrUrl} target="_blank" rel="noopener noreferrer">
                {'在這支手機打開'}
              </a>
            )}
          </div>
        )}
        {qr.status === 'error' && <InlineError message={qr.error || '沒有拿到登入碼，再試一次。'} />}
        {qr.status === 'logged_in' ? (
          <button type="button" className="key is-main is-big" onClick={onClose}>
            {'完成'}
          </button>
        ) : (
          <button type="button" className="key is-big" onClick={() => void request(true)}>
            {'換一個碼'}
          </button>
        )}
      </div>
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
    <Sheet title="試標人" onClose={onClose}>
      <form
        className="edit"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <p>{'這則會真的發到群組，大家都看得到。'}</p>
        <div className="segmented" role="radiogroup" aria-label="標記誰">
          <button type="button" role="radio" aria-checked={kind === 'all'} onClick={() => setKind('all')}>
            {'全體'}
          </button>
          <button type="button" role="radio" aria-checked={kind === 'student'} onClick={() => setKind('student')}>
            {'同學'}
          </button>
          <button type="button" role="radio" aria-checked={kind === 'custom'} onClick={() => setKind('custom')}>
            {'自己填'}
          </button>
        </div>
        <div>
          <SetRow name="發到">
            {groupOptions.length > 0 ? (
              <select className="input" value={target} onChange={(e) => setTarget(e.target.value)} required>
                <option value="">{'選群組'}</option>
                {groupOptions.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
                {target && !groupOptions.some((g) => g.id === target) && <option value={target}>{target}</option>}
              </select>
            ) : (
              <input className="input" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="群組 ID" required />
            )}
          </SetRow>
          {kind === 'student' && (
            <SetRow name="標記">
              <select className="input" value={student} onChange={(e) => setStudent(e.target.value)}>
                <option value="">{'選同學'}</option>
                {users.map((u) => (
                  <option key={u.user_id} value={u.user_id}>
                    {u.seat_number != null ? `${u.seat_number} 號 ` : ''}
                    {u.display_name || '沒有名字'}
                    {LINE_USER_ID.test(u.user_id) ? '' : '（只有文字）'}
                  </option>
                ))}
              </select>
            </SetRow>
          )}
          {kind === 'custom' && (
            <>
              <SetRow name="LINE ID">
                <input className="input" value={mid} onChange={(e) => setMid(e.target.value)} placeholder="U 開頭" />
              </SetRow>
              <SetRow name="名字">
                <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="同學" />
              </SetRow>
            </>
          )}
          <SetRow name="自動收回">
            <select className="input" value={unsend} onChange={(e) => setUnsend(e.target.value)}>
              <option value="0">{'不收回'}</option>
              <option value="3000">{'3 秒後'}</option>
              <option value="5000">{'5 秒後'}</option>
              <option value="10000">{'10 秒後'}</option>
            </select>
          </SetRow>
        </div>
        <textarea
          className="input"
          aria-label="訊息"
          rows={3}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          maxLength={2000}
          required
        />
        <button type="submit" className="key is-main is-big" disabled={busy || !target.trim()}>
          {busy ? '發送中…' : '發出去'}
        </button>
        <Note note={note} />
      </form>
    </Sheet>
  );
}
