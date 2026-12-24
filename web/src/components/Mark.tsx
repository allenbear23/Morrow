import { CATEGORY_LABEL, type Category } from '../lib/items';

/** The category's name on its colour. */
export function Tag({ category }: { category: Category }) {
  return <span className={`tag cat-${category}`}>{CATEGORY_LABEL[category]}</span>;
}
