'use client';

import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { celebrateContribution } from '../lib/celebration';
import { dateOf, fullKey } from '../lib/dates';
import { CATEGORY_LABEL, categoryOf, cleanText, guessCategory, storedText, type Category, type Item } from '../lib/items';
import {
  ALL_PERIODS,
  DAY_SHORT,
  DAYS,
  OTHER_PERIOD,
  PERIOD_RANGE,
  pointsForCategory,
  subjectFor,
  type Period,
} from '../lib/school';
import { useApp, type Slot } from '../lib/store';
import { CategoryPicker, InlineError } from './Controls';
import { Icon } from './Icon';
import { Chip } from './Mark';
import { MoPaste } from './MoPaste';
import { Sheet } from './Sheet';

type Mode = 'manual' | 'mo';

function sameItem(a: Item, b: Item): boolean {
  return (a.createdAt ?? '') === (b.createdAt ?? '') && a.text === b.text && (a.category ?? '') === (b.category ?? '');
}

export function slotTitle(slot: Slot): string {
  if (slot.period === OTHER_PERIOD) return `星期${DAY_SHORT[slot.day]}・其他事項`;
  return `星期${DAY_SHORT[slot.day]} 第 ${slot.period} 節・${subjectFor(slot.week, slot.day, slot.period).full}`;
}

export function SlotBody({
  slot: initial,
  picking,
  mode: initialMode = 'manual',
}: {
  slot: Slot;
  picking: boolean;
  mode?: Mode;
}) {
  const app = useApp();
  const [slot, setSlot] = useState(initial);
  const [mode, setMode] = useState<Mode>(initialMode);
  const [manualDraft, setManualDraft] = useState('');

  useEffect(() => {
    setSlot(initial);
  }, [initial]);

  const key = fullKey(slot.week, slot.period, slot.day);
  const list = app.items[key] ?? [];
  const date = dateOf(slot.week, slot.day);
  const timeRange = PERIOD_RANGE[slot.period];
  const rangePart = timeRange ? `・${timeRange}` : '';
  const subText = `${date.getMonth() + 1} 月 ${date.getDate()} 日・第 ${slot.week} 週${rangePart}`;

  return (
    <div className="slot-body">
      {!picking && <p className="sheet-sub">{subText}</p>}

      {picking && <SlotPicker slot={slot} onChange={setSlot} />}

      {!picking && <ItemList slotKey={key} list={list} />}

      <div className="segmented" role="tablist" aria-label="新增方式">
        <button type="button" role="tab" aria-selected={mode === 'manual'} onClick={() => setMode('manual')}>
          {'自己輸入'}
        </button>
        <button type="button" role="tab" aria-selected={mode === 'mo'} onClick={() => setMode('mo')}>
          {'貼公告給 Mo'}
        </button>
      </div>

      {mode === 'manual' ? (
        <AddForm slot={slot} slotKey={key} existing={list} draft={manualDraft} setDraft={setManualDraft} />
      ) : (
        <MoPaste
          slot={slot}
          onFallback={(text) => {
            setManualDraft(text);
            setMode('manual');
          }}
        />
      )}
    </div>
  );
}

export function SlotSheet({
  slot: initial,
  picking,
  mode: initialMode = 'manual',
}: {
  slot: Slot;
  picking: boolean;
  mode?: Mode;
}) {
  const app = useApp();
  return (
    <Sheet title={picking ? '新增事項' : slotTitle(initial)} onClose={() => app.openSheet(null)}>
      <SlotBody slot={initial} picking={picking} mode={initialMode} />
    </Sheet>
  );
}

function SlotPicker({ slot, onChange }: { slot: Slot; onChange: (s: Slot) => void }) {
  return (
    <div className="picker">
      <div className="segmented" role="radiogroup" aria-label="星期">
        {DAYS.map((d) => (
          <button
            key={d}
            type="button"
            role="radio"
            aria-checked={slot.day === d}
            onClick={() => onChange({ ...slot, day: d })}
          >
            {DAY_SHORT[d]}
          </button>
        ))}
      </div>
      <label className="field">
        <span className="field-label">{'節次'}</span>
        <select
          className="input"
          value={slot.period}
          onChange={(e) => onChange({ ...slot, period: Number(e.target.value) as Period })}
        >
          {ALL_PERIODS.map((p) => (
            <option key={p} value={p}>
              {p === OTHER_PERIOD ? '其他事項' : `第 ${p} 節・${subjectFor(slot.week, slot.day, p).full}`}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

function ItemList({ slotKey, list }: { slotKey: string; list: Item[] }) {
  const app = useApp();
  const [editing, setEditing] = useState<Item | null>(null);
  const [error, setError] = useState<{ message: string; retry: () => void } | null>(null);
  const writable = app.online;

  async function run(label: string, change: (items: Item[]) => Item[], retry: () => void) {
    if (app.needLogin(`${label}要先用 LINE 登入。`)) return false;
    app.setUndo(null);
    setError(null);
    const ok = await app.changeItems((store) => {
      const next = change(store[slotKey] ?? []);
      if (next.length > 0) store[slotKey] = next;
      else delete store[slotKey];
      return store;
    });
    if (!ok) setError({ message: `${label}沒有成功：${app.itemsError || '請再試一次。'}`, retry });
    return ok;
  }

  const toggle = (item: Item) => {
    const go = () =>
      run('勾完成', (items) => items.map((it) => (sameItem(it, item) ? { ...it, done: !it.done } : it)), go);
    void go();
  };

  const remove = (item: Item) => {
    const go = async () => {
      const ok = await run('刪除', (items) => items.filter((it) => !sameItem(it, item)), go);
      if (!ok) return;
      const points = item.author?.userId ? pointsForCategory(categoryOf(item)) : 0;
      if (item.author?.userId) {
        void api('/api/contributions/revoke', { method: 'POST', body: { items: [item] } }).catch(() => null);
      }
      celebrateContribution({ kind: 'remove', points, ...(points > 0 ? { label: CATEGORY_LABEL[categoryOf(item)] } : {}) });
      app.setUndo({
        label: `已刪除「${cleanText(item.text)}」`,
        restore: async () => {
          await app.changeItems((store) => {
            store[slotKey] = [...(store[slotKey] ?? []), item];
            return store;
          });
        },
      });
    };
    void go();
  };

  const save = (item: Item, words: string, category: Category) => {
    const go = async () => {
      const ok = await run(
        '修改',
        (items) =>
          items.map((it) => (sameItem(it, item) ? { ...it, text: storedText(words, category), category } : it)),
        go
      );
      if (ok) setEditing(null);
    };
    void go();
  };

  if (list.length === 0) {
    return <p className="empty">{'這一節還沒有事項。可以在下面自己輸入，或把老師的公告貼給 Mo 整理。'}</p>;
  }

  return (
    <>
      <ul className="items" aria-label="這一節的事項">
        {list.map((item, i) => {
          const category = categoryOf(item);
          if (editing && sameItem(editing, item)) {
            return (
              <li key={i}>
                <EditItem item={item} onCancel={() => setEditing(null)} onSave={(w, c) => save(item, w, c)} />
              </li>
            );
          }
          return (
            <li key={i} className={`item${item.done ? ' is-done' : ''}`}>
              <label className="check">
                <input type="checkbox" checked={!!item.done} disabled={!writable} onChange={() => toggle(item)} />
                <span className="visually-hidden">{item.done ? '標成未完成' : '標成已完成'}</span>
              </label>
              <span className="item-main">
                <span className="item-text">{cleanText(item.text) || item.text}</span>
                <Chip category={category} />
              </span>
              <button
                type="button"
                className="icon-button"
                disabled={!writable}
                onClick={() => {
                  if (!app.needLogin('修改要先用 LINE 登入。')) setEditing(item);
                }}
                aria-label="修改"
              >
                <Icon name="edit" />
              </button>
              <button
                type="button"
                className="icon-button"
                disabled={!writable}
                onClick={() => remove(item)}
                aria-label="刪除"
              >
                <Icon name="trash" />
              </button>
            </li>
          );
        })}
      </ul>
      <p className="hint">{'勾完成是全班共用的，一個人勾了，大家都看到已完成。'}</p>
      {error && <InlineError message={error.message} onRetry={error.retry} />}
    </>
  );
}

function EditItem({
  item,
  onSave,
  onCancel,
}: {
  item: Item;
  onSave: (words: string, c: Category) => void;
  onCancel: () => void;
}) {
  const [words, setWords] = useState(cleanText(item.text));
  const [category, setCategory] = useState<Category>(categoryOf(item));
  return (
    <form
      className="edit"
      onSubmit={(e) => {
        e.preventDefault();
        if (words.trim()) onSave(words, category);
      }}
    >
      <input
        className="input"
        value={words}
        onChange={(e) => setWords(e.target.value)}
        aria-label="事項內容"
        autoFocus
        maxLength={200}
      />
      <CategoryPicker value={category} onChange={setCategory} />
      <div className="button-row">
        <button type="button" className="button" onClick={onCancel}>
          {'取消'}
        </button>
        <button type="submit" className="button primary" disabled={!words.trim()}>
          {'儲存'}
        </button>
      </div>
    </form>
  );
}

function AddForm({
  slot,
  slotKey,
  existing,
  draft,
  setDraft,
}: {
  slot: Slot;
  slotKey: string;
  existing: Item[];
  draft: string;
  setDraft: (s: string) => void;
}) {
  const app = useApp();
  const [category, setCategory] = useState<Category | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const chosen = category ?? guessCategory(draft);

  async function add() {
    if (!draft.trim()) return;
    if (app.needLogin('新增事項要先用 LINE 登入，登入完會回到這一節。', slot)) return;
    setBusy(true);
    setError('');
    app.setUndo(null);
    const item: Item = {
      text: storedText(draft, chosen),
      category: chosen,
      done: false,
      createdAt: new Date().toISOString(),
    };
    const ok = await app.changeItems((store) => {
      store[slotKey] = [...(store[slotKey] ?? []), item];
      return store;
    });
    setBusy(false);
    if (ok) {
      setDraft('');
      setCategory(null);
      celebrateContribution({ kind: 'add', points: pointsForCategory(chosen), label: CATEGORY_LABEL[chosen] });
    } else {
      setError(`沒有加入：${app.itemsError || '請再試一次。'}`);
    }
  }

  return (
    <form
      className="add"
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <label className="field">
        <span className="visually-hidden">{'事項內容'}</span>
        <input
          className="input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="例如：第三章小考、交講義第 12 頁"
          maxLength={200}
          enterKeyHint="done"
        />
      </label>
      <CategoryPicker value={chosen} onChange={setCategory} />
      {existing.length > 0 && draft.trim() && existing.some((it) => cleanText(it.text) === cleanText(draft)) && (
        <p className="hint">{'這一節已經有一樣的事項了。'}</p>
      )}
      <button type="submit" className="button primary wide" disabled={!draft.trim() || busy || !app.online}>
        {busy ? '加入中…' : '加入'}
      </button>
      {error && <InlineError message={error} onRetry={() => void add()} />}
    </form>
  );
}
