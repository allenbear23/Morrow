// Items ("事項") as the server stores them: one object of slot keys ("w12_3-4") to arrays.

export const CATEGORIES = ['exam', 'homework', 'bring', 'other'] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABEL: Record<Category, string> = {
  exam: '考試', homework: '作業', bring: '帶東西', other: '其他',
};

/** The one word a marker shows in the week grid. */
export const CATEGORY_MARK: Record<Category, string> = {
  exam: '考', homework: '作業', bring: '帶', other: '事',
};

/** Order of importance when one period has several items (rule 10). */
export const CATEGORY_RANK: Record<Category, number> = { exam: 0, homework: 1, bring: 2, other: 3 };

// The text prefix earlier versions and the LINE bot write in front of an item.
const PREFIX: Record<Category, string> = {
  exam: '[考試] ', homework: '[作業] ', bring: '[帶東西] ', other: '[事項] ',
};

export type Author = { userId?: string; name?: string; pictureUrl?: string; seatNumber?: number | null };

export type Item = {
  text: string;
  category?: string;
  done?: boolean;
  author?: Author | null;
  createdAt?: string;
  [extra: string]: unknown;
};

export type ItemStore = Record<string, Item[]>;

export function categoryOf(item: Pick<Item, 'category' | 'text'>): Category {
  if (item.category && (CATEGORIES as readonly string[]).includes(item.category)) return item.category as Category;
  return guessCategory(item.text ?? '');
}

/** Guesses a category from the words of an item, as earlier versions did. */
export function guessCategory(text: string): Category {
  const t = text.trim();
  if (/^(\[考試\]|【考試】|\[考\]|【考】)/.test(t)) return 'exam';
  if (/^(\[作業\]|【作業】|\[作\]|【作】)/.test(t)) return 'homework';
  if (/^(\[帶東西\]|【帶東西】|\[帶\]|【帶】)/.test(t)) return 'bring';
  if (/^(\[事項\]|【事項】|\[待辦\]|【待辦】|\[事\]|【事】)/.test(t)) return 'other';
  const lower = t.toLowerCase();
  if (/考|測驗|聽寫|默寫/.test(t) || /test|exam|quiz/.test(lower)) return 'exam';
  if (/作業|報告|功課|習作|學習單|練習|卷|講義/.test(t) || /hw|homework|report|assignment/.test(lower)) return 'homework';
  if (/帶|準備|器材|用具|課本|球拍|泳衣/.test(t) || /bring|prepare/.test(lower)) return 'bring';
  return 'other';
}

/** The words of an item without its category prefix. */
export function cleanText(text: string) {
  return text
    .trim()
    .replace(/^(\[考\]|【考】|\[考試\]|【考試】|考試[:：\s]+)/, '')
    .replace(/^(\[作\]|【作】|\[作業\]|【作業】|作業[:：\s]+)/, '')
    .replace(/^(\[帶\]|【帶】|\[帶東西\]|【帶東西】|帶東西[:：\s]+)/, '')
    .replace(/^(\[事\]|【事】|\[事項\]|【事項】|\[待辦\]|【待辦】)/, '')
    .trim();
}

/** The stored text: the category prefix and the words, as the LINE bot reads it. */
export function storedText(words: string, category: Category) {
  return PREFIX[category] + cleanText(words);
}

export function sortByImportance(items: Item[]) {
  return [...items].sort((a, b) => CATEGORY_RANK[categoryOf(a)] - CATEGORY_RANK[categoryOf(b)]);
}

/** Whether the same thing is already listed in a period, compared without prefixes and spacing. */
export function isDuplicate(words: string, existing: Item[]) {
  const norm = (s: string) => cleanText(s).replace(/[\s，,。.、:：]/g, '').toLowerCase();
  const target = norm(words);
  if (!target) return false;
  return existing.some((it) => {
    const other = norm(it.text ?? '');
    return other === target || (target.length >= 4 && (other.includes(target) || target.includes(other) && other.length >= 4));
  });
}

/** Removes keys that are not arrays, which the server also rejects. */
export function sanitizeStore(raw: unknown): ItemStore {
  const out: ItemStore = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(v)) out[k] = v.filter((x) => x && typeof x === 'object') as Item[];
  }
  return out;
}
