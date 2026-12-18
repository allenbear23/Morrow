'use client';

import type {
  LineGroup,
  LineQuotaResponse,
  ListGroupsResponse,
  ReminderPreviewResponse,
  SendReminderResponse,
  SettingsPayload,
  UpdateSettingsRequest,
} from '@shared/contracts';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { categoryOf, cleanText } from '../../lib/items';
import { Note, useConfirm } from '../Confirm';
import { Icon } from '../Icon';
import { Chip } from '../Mark';
import { Panel } from './Panel';

const COUNTIES = [
  '臺北市', '新北市', '基隆市', '桃園市', '新竹市', '新竹縣', '苗栗縣', '臺中市',
  '彰化縣', '南投縣', '雲林縣', '嘉義市', '嘉義縣', '臺南市', '高雄市', '屏東縣',
  '宜蘭縣', '花蓮縣', '臺東縣', '澎湖縣', '金門縣', '連江縣',
];

const FREE_PLAN_FALLBACK = 200;

export function SettingsTab() {
  const [form, setForm] = useState<{
    remind_time: string;
    is_active: boolean;
    line_group_id: string;
    weather_enabled: boolean;
    weather_location: string;
  } | null>(null);
  const [groups, setGroups] = useState<LineGroup[]>([]);
  const [metaFlags, setMetaFlags] = useState<{ hasLine: boolean; hasGemini: boolean } | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ data: SettingsPayload }>('/api/settings')
      .then((r) => {
        const d = r.data;
        setForm({
          remind_time: d.remind_time || '15:00',
          is_active: Boolean(d.is_active),
          line_group_id: d.line_group_id || '',
          weather_enabled: Boolean(d.weather_enabled),
          weather_location: d.weather_location || '臺北市',
        });
        setMetaFlags({ hasLine: d.has_line_token, hasGemini: d.has_gemini_key });
      })
      .catch((e: Error) => setNote({ ok: false, text: `讀不到設定：${e.message}` }));

    api<ListGroupsResponse>('/api/groups')
      .then((r) => setGroups(r.data))
      .catch(() => setGroups([]));
  }, []);

  const save = async () => {
    if (!form) return;
    setBusy(true);
    setNote(null);
    try {
      const payload: UpdateSettingsRequest = {
        remind_time: form.remind_time,
        is_active: form.is_active,
        line_group_id: form.line_group_id,
        weather_enabled: form.weather_enabled,
        weather_location: form.weather_location,
      };
      await api('/api/settings', { method: 'POST', body: payload });
      if (form.line_group_id) {
        await api('/api/groups/select', { method: 'POST', body: { groupId: form.line_group_id } }).catch(() => null);
      }
      setNote({ ok: true, text: '推播與課表設定已儲存。' });
    } catch (e) {
      setNote({ ok: false, text: `沒有儲存：${(e as Error).message}` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Quota metaFlags={metaFlags} />

      <Panel title="每日課表推播與天氣設定">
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
            <label className="field">
              <span className="field-label">{'推播目標 LINE 群組'}</span>
              <select
                className="input"
                value={form.line_group_id}
                onChange={(e) => setForm({ ...form, line_group_id: e.target.value })}
              >
                <option value="">{'請選擇群組'}</option>
                {groups.map((g) => (
                  <option key={g.group_id} value={g.group_id}>
                    {g.group_name || g.group_id}
                  </option>
                ))}
              </select>
              <span className="hint">
                {'LINE 登入只允許此群組的成員；未選擇群組時，所有非管理員的 LINE 登入都會被拒絕。群組成員需先在群組內傳過訊息，或通過 LINE 成員驗證。'}
              </span>
            </label>

            <div className="field-pair">
              <label className="field">
                <span className="field-label">{'每日提醒時間'}</span>
                <input
                  className="input"
                  type="time"
                  value={form.remind_time}
                  onChange={(e) => setForm({ ...form, remind_time: e.target.value })}
                  required
                />
              </label>
              <label className="field">
                <span className="field-label">{'自動推播狀態'}</span>
                <select
                  className="input"
                  value={form.is_active ? '1' : '0'}
                  onChange={(e) => setForm({ ...form, is_active: e.target.value === '1' })}
                >
                  <option value="1">{'開啟'}</option>
                  <option value="0">{'暫停'}</option>
                </select>
              </label>
            </div>

            <div className="field-pair">
              <label className="field">
                <span className="field-label">{'附帶隔天天氣'}</span>
                <select
                  className="input"
                  value={form.weather_enabled ? '1' : '0'}
                  onChange={(e) => setForm({ ...form, weather_enabled: e.target.value === '1' })}
                >
                  <option value="1">{'附上'}</option>
                  <option value="0">{'不附'}</option>
                </select>
              </label>
              <label className="field">
                <span className="field-label">{'天氣縣市'}</span>
                <select
                  className="input"
                  value={form.weather_location}
                  onChange={(e) => setForm({ ...form, weather_location: e.target.value })}
                  disabled={!form.weather_enabled}
                >
                  {COUNTIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <button type="submit" className="button primary wide" disabled={busy}>
              {busy ? '儲存中…' : '儲存推播設定'}
            </button>
            <Note note={note} />
          </form>
        )}
      </Panel>

      <TomorrowPreview targetGroupId={form?.line_group_id || undefined} />
    </>
  );
}

function Quota({ metaFlags }: { metaFlags: { hasLine: boolean; hasGemini: boolean } | null }) {
  const [quota, setQuota] = useState<LineQuotaResponse['data'] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    api<LineQuotaResponse>('/api/line-quota')
      .then((r) => setQuota(r.data))
      .catch(() => setFailed(true));
  }, []);

  const limit = quota?.type === 'none' ? null : (quota?.value ?? FREE_PLAN_FALLBACK);
  const used = quota?.totalUsage ?? 0;
  const remaining = quota?.remaining ?? (limit !== null ? Math.max(0, limit - used) : null);
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const limitSuffix = limit !== null ? ` / ${limit}` : '';
  const usageLabel = `官方已用 ${used}${limitSuffix} 則・系統推播 ${quota?.localMonthlyPushes ?? 0} 次`;

  return (
    <Panel
      title="本月 LINE 訊息額度與服務狀態"
      actions={
        metaFlags && (
          <span className={`badge ${metaFlags.hasLine && metaFlags.hasGemini ? 'tone-ok' : 'tone-warn'}`}>
            {metaFlags.hasLine && metaFlags.hasGemini ? 'LINE + AI 已就緒' : '部分金鑰未設'}
          </span>
        )
      }
    >
      {failed ? (
        <p className="hint">{'目前查不到 LINE 額度。'}</p>
      ) : !quota ? (
        <p className="hint">{'載入中…'}</p>
      ) : (
        <div className="quota">
          <p className="quota-figure">
            <strong>{limit === null ? '無上限' : `剩 ${remaining ?? 0} 則`}</strong>
            <span className="hint">{usageLabel}</span>
          </p>
          {limit !== null && (
            <div
              className="meter"
              role="meter"
              aria-valuemin={0}
              aria-valuemax={limit}
              aria-valuenow={used}
              aria-label="已用額度"
            >
              <span style={{ width: `${pct}%` }} />
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}

function TomorrowPreview({ targetGroupId }: { targetGroupId?: string }) {
  const [preview, setPreview] = useState<ReminderPreviewResponse['data'] | null>(null);
  const [view, setView] = useState<'card' | 'text'>('card');
  const [error, setError] = useState('');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [sending, setSending] = useState(false);
  const { confirm, sheet } = useConfirm();

  const load = useCallback(() => {
    setError('');
    api<ReminderPreviewResponse>('/api/reminder/preview')
      .then((r) => setPreview(r.data))
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(load, [load]);

  const sendTest = async () => {
    if (
      !(await confirm(
        '現在發送測試推播？',
        '會把明天（或下個上課日）的提醒卡片發到設定的 LINE 群組，全班都會收到，也會用掉一則推播額度。',
        '發送'
      ))
    ) {
      return;
    }
    setSending(true);
    setNote(null);
    try {
      const r = await api<SendReminderResponse>('/api/reminder/send', {
        method: 'POST',
        body: targetGroupId ? { targetGroupId } : {},
      });
      setNote({ ok: true, text: r.message || `已發送到 ${r.targetGroupId}（${r.targetDate}）。` });
    } catch (e) {
      setNote({ ok: false, text: `沒有發送：${(e as Error).message}` });
    } finally {
      setSending(false);
    }
  };

  const holidayPart = preview?.isHoliday && preview.holidayName ? `・${preview.holidayName}` : '';
  const examPart = preview?.exam ? `・${preview.exam.name}` : '';
  const kickerText = preview ? `第 ${preview.weekNum} 週・${preview.targetDate}${holidayPart}${examPart}` : '';

  return (
    <Panel
      title="隔日推播預覽"
      actions={
        <button type="button" className="icon-button small" onClick={load} aria-label="重新整理預覽">
          <Icon name="refresh" />
        </button>
      }
    >
      <div className="segmented" role="tablist" aria-label="預覽格式">
        <button type="button" role="tab" aria-selected={view === 'card'} onClick={() => setView('card')}>
          {'Flex 卡片預覽'}
        </button>
        <button type="button" role="tab" aria-selected={view === 'text'} onClick={() => setView('text')}>
          {'純文字內容'}
        </button>
      </div>

      {error ? (
        <p className="inline-error">{error}</p>
      ) : !preview ? (
        <p className="hint">{'載入預覽中…'}</p>
      ) : view === 'text' ? (
        <pre className="preview-text">{preview.text || '沒有行程內容。'}</pre>
      ) : (
        <div className="flex-card">
          <div className="flex-card-head">
            <span className="flex-card-kicker">{kickerText}</span>
            <p className="flex-card-title">{preview.displayDateTitle}</p>
            {preview.examCountdown && (
              <span className="hint">
                {`距離 ${preview.examCountdown.examName} 還有 ${preview.examCountdown.days} 天`}
              </span>
            )}
            {preview.weather && <span className="hint">{preview.weather.singleLineText}</span>}
          </div>
          <div className="flex-card-body">
            {preview.duties.length > 0 && (
              <div className="flex-card-row">
                <strong>{'值日提醒'}</strong>
                {preview.duties.map((d) => {
                  const line = d.title && d.summaryText.startsWith(`${d.title}：`) ? d.summaryText : `${d.title}：${d.summaryText}`;
                  return (
                    <span key={d.reminderId} className="hint">
                      {line}
                    </span>
                  );
                })}
              </div>
            )}
            {preview.classes.length === 0 ? (
              <p className="hint">
                {preview.isHoliday ? `${preview.holidayName ?? '國定假日'}放假。` : '這天沒有排課。'}
              </p>
            ) : (
              preview.classes.map((c) => (
                <div key={c.period} className="flex-card-row">
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <strong>{`${c.periodName}・${c.subject}`}</strong>
                    {c.time && <span className="hint">{c.time}</span>}
                  </div>
                  {c.todos.map((t, idx) => (
                    <div key={idx} className="timeline-item">
                      <Chip category={categoryOf(t)} />
                      <span>{cleanText(t.text)}</span>
                    </div>
                  ))}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      <button type="button" className="button wide" disabled={sending} onClick={() => void sendTest()}>
        {sending ? '發送中…' : '發送測試推播到群組'}
      </button>
      <Note note={note} />
      {sheet}
    </Panel>
  );
}
