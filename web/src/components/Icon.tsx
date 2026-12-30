import { ICONS, type IconName } from './iconPaths';

export type ExtraIconName =
  | 'sun'
  | 'moon'
  | 'monitor'
  | 'file'
  | 'chevronUp'
  | 'slides'
  | 'upload'
  | 'download'
  | 'link'
  | 'external'
  | 'play'
  | 'key'
  | 'lock'
  | 'music'
  | 'skip'
  | 'pause'
  | 'volume'
  | 'volumeMute'
  | 'fullscreen'
  | 'fullscreenExit'
  | 'panelRight'
  | 'search'
  | 'refresh'
  | 'more'
  | 'clipboard'
  | 'glow'
  | 'lyrics'
  | 'mic'
  | 'stop'
  | 'qr';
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
  slides: [
    'M2.8 4.2h14.4M3.8 4.2v8.2a1.3 1.3 0 0 0 1.3 1.3h9.8a1.3 1.3 0 0 0 1.3-1.3V4.2',
    'M10 13.7v3.1M7.2 16.8h5.6M7.2 8.2h5.6M7.2 10.7h3.5',
  ],
  upload: [
    'M10 12.8V4.2M6.8 7.4 10 4.2l3.2 3.2',
    'M4 13.2v2a1.3 1.3 0 0 0 1.3 1.3h9.4A1.3 1.3 0 0 0 16 15.2v-2',
  ],
  download: [
    'M10 4.2v8.6M6.8 9.6 10 12.8l3.2-3.2',
    'M4 13.2v2a1.3 1.3 0 0 0 1.3 1.3h9.4A1.3 1.3 0 0 0 16 15.2v-2',
  ],
  link: [
    'M8.5 11.5 11.5 8.5',
    'M7.4 12.6a2.8 2.8 0 0 1-4-4l2.1-2.1a2.8 2.8 0 0 1 4 0',
    'M12.6 7.4a2.8 2.8 0 0 1 4 4l-2.1 2.1a2.8 2.8 0 0 1-4 0',
  ],
  external: [
    'M11.5 4.2h4.3v4.3M15.8 4.2l-6.2 6.2',
    'M14.5 11.5v3.2a1.1 1.1 0 0 1-1.1 1.1H5.3a1.1 1.1 0 0 1-1.1-1.1V6.6a1.1 1.1 0 0 1 1.1-1.1h3.2',
  ],
  play: [
    'M7.2 5.4 14.8 10l-7.6 4.6V5.4Z',
  ],
  key: [
    'M7.2 13.2a3.6 3.6 0 1 1 2.6-6.1l6.7 0v2.4h-2v2h-2v-2H9.8a3.6 3.6 0 0 1-2.6 3.7Z',
    'M6.6 9.6h.1',
  ],
  lock: [
    'M5.5 9.2h9a1.2 1.2 0 0 1 1.2 1.2v5a1.2 1.2 0 0 1-1.2 1.2h-9a1.2 1.2 0 0 1-1.2-1.2v-5a1.2 1.2 0 0 1 1.2-1.2Z',
    'M7.2 9.2V6.8a2.8 2.8 0 0 1 5.6 0v2.4',
  ],
  music: [
    'M7.5 14.2a2.1 2.1 0 1 1-4.2 0 2.1 2.1 0 0 1 4.2 0Z',
    'M16.5 12.6a2.1 2.1 0 1 1-4.2 0 2.1 2.1 0 0 1 4.2 0Z',
    'M7.5 14.2V5.3l9-1.8v9.1',
  ],
  skip: [
    'M5 5.4 12.2 10 5 14.6V5.4Z',
    'M15 5.2v9.6',
  ],
  pause: [
    'M7.2 5.2v9.6',
    'M12.8 5.2v9.6',
  ],
  volume: [
    'M4 8.2h2.8l3.7-3v9.6l-3.7-3H4V8.2Z',
    'M13.3 7.6a3.4 3.4 0 0 1 0 4.8',
    'M15.4 5.6a6.2 6.2 0 0 1 0 8.8',
  ],
  volumeMute: [
    'M4 8.2h2.8l3.7-3v9.6l-3.7-3H4V8.2Z',
    'M13.2 8l3.4 3.4M16.6 8l-3.4 3.4',
  ],
  fullscreen: [
    'M4.2 7.5V4.8a.6.6 0 0 1 .6-.6h2.7',
    'M15.8 7.5V4.8a.6.6 0 0 0-.6-.6h-2.7',
    'M4.2 12.5v2.7a.6.6 0 0 0 .6.6h2.7',
    'M15.8 12.5v2.7a.6.6 0 0 1-.6.6h-2.7',
  ],
  fullscreenExit: [
    'M7.5 4.2v2.7a.6.6 0 0 1-.6.6H4.2',
    'M12.5 4.2v2.7a.6.6 0 0 0 .6.6h2.7',
    'M7.5 15.8v-2.7a.6.6 0 0 0-.6-.6H4.2',
    'M12.5 15.8v-2.7a.6.6 0 0 1 .6-.6h2.7',
  ],
  panelRight: [
    'M3.5 4.8A1.3 1.3 0 0 1 4.8 3.5h10.4a1.3 1.3 0 0 1 1.3 1.3v10.4a1.3 1.3 0 0 1-1.3 1.3H4.8a1.3 1.3 0 0 1-1.3-1.3V4.8Z',
    'M12.2 3.5v13',
  ],
  search: [
    'M9.2 14.2a5 5 0 1 1 0-10 5 5 0 0 1 0 10Z',
    'M13 13l3.2 3.2',
  ],
  refresh: [
    'M15.8 8.2A6 6 0 1 0 14.6 13.6',
    'M15.8 4.4v3.8H12',
  ],
  more: [
    'M5 10h.01',
    'M10 10h.01',
    'M15 10h.01',
  ],
  clipboard: [
    'M7.4 4.2H5.6a1.3 1.3 0 0 0-1.3 1.3v10a1.3 1.3 0 0 0 1.3 1.3h8.8a1.3 1.3 0 0 0 1.3-1.3v-10a1.3 1.3 0 0 0-1.3-1.3h-1.8',
    'M7.6 3.2h4.8a.8.8 0 0 1 .8.8v1.2a.8.8 0 0 1-.8.8H7.6a.8.8 0 0 1-.8-.8V4a.8.8 0 0 1 .8-.8Z',
  ],
  glow: [
    'M10 3.2c.6 3.5 3.3 6.2 6.8 6.8-3.5.6-6.2 3.3-6.8 6.8-.6-3.5-3.3-6.2-6.8-6.8 3.5-.6 6.2-3.3 6.8-6.8Z',
    'M15.4 4.2v2M14.4 5.2h2',
  ],
  lyrics: [
    'M4.5 4.2h11a1.5 1.5 0 0 1 1.5 1.5v7.6a1.5 1.5 0 0 1-1.5 1.5H9.2l-3.2 2.4v-2.4H4.5A1.5 1.5 0 0 1 3 13.3V5.7a1.5 1.5 0 0 1 1.5-1.5Z',
    'M6.6 8.2h6.8M6.6 11.2h4.4',
  ],
  mic: [
    'M10 3.2a2.5 2.5 0 0 1 2.5 2.5v4a2.5 2.5 0 0 1-5 0v-4A2.5 2.5 0 0 1 10 3.2Z',
    'M5.5 9.6a4.5 4.5 0 0 0 9 0M10 14.1v2.7M7.6 16.8h4.8',
  ],
  stop: [
    'M6 6h8a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Z',
  ],
  qr: [
    'M3.5 3.5h4.5v4.5H3.5zM12 3.5h4.5v4.5H12zM3.5 12h4.5v4.5H3.5z',
    'M12 12h1.8v1.8H12zM14.8 12h1.7v1.7M12 15h4.5v1.5',
  ],
};

/** Nav icons that share the dock/sidebar alongside hand-drawn icons use slightly fuller strokes and solid active fills. */
const NAV_WEIGHT_ICONS = new Set<ExtraIconName>(['slides', 'music', 'monitor']);

const EXTRA_FILLED_ICONS: Partial<Record<ExtraIconName, { fills: { d: string; evenOdd?: boolean }[]; strokes?: string[] }>> = {
  slides: {
    fills: [
      {
        d: 'M3.5 4.4h13v8a1.4 1.4 0 0 1-1.4 1.4H4.9a1.4 1.4 0 0 1-1.4-1.4v-8ZM6.8 7.5a.7.7 0 0 0 0 1.4h6.4a.7.7 0 0 0 0-1.4H6.8Zm0 2.7a.7.7 0 0 0 0 1.4h4a.7.7 0 0 0 0-1.4h-4Z',
        evenOdd: true,
      },
    ],
    strokes: ['M2.6 4.2h14.8', 'M10 13.8v3', 'M7.2 16.8h5.6'],
  },
  music: {
    fills: [
      { d: 'M7.6 14.3a2.3 2.3 0 1 1-4.6 0 2.3 2.3 0 0 1 4.6 0Z' },
      { d: 'M16.7 12.6a2.3 2.3 0 1 1-4.6 0 2.3 2.3 0 0 1 4.6 0Z' },
      { d: 'M6.8 5.1 16.7 3.1v2.8L6.8 7.9V5.1Z' },
    ],
    strokes: ['M7.5 14.2V5.4', 'M16.2 12.6V3.9'],
  },
  monitor: {
    fills: [
      { d: 'M3.3 4.8A1.5 1.5 0 0 1 4.8 3.3h10.4a1.5 1.5 0 0 1 1.5 1.5v7.4a1.5 1.5 0 0 1-1.5 1.5H4.8a1.5 1.5 0 0 1-1.5-1.5V4.8Z' },
    ],
    strokes: ['M7.2 16.5h5.6', 'M10 13.5v3'],
  },
};

export function Icon({ name, filled = false }: { name: AnyIconName; filled?: boolean }) {
  if (name in EXTRA_ICONS) {
    const extraName = name as ExtraIconName;
    const filledSpec = filled ? EXTRA_FILLED_ICONS[extraName] : undefined;
    if (filledSpec) {
      return (
        <svg className="icon" data-icon={name} viewBox="0 0 20 20" fill="none" aria-hidden="true">
          {filledSpec.fills.map((item, i) => (
            <path key={`f-${i}`} d={item.d} fill="currentColor" fillRule={item.evenOdd ? 'evenodd' : undefined} clipRule={item.evenOdd ? 'evenodd' : undefined} />
          ))}
          {filledSpec.strokes?.map((d, i) => (
            <path key={`s-${i}`} d={d} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          ))}
        </svg>
      );
    }
    const strokes = EXTRA_ICONS[extraName];
    const strokeWidth = NAV_WEIGHT_ICONS.has(extraName) ? '1.75' : '1.5';
    return (
      <svg className="icon" data-icon={name} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {strokes.map((d, i) => <path key={i} d={d} />)}
      </svg>
    );
  }
  const paths: { line: string; filled?: string } = ICONS[name as IconName];
  return (
    <svg className="icon" data-icon={name} viewBox="0 0 20 20" aria-hidden="true">
      <path fill="currentColor" d={filled && paths.filled ? paths.filled : paths.line} />
    </svg>
  );
}
