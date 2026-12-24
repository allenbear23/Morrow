import type { ReactNode } from 'react';
import { Scene } from './Scene';

/** The scene at the top of the pages that still have their own layout below it. */
export function PageHead({ title, say, actions }: { title: string; say: ReactNode; actions?: ReactNode }) {
  return <Scene title={title} say={say} below={actions && <div className="page-actions">{actions}</div>} />;
}
