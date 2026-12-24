import type { PresentationSession, PresentationSubmission, QuickSlide } from '@shared/contracts';
import {
  buildBatchZipEntryName,
  buildQuickSlideZipEntryName,
  deskQuickSlideFileUrl,
  deskSubmissionFileUrl,
  quickSlideDisplayWho,
  quickSlideFileUrl,
  slideFileUrl,
  submissionDisplayWho,
} from '../../lib/slides';

/** One thing that was handed in, for a report or freely, so both are drawn and changed the same way. */
export type Entry = {
  id: number;
  item: PresentationSubmission | QuickSlide;
  who: string;
  members: string;
  /** Where it is changed and deleted. */
  path: string;
  preview: string;
  download: string;
  zipName: string;
};

export type Filter = 'all' | 'pending' | 'presented';

/** `desk` is the class computer, which reaches the same files with a short key and no account. */
export function quickEntry(slide: QuickSlide, index: number, place: 'admin' | 'desk'): Entry {
  const url = place === 'desk' ? deskQuickSlideFileUrl : quickSlideFileUrl;
  return {
    id: slide.id,
    item: slide,
    who: quickSlideDisplayWho(slide),
    members: '',
    path: place === 'desk' ? `/api/classroom-desk/quick-slides/${slide.id}` : `/api/quick-slides/${slide.id}`,
    preview: url(slide.id, { inline: true }),
    download: url(slide.id),
    zipName: buildQuickSlideZipEntryName(slide, index),
  };
}

export function reportEntry(report: PresentationSession, sub: PresentationSubmission, place: 'admin' | 'desk'): Entry {
  const url = place === 'desk' ? deskSubmissionFileUrl : slideFileUrl;
  return {
    id: sub.id,
    item: sub,
    who: submissionDisplayWho(sub, report.mode),
    members: sub.membersText,
    path: `/api/${place === 'desk' ? 'classroom-desk/' : ''}presentations/${report.id}/submissions/${sub.id}`,
    preview: url(report.id, sub.id, { inline: true }),
    download: url(report.id, sub.id),
    zipName: buildBatchZipEntryName(report, sub),
  };
}

export function findEntries(entries: Entry[], filter: Filter, query: string): Entry[] {
  const words = query.trim().toLowerCase();
  return entries.filter(({ item, who, members }) => {
    if (filter !== 'all' && item.presented !== (filter === 'presented')) return false;
    if (!words) return true;
    return [who, item.displayName, members, item.title, item.fileName, item.linkUrl, item.note].join(' ').toLowerCase().includes(words);
  });
}
