// Class todo item helpers aligned with shared/school.ts and shared/contracts.ts.
import type { TodoAuthor, TodoItem, TodoStore } from '@shared/contracts';
import {
  CATEGORY_LABELS,
  CATEGORY_MARKS,
  CATEGORY_RANK,
  TODO_CATEGORIES,
  categorizeTaskText,
  cleanTaskText,
  formatStoredTaskText,
  type TodoCategory,
} from '@shared/school';

export const CATEGORIES = TODO_CATEGORIES;
export type Category = TodoCategory;
export const CATEGORY_LABEL = CATEGORY_LABELS;
export const CATEGORY_MARK = CATEGORY_MARKS;
export { CATEGORY_RANK };

export type Author = TodoAuthor;
export type Item = TodoItem;
export type ItemStore = TodoStore;

export function categoryOf(item: Pick<Item, 'category' | 'text'>): Category {
  return categorizeTaskText(item.text ?? '', item.category);
}

export function guessCategory(text: string): Category {
  return categorizeTaskText(text);
}

export function cleanText(text: string): string {
  return cleanTaskText(text);
}

export function storedText(words: string, category: Category): string {
  return formatStoredTaskText(words, category);
}

export function sortByImportance(items: Item[]): Item[] {
  return [...items].sort((a, b) => CATEGORY_RANK[categoryOf(a)] - CATEGORY_RANK[categoryOf(b)]);
}

const PUNCT_RE = new RegExp('[\\s\\uff0c,\\u3002.\\u3001:\\uff1a]', 'g');

/** Whether the same thing is already listed in a period, compared without prefixes and spacing. */
export function isDuplicate(words: string, existing: Item[]): boolean {
  const norm = (s: string) => cleanTaskText(s).replace(PUNCT_RE, '').toLowerCase();
  const target = norm(words);
  if (!target) return false;
  return existing.some((it) => {
    const other = norm(it.text ?? '');
    return other === target || (target.length >= 4 && (other.includes(target) || (target.includes(other) && other.length >= 4)));
  });
}

/** The items this browser kept from last time. */
export function parseStore(kept: string | null): ItemStore {
  try {
    return sanitizeStore(JSON.parse(kept ?? '{}'));
  } catch {
    return {};
  }
}

/** Removes keys that are not arrays of objects, which the server also rejects. */
export function sanitizeStore(raw: unknown): ItemStore {
  const out: ItemStore = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(v)) out[k] = v.filter((x) => x && typeof x === 'object') as Item[];
  }
  return out;
}
