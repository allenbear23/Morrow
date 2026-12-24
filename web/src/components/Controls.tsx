'use client';

import { CATEGORIES, CATEGORY_LABEL, type Category } from '../lib/items';
import { Icon } from './Icon';

export function CategoryPicker({ value, onChange }: { value: Category; onChange: (c: Category) => void }) {
  return (
    <div className="categories" role="radiogroup" aria-label="種類">
      {CATEGORIES.map((c) => (
        <button key={c} type="button" role="radio" aria-checked={value === c} className={`key${value === c ? ` is-down cat-${c}` : ''}`} onClick={() => onChange(c)}>
          {CATEGORY_LABEL[c]}
        </button>
      ))}
    </div>
  );
}

export function InlineError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <p className="inline-error" role="alert">
      <Icon name="warning" />
      <span>{message}</span>
      {onRetry && <button type="button" className="link-button" onClick={onRetry}>再試一次</button>}
    </p>
  );
}

