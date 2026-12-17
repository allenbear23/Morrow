import { ICONS, type IconName } from './iconPaths';

export type ExtraIconName = 'sun' | 'moon' | 'monitor' | 'file' | 'chevronUp';
export type AnyIconName = IconName | ExtraIconName;

const EXTRA_ICONS: Record<ExtraIconName, string[]> = {
  sun: [
    'M10 3.2v1.6M10 15.2v1.6M3.2 10h1.6M15.2 10h1.6M5.2 5.2l1.1 1.1M13.7 13.7l1.1 1.1M14.8 5.2l-1.1 1.1M6.3 13.7l-1.1 1.1',
    'M10 6.8a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4Z',
  ],
  moon: [
    'M14.9 12.1a5.4 5.4 0 0 1-7-7 5.6 5.6 0 1 0 7 7Z',
  ],
  monitor: [
    'M3.5 4.8A1.3 1.3 0 0 1 4.8 3.5h10.4a1.3 1.3 0 0 1 1.3 1.3v7.4a1.3 1.3 0 0 1-1.3 1.3H4.8a1.3 1.3 0 0 1-1.3-1.3V4.8Z',
    'M7.2 16.5h5.6M10 13.5v3',
  ],
  file: [
    'M5.5 3.2h6l3.5 3.5v9.8a1 1 0 0 1-1 1H5.5a1 1 0 0 1-1-1V4.2a1 1 0 0 1 1-1Z',
    'M11.5 3.2v3.5H15M7.3 10.2h5.4M7.3 13h3.8',
  ],
  chevronUp: [
    'M5.5 12.2 10 7.7l4.5 4.5',
  ],
};

export function Icon({ name, filled = false }: { name: AnyIconName; filled?: boolean }) {
  if (name in EXTRA_ICONS) {
    const strokes = EXTRA_ICONS[name as ExtraIconName];
    return (
      <svg className="icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {strokes.map((d, i) => <path key={i} d={d} />)}
      </svg>
    );
  }
  const paths: { line: string; filled?: string } = ICONS[name as IconName];
  return (
    <svg className="icon" viewBox="0 0 20 20" aria-hidden="true">
      <path fill="currentColor" d={filled && paths.filled ? paths.filled : paths.line} />
    </svg>
  );
}
