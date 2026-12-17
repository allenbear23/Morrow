'use client';

import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Note, useConfirm } from '../Confirm';
import { Icon } from '../Icon';
import { Panel } from './Panel';
import { SecondaryBot } from './SecondaryBot';

type Settings = {
  remind_time: string; is_active: string; weather_enabled: string; weather_location: string;
  secondary_bot_enabled: string; line_group_id: string;
};
export type Group = { group_id: string; group_name?: string };
type Quota = { official?: { limit?: number; used?: number; type?: string }; local?: { thisMonthSuccess?: number } };
type Preview = {
  previewText?: string; textMessage?: string; displayDateTitle?: string;
  weather?: { cityName: string; condition: string; tempMin: number; tempMax: number; rainProb: number; tip?: string };
};

// LINE's free plan allows this many pushed messages a month when the account reports no limit of its own.
const FREE_PLAN_LIMIT = 200;

const COUNTIES = ['臺北市', '新北市', '基隆市', '桃園市', '新竹市', '新竹縣', '苗栗縣', '臺中市', '彰化縣', '南投縣', '雲林縣',
  '嘉義市', '嘉義縣', '臺南市', '高雄市', '屏東縣', '宜蘭縣', '花蓮縣', '臺東縣', '澎湖縣', '金門縣', '連江縣'];

const DEFAULTS: Settings = {
  remind_time: '15:00', is_active: '1', weather_enabled: '1', weather_location: '臺北市', secondary_bot_enabled: '0', line_group_id: '',
};

export function SettingsTab() {
  const [form, setForm] = useState<Settings | null>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ data: Partial<Record<keyof Settings, string | number>> }>('/api/settings').then((r) => {
      const d = r.data;
      setForm({
        ...DEFAULTS,
        remind_time: String(d.remind_time || DEFAULTS.remind_time),
        is_active: String(d.is_active ?? DEFAULTS.is_active),
        weather_enabled: d.weather_enabled === '0' || d.weather_enabled === 0 ? '0' : '1',
        weather_location: String(d.weather_location || DEFAULTS.weather_location),
        secondary_bot_enabled: String(d.secondary_bot_enabled) === '1' ? '1' : '0',
        line_group_id: String(d.line_group_id || ''),
      });
    }).catch((e: Error) => setNote({ ok: false, text: `讀不到設定：${e.message}` }));
    api<{ data: Group[] }>('/api/groups').then((r) => setGroups(r.data)).catch(() => setGroups([]));
  }, []);

  const set = (k: keyof Settings) => (e: { target: { value: string } }) => setForm((f) => (f ? { ...f, [k]: e.target.value } : f));

  const save = async () => {
    if (!form) return;
    setBusy(true);
    setNote(null);
    try {
      await api('/api/settings', { method: 'POST', body: { ...form, secondary_bot_target: '' } });
      setNote({ ok: true, text: '推播設定已儲存。' });
    } catch (e) {
      setNote({ ok: false, text: `沒有儲存：${(e as Error).message}` });
    } finally {
      setBusy(false);
    }
  };

  const group = groups.find((g) => g.group_id === form?.line_group_id);

  return (
    <>
      <Quota />
      <Panel title="每日推播">
        {!form ? <p className="hint">載入中…</p> : (
          <form className="admin-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            <label className="field">
              <span className="field-label">推播到哪個群組</span>
              <select className="input" value={form.line_group_id} onChange={set('line_group_id')}>
                <option value="">請選擇群組</option>
                {groups.map((g) => <option key={g.group_id} value={g.group_id}>{g.group_name || g.group_id}</option>)}
              </select>
            </label>
            <div className="field-pair">
              <label className="field">
                <span className="field-label">每天幾點提醒</span>
                <input className="input" type="time" value={form.remind_time} onChange={set('remind_time')} required />
              </label>
              <label className="field">
                <span className="field-label">自動推播</span>
                <select className="input" value={form.is_active} onChange={set('is_active')}>
                  <option value="1">開啟</option>
                  <option value="0">暫停</option>
                </select>
              </label>
            </div>
            <div className="field-pair">
              <label className="field">
                <span className="field-label">附上隔天天氣</span>
                <select className="input" value={form.weather_enabled} onChange={set('weather_enabled')}>
                  <option value="1">附上</option>
                  <option value="0">不附</option>
                </select>
              </label>
              <label className="field">
                <span className="field-label">天氣地點</span>
                <select className="input" value={form.weather_location} onChange={set('weather_location')} disabled={form.weather_enabled === '0'}>
                  {COUNTIES.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </label>
            </div>
            <label className="field">
              <span className="field-label">推播方式</span>
              <select className="input" value={form.secondary_bot_enabled} onChange={set('secondary_bot_enabled')}>
                <option value="0">由官方帳號推播</option>
                <option value="1">由副帳號在群組發指令</option>
              </select>
            </label>
            <button type="submit" className="button primary wide" disabled={busy}>{busy ? '儲存中…' : '儲存推播設定'}</button>
            <Note note={note} />
          </form>
        )}
      </Panel>
      <Tomorrow />
      {form && <SecondaryBot group={group ?? (form.line_group_id ? { group_id: form.line_group_id } : null)} />}
    </>
  );
}

function Quota() {
  const [q, setQ] = useState<{ used: number; limit: number | null } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    api<{ data: Quota }>('/api/line-quota').then(({ data }) => {
      const o = data.official;
      const unlimited = !!o && (o.limit === -1 || o.type === 'none');
      const limit = unlimited ? null : typeof o?.limit === 'number' && o.limit >= 0 ? o.limit : FREE_PLAN_LIMIT;
      const used = typeof o?.used === 'number' ? o.used : data.local?.thisMonthSuccess ?? 0;
      setQ({ used, limit });
    }).catch(() => setFailed(true));
  }, []);

  const pct = q && q.limit ? Math.min(100, Math.round((q.used / q.limit) * 100)) : 0;
  return (
    <Panel title="這個月的 LINE 訊息額度">
      {failed ? <p className="hint">查不到額度。</p> : !q ? <p className="hint">載入中…</p> : (
        <div className="quota">
          <p className="quota-figure">
            <strong>{q.limit === null ? '無上限' : `剩 ${Math.max(0, q.limit - q.used)} 則`}</strong>
            <span className="hint">已用 {q.used}{q.limit !== null && ` / ${q.limit}`} 則</span>
          </p>
          {q.limit !== null && (
            <div className="meter" role="meter" aria-valuemin={0} aria-valuemax={q.limit} aria-valuenow={q.used} aria-label="已用額度">
              <span style={{ width: `${pct}%` }} />
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}

function Tomorrow() {
  const [p, setP] = useState<Preview | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const { confirm, sheet } = useConfirm();

  const load = () => {
    setError('');
    api<Preview>('/api/preview-tomorrow').then(setP).catch((e: Error) => setError(e.message));
  };
  useEffect(load, []);

  const sendTest = async () => {
    if (!(await confirm('現在發送測試推播？', '會把明天的提醒發到設定的 LINE 群組，全班都會收到，也會用掉一則額度。', '發送'))) return;
    setNote(null);
    try {
      const r = await api<{ message?: string }>('/api/send-test', { method: 'POST', body: { forceSend: true } });
      setNote({ ok: true, text: r.message || '測試推播已發送，請到 LINE 群組查看。' });
    } catch (e) {
      setNote({ ok: false, text: `沒有發送：${(e as Error).message}` });
    }
  };

  return (
    <Panel
      title="明天的推播內容"
      actions={<button type="button" className="icon-button small" onClick={load} aria-label="重新整理"><Icon name="refresh" /></button>}
    >
      {error ? <p className="inline-error">{error}</p> : !p ? <p className="hint">載入中…</p> : (
        <>
          {p.displayDateTitle && <p className="preview-title">{p.displayDateTitle}</p>}
          {p.weather && (
            <p className="hint">
              {p.weather.cityName} {p.weather.condition}・{p.weather.tempMin}–{p.weather.tempMax}°C・降雨 {p.weather.rainProb}%
              {p.weather.tip ? `・${p.weather.tip}` : ''}
            </p>
          )}
          <pre className="preview-text">{p.previewText || p.textMessage || '明天沒有行程。'}</pre>
        </>
      )}
      <div className="button-row">
        <a className="button" href="/ui" target="_blank" rel="noopener">看卡片樣子</a>
        <button type="button" className="button" onClick={() => void sendTest()}>發送測試推播</button>
      </div>
      <Note note={note} />
      {sheet}
    </Panel>
  );
}
