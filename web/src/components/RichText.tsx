'use client';

import type { ReactNode } from 'react';

const URL_RE = /(https?:\/\/[^\s<>"'`]+)/g;
const TRAILING_PUNCT_RE = /[),.;:!?，。；：！？、）」』】》]+$/;

/** Renders multiline text with safe, clickable http(s) links. */
export function RichText({ text }: { text: string }) {
  if (!text) return null;
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  const re = new RegExp(URL_RE.source, 'g');

  while ((match = re.exec(text)) !== null) {
    const start = match.index;
    const rawUrl = match[0];
    if (start > lastIndex) {
      parts.push(text.slice(lastIndex, start));
    }
    const trimmed = rawUrl.replace(TRAILING_PUNCT_RE, '');
    const trailing = rawUrl.slice(trimmed.length);
    if (trimmed) {
      parts.push(
        <a
          key={`url-${start}`}
          href={trimmed}
          target="_blank"
          rel="noopener noreferrer"
          className="rich-link"
        >
          {trimmed}
        </a>
      );
    }
    if (trailing) {
      parts.push(trailing);
    }
    lastIndex = start + rawUrl.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }

  return <>{parts}</>;
}
