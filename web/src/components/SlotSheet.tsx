'use client';

import { useState } from 'react';
import { api } from '../lib/api';
import { celebrateContribution } from '../lib/celebration';
import { fullKey } from '../lib/dates';
import { CATEGORY_LABEL, categoryOf, cleanText, guessCategory, storedText, type Category, type Item } from '../lib/items';
import {
  DAY_SHORT,
  OTHER_PERIOD,
  PERIOD_RANGE,
  pointsForCategory,
  subjectFor,
} from '../lib/school';
import { useApp, type Slot } from '../lib/store';
import { CategoryPicker, InlineError } from './Controls';
import { Icon } from './Icon';
import { Tag } from './Mark';
import { MoPaste } from './MoPaste';
import { Sheet } from './Sheet';

type Mode = 'manual' | 'mo';

function sameItem(a: Item, b: Item): boolean {
  return (a.createdAt ?? '') === (b.createdAt ?? '') && a.text === b.text && (a.category ?? '') === (b.category ?? '');
}

function slotTitle(slot: Slot): string {
  if (slot.period === OTHER_PERIOD) return `週${DAY_SHORT[slot.day]} 其他`;
  return `週${DAY_SHORT[slot.day]}第 ${slot.period} 節 ${subjectFor(slot.week, slot.day, slot.period).full}`;
}

function SlotBody({ slot, mode: initialMode }: { slot: Slot; mode: Mode }) {
  const app = useApp();
  const [mode, setMode] = useState<Mode>(initialMode);
  const [manualDraft, setManualDraft] = useState('');

  const key = fullKey(slot.week, slot.period, slot.day);
  const list = app.items[key] ?? [];
  const timeRange = PERIOD_RANGE[slot.period];

  return (
    <div className="slot-body">
      {timeRange && <p className="slot-time">{timeRange}</p>}

      <ItemList slotKey={key} list={list} />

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

      <button type="button" className="slot-other" onClick={() => setMode(mode === 'manual' ? 'mo' : 'manual')}>
        {mode === 'manual' ? '貼公告給 Mo' : '自己輸入'}
      </button>
    </div>
  );
}

export function SlotSheet({ slot, mode = 'manual' }: { slot: Slot; mode?: Mode }) {
  const app = useApp();
  return (
    <Sheet title={slotTitle(slot)} onClose={() => app.openSheet(null)}>
      <SlotBody slot={slot} mode={mode} />
    </Sheet>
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
    if (!ok) setError({ message: app.itemsError ? `${label}沒有成功：${app.itemsError}` : `${label}沒有成功`, retry });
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

  if (list.length === 0) return null;

  return (
    <>
      <ul className="list" aria-label="這一節的事項">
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
            <li key={i} className={item.done ? 'is-done' : undefined}>
              <label className="check">
                <input type="checkbox" checked={!!item.done} disabled={!writable} onChange={() => toggle(item)} />
                <span className="visually-hidden">{item.done ? '標成未完成' : '標成已完成'}</span>
              </label>
              <button
                type="button"
                className="list-main"
                disabled={!writable}
                onClick={() => {
                  if (!app.needLogin('修改要先用 LINE 登入。')) setEditing(item);
                }}
                aria-label={`修改「${cleanText(item.text) || item.text}」`}
              >
                {cleanText(item.text) || item.text}
              </button>
              <Tag category={category} />
              <button
                type="button"
                className="list-tool"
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
        <button type="button" className="key" onClick={onCancel}>
          {'取消'}
        </button>
        <button type="submit" className="key is-main" disabled={!words.trim()}>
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
      <CategoryPicker value={chosen} onChange={setCategory} />
      <div className="add-line">
        <input
          className="input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          aria-label="事項內容"
          placeholder="寫下內容"
          maxLength={200}
          enterKeyHint="done"
        />
        <button
          type="submit"
          className="key is-main add-key"
          aria-label={busy ? '加入中' : '加入'}
          disabled={!draft.trim() || busy || !app.online}
        >
          <Icon name="plus" />
        </button>
      </div>
      {existing.length > 0 && draft.trim() && existing.some((it) => cleanText(it.text) === cleanText(draft)) && (
        <p className="hint">{'這一節已經有一樣的事項了。'}</p>
      )}
      {error && <InlineError message={error} onRetry={() => void add()} />}
    </form>
  );
}
