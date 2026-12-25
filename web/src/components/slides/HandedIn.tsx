import type { QuickSlide } from '@shared/contracts';
import type { ReactNode } from 'react';
import { Icon } from '../Icon';
import { detectLinkProvider, formatBytes } from '../../lib/slides';

export type HandedInItem = Pick<
  QuickSlide,
  'title' | 'note' | 'submissionType' | 'linkUrl' | 'fileName' | 'fileSize' | 'fileMime' | 'hasFile' | 'fileCleared'
>;

export function nameOf(item: HandedInItem): string {
  return item.title || item.fileName || detectLinkProvider(item.linkUrl);
}

/** What was handed in, with the keys that open it. More keys go in as children. */
export function HandedIn({ item, preview, download, children }: { item: HandedInItem; preview: string; download: string; children?: ReactNode }) {
  const isLink = item.submissionType === 'link';
  return (
    <>
      <p className="handed">
        <Icon name={isLink ? 'link' : 'file'} />
        <span className="board-name">{isLink ? detectLinkProvider(item.linkUrl) : item.fileName}</span>
        {!isLink && <span>{item.fileCleared ? '檔案已清掉' : formatBytes(item.fileSize)}</span>}
      </p>
      {item.note && <p>{item.note}</p>}
      <div className="handed-keys">
        {isLink && (
          <a className="key is-main" href={item.linkUrl} target="_blank" rel="noopener noreferrer">
            {'打開'}
          </a>
        )}
        {item.hasFile && item.fileMime === 'application/pdf' && (
          <a className="key is-main" href={preview} target="_blank" rel="noopener noreferrer">
            {'打開'}
          </a>
        )}
        {item.hasFile && (
          <a className="key" href={download}>
            {'下載'}
          </a>
        )}
        {children}
      </div>
    </>
  );
}
