import { CATEGORY_LABEL, CATEGORY_MARK, type Category } from '../lib/items';
import { Icon } from './Icon';
import type { IconName } from './iconPaths';

export const CATEGORY_ICON: Record<Category, IconName> = {
  exam: 'document', homework: 'note', bring: 'briefcase', other: 'info',
};

/** A dot and one word in the category colour; `strong` fills it for tomorrow. */
export function Mark({ category, strong = false, more = 0 }: { category: Category; strong?: boolean; more?: number }) {
  return (
    <span className={`mark cat-${category}${strong ? ' strong' : ''}`}>
      <span className="mark-dot" aria-hidden="true" />
      <span className="mark-word">{CATEGORY_MARK[category]}</span>
      {more > 0 && <span className="mark-more">+{more}</span>}
      <span className="visually-hidden">{more > 0 ? `，共 ${more + 1} 件` : ''}</span>
    </span>
  );
}

/** The category's colour, icon and name together, for lists and the item sheet. */
export function Chip({ category }: { category: Category }) {
  return (
    <span className={`chip cat-${category}`}>
      <Icon name={CATEGORY_ICON[category]} filled />
      {CATEGORY_LABEL[category]}
    </span>
  );
}
