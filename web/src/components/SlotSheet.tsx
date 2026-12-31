'use client';

import { useEffect, useRef, useState } from 'react';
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
import { Facts } from './Group';
import { Icon } from './Icon';
import { Tag } from './Mark';
import { MoPaste } from './MoPaste';
import { RichText } from './RichText';
import { Sheet } from './Sheet';

type Mode = 'manual' | 'mo';

function sameItem(a: Item, b: Item): boolean {
  return (a.createdAt ?? '') === (b.createdAt ?? '') && a.text === b.text && (a.category ?? '') === (b.category ?? '');
}

function itemKey(item: Item, index: number): string {
  return item.createdAt ? `${item.createdAt}-${index}` : `legacy-${index}-${item.text}`;
}

function hasDetailView(item: Item): boolean {
  return Boolean((item.detail && item.detail.trim().length > 0) || item.source);
}

function formatPublishedAt(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat('zh-TW', {
      timeZone: 'Asia/Taipei',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(d);
  } catch {
    return d.toLocaleString();
  }
}

function itemSubtitle(item: Item): string {
  if (item.source?.type === 'google_classroom') {
    const kind = item.source.itemType === 'announcement' ? '公告' : '作業';
    const course = item.source.courseName ? `${item.source.courseName} · ` : '';
    return `Classroom · ${course}${kind}（點擊看內文）`;
  }
  const firstLine = (item.detail ?? '').split('\n').find((l) => l.trim().length > 0) ?? '';
  return firstLine.trim();
}

function replaceOne(items: Item[], target: Item, map: (it: Item) => Item | null): Item[] {
  const matched = items.findIndex((it) => sameItem(it, target));
  if (matched < 0) return items;
  const nextItem = map(items[matched]!);
  if (nextItem === null) return items.filter((_, i) => i !== matched);
  return items.map((it, i) => (i === matched ? nextItem : it));
}

function slotTitle(slot: Slot): string {
  if (slot.period === OTHER_PERIOD) return `週${DAY_SHORT[slot.day]} 其他`;
  return `週${DAY_SHORT[slot.day]}第 ${slot.period} 節 ${subjectFor(slot.week, slot.day, slot.period).full}`;
}

function SlotBody({
  slot,
  mode: initialMode,
  focusItem,
}: {
  slot: Slot;
  mode: Mode;
  focusItem?: string;
}) {
  const app = useApp();
  const [mode, setMode] = useState<Mode>(initialMode);
  const [manualDraft, setManualDraft] = useState('');

  const key = fullKey(slot.week, slot.period, slot.day);
  const list = app.items[key] ?? [];
  const timeRange = PERIOD_RANGE[slot.period];

  return (
    <div className="slot-body">
      {timeRange && <p className="slot-time">{timeRange}</p>}

      <ItemList slotKey={key} list={list} focusItem={focusItem} />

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

export function SlotSheet({
  slot,
  mode = 'manual',
  focusItem,
}: {
  slot: Slot;
  mode?: Mode;
  focusItem?: string;
}) {
  const app = useApp();
  return (
    <Sheet title={slotTitle(slot)} onClose={() => app.openSheet(null)}>
      <SlotBody slot={slot} mode={mode} focusItem={focusItem} />
    </Sheet>
  );
}

function ItemDetailSheet({
  item,
  writable,
  onClose,
  onEdit,
}: {
  item: Item;
  writable: boolean;
  onClose: () => void;
  onEdit: () => void;
}) {
  const category = categoryOf(item);
  const src = item.source;
  const heading =
    src?.itemType === 'announcement'
      ? '課堂公告內容'
      : src?.itemType === 'coursework'
        ? '課堂作業內容'
        : '事項備註';
  const displayTitle = cleanText(item.text) || item.text;
  const bodyText = (item.detail ?? '').trim() || src?.title || displayTitle;
  const dueText = src?.dueDate ? `${src.dueDate}${src.dueTime ? ` ${src.dueTime}` : ''}` : '';
  const pubText = formatPublishedAt(src?.publishedAt);

  return (
    <Sheet
      title={heading}
      onClose={onClose}
      actions={
        <div className="button-row" style={{ width: '100%' }}>
          {src?.link && (
            <a
              className="key is-main"
              href={src.link}
              target="_blank"
              rel="noopener noreferrer"
            >
              {'開啟 Classroom'}
            </a>
          )}
          {writable && (
            <button type="button" className="key" onClick={onEdit}>
              {'編輯事項'}
            </button>
          )}
        </div>
      }
    >
      <div className="detail-head">
        <strong>{displayTitle}</strong>
        <Tag category={category} />
      </div>

      {src && (
        <Facts
          rows={[
            src.courseName && ['課程', src.courseName],
            src.itemType && ['類型', src.itemType === 'announcement' ? '課堂公告' : '課堂作業'],
            dueText && ['截止時間', dueText],
            pubText && ['發布時間', pubText],
            src.title && src.title !== displayTitle && ['原始標題', src.title],
          ]}
        />
      )}

      <div className="answer">
        <strong>{src?.itemType === 'announcement' ? '公告內文' : src ? '詳細內容' : '備註'}</strong>
        <p>
          <RichText text={bodyText} />
        </p>
      </div>
    </Sheet>
  );
}

function canEditItem(
  item: Item,
  user: ReturnType<typeof useApp>['user'],
  isAdmin: boolean
): boolean {
  if (isAdmin) return true;
  const uid = user?.userId;
  if (!uid) return false;
  return Boolean(item.author?.userId && item.author.userId === uid);
}

function ItemList({
  slotKey,
  list,
  focusItem,
}: {
  slotKey: string;
  list: Item[];
  focusItem?: string;
}) {
  const app = useApp();
  const [editing, setEditing] = useState<{ item: Item; index: number } | null>(null);
  const [viewing, setViewing] = useState<{ item: Item; index: number } | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<{ message: string; retry: () => void } | null>(null);
  const focusHandledRef = useRef<string | null>(null);
  const writable = app.online;

  useEffect(() => {
    if (!focusItem || focusHandledRef.current === focusItem || list.length === 0) return;
    const matchIndex = list.findIndex(
      (it) =>
        (it.createdAt && it.createdAt === focusItem) ||
        cleanText(it.text) === focusItem ||
        it.text === focusItem
    );
    if (matchIndex < 0) return;
    focusHandledRef.current = focusItem;
    const matched = list[matchIndex]!;
    if (hasDetailView(matched)) {
      setViewing({ item: matched, index: matchIndex });
    }
  }, [focusItem, list]);

  async function run(label: string, change: (items: Item[]) => Item[], retry: () => void, targetKey: string) {
    if (busyKey !== null) return false;
    if (app.needLogin(`${label}要先用 LINE 登入。`)) return false;
    setBusyKey(targetKey);
    app.setUndo(null);
    setError(null);
    try {
      const { ok, error: saveErr } = await app.changeItems((store) => {
        const next = change(store[slotKey] ?? []);
        if (next.length > 0) store[slotKey] = next;
        else delete store[slotKey];
        return store;
      });
      if (!ok) setError({ message: saveErr ? `${label}沒有成功：${saveErr}` : `${label}沒有成功`, retry });
      return ok;
    } finally {
      setBusyKey(null);
    }
  }

  const toggle = (item: Item, targetKey: string) => {
    if (!canEditItem(item, app.user, app.isAdmin)) return;
    const go = () =>
      run('勾完成', (items) => replaceOne(items, item, (it) => ({ ...it, done: !it.done })), go, targetKey);
    void go();
  };

  const remove = (item: Item, targetKey: string) => {
    if (!canEditItem(item, app.user, app.isAdmin)) return;
    const go = async () => {
      const ok = await run('刪除', (items) => replaceOne(items, item, () => null), go, targetKey);
      if (!ok) return;
      const points = item.author?.userId ? pointsForCategory(categoryOf(item)) : 0;
      const revokePromise = item.author?.userId
        ? api('/api/contributions/revoke', { method: 'POST', body: { items: [item] } }).catch(() => null)
        : Promise.resolve(null);
      celebrateContribution({ kind: 'remove', points, ...(points > 0 ? { label: CATEGORY_LABEL[categoryOf(item)] } : {}) });
      app.setUndo({
        label: `已刪除「${cleanText(item.text)}」`,
        restore: async () => {
          // Wait for any in-flight revoke to finish before re-inserting so a late revoke cannot erase restored points (F28).
          await revokePromise;
          const res = await app.changeItems((store) => {
            store[slotKey] = [...(store[slotKey] ?? []), item];
            return store;
          });
          if (!res.ok) throw new Error(res.error || '復原沒有成功');
        },
      });
    };
    void go();
  };

  const save = (item: Item, targetKey: string, words: string, category: Category, detail: string) => {
    if (!canEditItem(item, app.user, app.isAdmin)) return;
    const trimmedDetail = detail.trim();
    const go = async () => {
      const ok = await run(
        '修改',
        (items) =>
          replaceOne(items, item, (it) => {
            const next: Item = { ...it, text: storedText(words, category), category };
            if (trimmedDetail) next.detail = trimmedDetail;
            else delete next.detail;
            return next;
          }),
        go,
        targetKey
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
          const key = itemKey(item, i);
          const itemBusy = busyKey !== null;
          const detailed = hasDetailView(item);
          const canEdit = canEditItem(item, app.user, app.isAdmin);
          const editable = writable && canEdit;
          if (editing && canEdit && editing.index === i && sameItem(editing.item, item)) {
            return (
              <li key={key}>
                <EditItem
                  item={item}
                  busy={itemBusy}
                  onCancel={() => setEditing(null)}
                  onSave={(w, c, d) => save(item, key, w, c, d)}
                />
              </li>
            );
          }
          const sub = detailed ? itemSubtitle(item) : '';
          return (
            <li key={key} className={item.done ? 'is-done' : undefined}>
              <label className="check" title={!canEdit ? '只有建立者或管理員可以勾選' : undefined}>
                <input type="checkbox" checked={!!item.done} disabled={!editable || itemBusy} onChange={() => toggle(item, key)} />
                <span className="visually-hidden">{item.done ? '標成未完成' : '標成已完成'}</span>
              </label>
              <button
                type="button"
                className={`list-main${detailed ? ' is-two' : ''}`}
                disabled={!detailed && (!editable || itemBusy)}
                onClick={() => {
                  if (detailed) {
                    setViewing({ item, index: i });
                    return;
                  }
                  if (!canEdit) return;
                  if (!app.needLogin('修改要先用 LINE 登入。')) setEditing({ item, index: i });
                }}
                aria-label={
                  detailed
                    ? `查看「${cleanText(item.text) || item.text}」詳細內容`
                    : canEdit
                      ? `修改「${cleanText(item.text) || item.text}」`
                      : cleanText(item.text) || item.text
                }
              >
                <span>{cleanText(item.text) || item.text}</span>
                {sub && <span className="detail-sub">{sub}</span>}
              </button>
              <Tag category={category} />
              {canEdit && (
                <button
                  type="button"
                  className="list-tool"
                  disabled={!writable || itemBusy}
                  onClick={() => remove(item, key)}
                  aria-label="刪除"
                >
                  <Icon name="trash" />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {error && <InlineError message={error.message} onRetry={error.retry} />}
      {viewing && (
        <ItemDetailSheet
          item={viewing.item}
          writable={writable && canEditItem(viewing.item, app.user, app.isAdmin)}
          onClose={() => setViewing(null)}
          onEdit={() => {
            const target = viewing;
            setViewing(null);
            if (!canEditItem(target.item, app.user, app.isAdmin)) return;
            if (!app.needLogin('修改要先用 LINE 登入。')) {
              setEditing(target);
            }
          }}
        />
      )}
    </>
  );
}

function EditItem({
  item,
  busy = false,
  onSave,
  onCancel,
}: {
  item: Item;
  busy?: boolean;
  onSave: (words: string, c: Category, detail: string) => void;
  onCancel: () => void;
}) {
  const [words, setWords] = useState(cleanText(item.text));
  const [category, setCategory] = useState<Category>(categoryOf(item));
  const [detail, setDetail] = useState(item.detail ?? '');
  const [showDetail, setShowDetail] = useState(Boolean(item.detail));
  return (
    <form
      className="edit"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && words.trim()) onSave(words, category, detail);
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
      {showDetail ? (
        <textarea
          className="input"
          rows={4}
          value={detail}
          onChange={(e) => setDetail(e.target.value)}
          aria-label="備註"
          placeholder="備註（範圍、頁數、詳細說明等，選填）"
          maxLength={3500}
        />
      ) : (
        <button
          type="button"
          className="slot-other"
          onClick={() => setShowDetail(true)}
        >
          {'＋ 加備註'}
        </button>
      )}
      <div className="button-row">
        <button type="button" className="key" disabled={busy} onClick={onCancel}>
          {'取消'}
        </button>
        <button type="submit" className="key is-main" disabled={busy || !words.trim()}>
          {busy ? '儲存中…' : '儲存'}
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
  const [detail, setDetail] = useState('');
  const [showDetail, setShowDetail] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const chosen = category ?? guessCategory(draft);

  async function add() {
    if (!draft.trim()) return;
    if (app.needLogin('新增事項要先用 LINE 登入，登入完會回到這一節。', slot)) return;
    setBusy(true);
    setError('');
    app.setUndo(null);
    const author = app.user
      ? {
          userId: app.user.userId,
          name: app.user.displayName,
          displayName: app.user.displayName,
          pictureUrl: app.user.pictureUrl,
          seatNumber: app.user.seatNumber,
        }
      : undefined;
    const trimmedDetail = detail.trim().slice(0, 4000);
    const item: Item = {
      text: storedText(draft, chosen),
      category: chosen,
      done: false,
      ...(trimmedDetail ? { detail: trimmedDetail } : {}),
      createdAt: new Date().toISOString(),
      ...(author ? { author } : {}),
    };
    const { ok, error: saveErr } = await app.changeItems((store) => {
      store[slotKey] = [...(store[slotKey] ?? []), item];
      return store;
    });
    setBusy(false);
    if (ok) {
      setDraft('');
      setDetail('');
      setShowDetail(false);
      setCategory(null);
      celebrateContribution({ kind: 'add', points: pointsForCategory(chosen), label: CATEGORY_LABEL[chosen] });
    } else {
      setError(`沒有加入：${saveErr || '請再試一次。'}`);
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
      {showDetail ? (
        <textarea
          className="input"
          rows={3}
          value={detail}
          onChange={(e) => setDetail(e.target.value)}
          aria-label="備註"
          placeholder="備註（範圍、頁數、詳細說明等，選填）"
          maxLength={3500}
        />
      ) : (
        <button
          type="button"
          className="slot-other"
          onClick={() => setShowDetail(true)}
        >
          {'＋ 加備註'}
        </button>
      )}
      {existing.length > 0 && draft.trim() && existing.some((it) => cleanText(it.text) === cleanText(draft)) && (
        <p className="hint">{'這一節已經有一樣的事項了。'}</p>
      )}
      {error && <InlineError message={error} onRetry={() => void add()} />}
    </form>
  );
}
