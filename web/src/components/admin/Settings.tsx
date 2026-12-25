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
import { InlineError } from '../Controls';
import { Facts, Group, SetRow, Switch } from '../Group';
import { Icon } from '../Icon';
import { ListSkeleton } from '../Skeleton';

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
      setNote({ ok: true, text: '存好了。' });
    } catch (e) {
      setNote({ ok: false, text: `沒有儲存：${(e as Error).message}` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Group title="每天的提醒">
        {!form ? (
          note ? <Note note={note} /> : <ListSkeleton rows={4} />
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <SetRow name="自動發">
              <Switch on={form.is_active} onChange={(on) => setForm({ ...form, is_active: on })} />
            </SetRow>
            <SetRow name="幾點">
              <input
                className="input"
                type="time"
                value={form.remind_time}
                onChange={(e) => setForm({ ...form, remind_time: e.target.value })}
                required
              />
            </SetRow>
            <SetRow name="發到">
              <select
                className="input"
                value={form.line_group_id}
                onChange={(e) => setForm({ ...form, line_group_id: e.target.value })}
              >
                <option value="">{'選群組'}</option>
                {groups.map((g) => (
                  <option key={g.group_id} value={g.group_id}>
                    {g.group_name || g.group_id}
                  </option>
                ))}
              </select>
            </SetRow>
            <SetRow name="附上天氣">
              <Switch on={form.weather_enabled} onChange={(on) => setForm({ ...form, weather_enabled: on })} />
            </SetRow>
            {form.weather_enabled && (
              <SetRow name="哪裡的天氣">
                <select
                  className="input"
                  value={form.weather_location}
                  onChange={(e) => setForm({ ...form, weather_location: e.target.value })}
                >
                  {COUNTIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </SetRow>
            )}
            <p className="answer">
              {form.line_group_id
                ? '只有這個群組的人能登入 Morrow。'
                : '還沒選群組，現在除了管理員，誰都不能用 LINE 登入。'}
            </p>
            <button type="submit" className="key is-main is-big" disabled={busy}>
              {busy ? '儲存中…' : '存好'}
            </button>
            <Note note={note} />
          </form>
        )}
      </Group>

      <TomorrowPreview targetGroupId={form?.line_group_id || undefined} />
      <Quota metaFlags={metaFlags} />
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

  return (
    <Group title="這個月的 LINE 額度">
      {metaFlags && !metaFlags.hasLine && <InlineError message="LINE 的金鑰還沒設定。" />}
      {metaFlags && !metaFlags.hasGemini && <InlineError message="Gemini 的金鑰還沒設定，Mo 不會回答。" />}
      {failed ? (
        <InlineError message="現在查不到額度。" />
      ) : !quota ? (
        <ListSkeleton rows={1} />
      ) : (
        <div className="edit">
          {limit !== null && (
            <div className="board-meter is-whole" role="meter" aria-valuemin={0} aria-valuemax={limit} aria-valuenow={used} aria-label="用掉的額度">
              <i style={{ transform: `scaleX(${pct / 100})` }} />
            </div>
          )}
          <Facts
            rows={[
              ['還剩', limit === null ? '沒有上限' : `${remaining ?? 0} 則`],
              ['用了', limit === null ? `${used} 則` : `${used} / ${limit} 則`],
              ['Morrow 發的', `${quota.localMonthlyPushes ?? 0} 次`],
            ]}
          />
        </div>
      )}
    </Group>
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
        '現在發到群組？',
        '會先用副帳號在群組觸發主帳號回覆課表；副帳號未啟用、未就緒、目標無法對映或失敗時，才改用官方帳號推播（會用掉額度）。',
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

  return (
    <Group
      title="下一則會長這樣"
      tool={
        <button type="button" className="key is-square" onClick={load} aria-label="重新整理">
          <Icon name="refresh" />
        </button>
      }
    >
      <div className="edit">
        <div className="segmented" role="tablist" aria-label="看哪一種">
          <button type="button" role="tab" aria-selected={view === 'card'} onClick={() => setView('card')}>
            {'卡片'}
          </button>
          <button type="button" role="tab" aria-selected={view === 'text'} onClick={() => setView('text')}>
            {'文字'}
          </button>
        </div>
        {error ? (
          <InlineError message={error} onRetry={load} />
        ) : !preview ? (
          <ListSkeleton rows={3} />
        ) : view === 'text' ? (
          <div className="answer">
            <p>{preview.text || '沒有內容。'}</p>
          </div>
        ) : (
          <PreviewCard preview={preview} />
        )}
        <button type="button" className="key is-big" disabled={sending} onClick={() => void sendTest()}>
          {sending ? '發送中…' : '現在發到群組'}
        </button>
        <Note note={note} />
      </div>
      {sheet}
    </Group>
  );
}

function PreviewCard({ preview }: { preview: ReminderPreviewResponse['data'] }) {
  const about = [
    `第 ${preview.weekNum} 週`,
    preview.isHoliday && preview.holidayName,
    preview.exam?.name,
    preview.examCountdown && `${preview.examCountdown.examName}還有 ${preview.examCountdown.days} 天`,
  ].filter(Boolean);
  return (
    <div className="answer push-card">
      <strong>{preview.displayDateTitle}</strong>
      <p>{about.join('，')}</p>
      {preview.weather && <p>{preview.weather.singleLineText}</p>}
      {preview.duties.map((d) => (
        <p key={d.reminderId}>
          {d.title && d.summaryText.startsWith(`${d.title}：`) ? d.summaryText : `${d.title}：${d.summaryText}`}
        </p>
      ))}
      {preview.classes.length === 0 ? (
        <p>{preview.isHoliday ? '放假。' : '這天沒有課。'}</p>
      ) : (
        <ol>
          {preview.classes.map((c) => (
            <li key={c.period}>
              <span className="push-class">
                {c.periodName !== c.subject && <span>{c.periodName}</span>}
                <b>{c.subject}</b>
              </span>
              {c.todos.map((t, i) => (
                <span key={i} className={`tag push-todo cat-${categoryOf(t)}`}>
                  {cleanText(t.text)}
                </span>
              ))}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
