import { CATEGORY_LABEL, type Category } from '../lib/items';
import { Icon } from './Icon';
import type { IconName } from './iconPaths';

export const CATEGORY_ICON: Record<Category, IconName> = {
  exam: 'document', homework: 'note', bring: 'briefcase', other: 'info',
};

/** The category's name on its colour. */
export function Tag({ category }: { category: Category }) {
  return <span className={`tag cat-${category}`}>{CATEGORY_LABEL[category]}</span>;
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
