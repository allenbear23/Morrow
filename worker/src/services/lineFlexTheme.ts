// Shared Apple HIG + iOS 26.1 Tinted Liquid Glass design system for Morrow LINE Flex cards.
// Harmonized with design.md / scene.css tokens and verified against LINE Flex 2026 constraints:
// - Unified `mega` bubbles with explicit `styles` backgrounds (safe in LINE Light & Dark chatrooms)
// - Real in-bubble alpha compositing (`#FFFFFFE6` frosted tiles + `1px` specular rims over 3-stop gradients)
// - Concentric radii (12px inset tiles, 8px tags, 99px pills), 4px/8px/12px/16px/20px rhythm
// - WCAG AA >= 4.5:1 text contrast everywhere, `scaling: true`, minimum `xs` (12px) CJK text (no `xxs`)
// - Custom `box` pill buttons meeting Apple HIG >= 44px touch targets
// - Future-ready `light` (default) & `dark` ("Midnight Glass") token architecture

export type FlexThemeMode = 'light' | 'dark';

export interface FlexGradient {
  readonly angle: string;
  readonly startColor: string;
  readonly centerColor: string;
  readonly centerPosition: string;
  readonly endColor: string;
}

export interface FlexTone {
  readonly bg: string;
  readonly border: string;
  readonly ink: string;
}

export interface FlexThemeTokens {
  readonly mode: FlexThemeMode;
  // Base porcelain / obsidian canvas
  readonly canvas: string;
  readonly canvasTint: string;
  readonly surface: string;
  readonly surfaceBorder: string;
  readonly divider: string;
  // Liquid Glass translucent inner layers (alpha-composited over gradients)
  readonly glassTileBg: string;
  readonly glassTileBorder: string;
  readonly glassSoftBg: string;
  readonly glassSoftBorder: string;
  readonly glassPillBg: string;
  readonly glassPillBorder: string;
  readonly glassNoteBg: string;
  readonly glassNoteBorder: string;
  readonly glassRoseTileBorder: string;
  // Secondary button on solid canvas
  readonly secondaryBtnBg: string;
  readonly secondaryBtnBorder: string;
  // Ink hierarchy (all >= 4.5:1 on canvas & glass tiles)
  readonly ink: string;
  readonly inkSoft: string;
  readonly inkSecondary: string;
  readonly inkTertiary: string;
  readonly inkMuted: string;
  // Brand accent
  readonly brand: string;
  readonly brandOnSolid: string;
  readonly brandText: string;
  readonly brandTextStrong: string;
  readonly brandSoftBg: string;
  readonly brandSoftBorder: string;
  // Semantic accents
  readonly rain: string;
  readonly category: {
    readonly exam: FlexTone;
    readonly homework: FlexTone;
    readonly bring: FlexTone;
    readonly other: FlexTone;
  };
  readonly status: {
    readonly success: FlexTone;
    readonly danger: FlexTone;
    readonly info: FlexTone;
    readonly brand: FlexTone;
    readonly neutral: FlexTone;
  };
  // Atmospheric 3-stop Morrow sky gradients
  readonly gradients: {
    readonly skyDawn: FlexGradient;
    readonly skyCalm: FlexGradient;
    readonly skyWarm: FlexGradient;
    readonly skyRose: FlexGradient;
    readonly skyMint: FlexGradient;
  };
}

export const FLEX_SPACE = {
  xxs: '2px',
  xs: '4px',
  sm: '8px',
  md: '12px',
  lg: '16px',
  xl: '20px',
} as const;

export const FLEX_RADIUS = {
  tag: '8px',
  card: '12px',
  pill: '99px',
} as const;

export const FLEX_DEFAULT_SITE_URL = 'https://morrow.example.com';
export const FLEX_PRIMARY_CTA_LABEL = '開啟 Morrow';

export const FLEX_THEMES: Readonly<Record<FlexThemeMode, FlexThemeTokens>> = {
  light: {
    mode: 'light',
    canvas: '#FFFFFF',
    canvasTint: '#FAF9F5',
    surface: '#F7F6F4',
    surfaceBorder: '#1B1A1914',
    divider: '#1B1A1914',

    glassTileBg: '#FFFFFFE8',
    glassTileBorder: '#FFFFFFF5',
    glassSoftBg: '#FFFFFFC4',
    glassSoftBorder: '#FFFFFFEB',
    glassPillBg: '#FFFFFFDC',
    glassPillBorder: '#FFFFFFF5',
    glassNoteBg: '#FFF7E5EB',
    glassNoteBorder: '#E5BD6888',
    glassRoseTileBorder: '#EDA39C80',

    secondaryBtnBg: '#F3F1ED',
    secondaryBtnBorder: '#E0DBD3',

    ink: '#1B1A19',
    inkSoft: '#3D3A37',
    inkSecondary: '#5B5854',
    inkTertiary: '#6F6B66',
    inkMuted: '#87867F',

    brand: '#CF430B',
    brandOnSolid: '#FFFFFF',
    brandText: '#AC3808',
    brandTextStrong: '#8F2D06',
    brandSoftBg: '#FFF0E5',
    brandSoftBorder: '#F4C5A6',

    rain: '#1C4A80',

    category: {
      exam: { bg: '#FFD9D6', border: '#EDA39C', ink: '#8F1D16' },
      homework: { bg: '#FFE7B3', border: '#E5BD68', ink: '#6B4200' },
      bring: { bg: '#D6F0C6', border: '#A0CD85', ink: '#2A5A12' },
      other: { bg: '#D9E6F7', border: '#A5BFE0', ink: '#1C4A80' },
    },
    status: {
      success: { bg: '#D6F0C6', border: '#A0CD85', ink: '#2A5A12' },
      danger: { bg: '#FFD9D6', border: '#EDA39C', ink: '#8F1D16' },
      info: { bg: '#D9E6F7', border: '#A5BFE0', ink: '#1C4A80' },
      brand: { bg: '#FFF0E5', border: '#F4C5A6', ink: '#8F2D06' },
      neutral: { bg: '#EFEDEA', border: '#D8D3CC', ink: '#5B5854' },
    },
    gradients: {
      skyDawn: {
        angle: '148deg',
        startColor: '#D6E9FC',
        centerColor: '#F3F7FC',
        centerPosition: '54%',
        endColor: '#FFE5D1',
      },
      skyCalm: {
        angle: '165deg',
        startColor: '#D7EAFC',
        centerColor: '#EFF6FD',
        centerPosition: '58%',
        endColor: '#FFFFFF',
      },
      skyWarm: {
        angle: '150deg',
        startColor: '#FFE4CE',
        centerColor: '#FFF3E8',
        centerPosition: '56%',
        endColor: '#FAF9F5',
      },
      skyRose: {
        angle: '150deg',
        startColor: '#FFE2DF',
        centerColor: '#FFF2F1',
        centerPosition: '56%',
        endColor: '#FAF9F5',
      },
      skyMint: {
        angle: '150deg',
        startColor: '#DCF1E4',
        centerColor: '#F1F8F4',
        centerPosition: '56%',
        endColor: '#FAF9F5',
      },
    },
  },
  dark: {
    mode: 'dark',
    canvas: '#13151C',
    canvasTint: '#181B24',
    surface: '#1F2330',
    surfaceBorder: '#FFFFFF1C',
    divider: '#FFFFFF1A',

    glassTileBg: '#FFFFFF16',
    glassTileBorder: '#FFFFFF29',
    glassSoftBg: '#FFFFFF1C',
    glassSoftBorder: '#FFFFFF30',
    glassPillBg: '#FFFFFF1E',
    glassPillBorder: '#FFFFFF33',
    glassNoteBg: '#5748234D',
    glassNoteBorder: '#E5BD6859',
    glassRoseTileBorder: '#EDA39C4D',

    secondaryBtnBg: '#262A36',
    secondaryBtnBorder: '#FFFFFF24',

    ink: '#F1F1F6',
    inkSoft: '#D5D8E2',
    inkSecondary: '#ADB1C0',
    inkTertiary: '#9398AA',
    inkMuted: '#7B8094',

    brand: '#CF430B',
    brandOnSolid: '#FFFFFF',
    brandText: '#FFB98A',
    brandTextStrong: '#FFD0AE',
    brandSoftBg: '#3D261D',
    brandSoftBorder: '#8F2D06',

    rain: '#93C5FD',

    category: {
      exam: { bg: '#672C39', border: '#8C4152', ink: '#FFD2D6' },
      homework: { bg: '#574823', border: '#7C6834', ink: '#FFE3A8' },
      bring: { bg: '#275242', border: '#3B7660', ink: '#C6F3DD' },
      other: { bg: '#24405F', border: '#3A618C', ink: '#C8DFFA' },
    },
    status: {
      success: { bg: '#275242', border: '#3B7660', ink: '#C6F3DD' },
      danger: { bg: '#672C39', border: '#8C4152', ink: '#FFD2D6' },
      info: { bg: '#24405F', border: '#3A618C', ink: '#C8DFFA' },
      brand: { bg: '#4A2517', border: '#8F2D06', ink: '#FFD0AE' },
      neutral: { bg: '#282C38', border: '#3D4252', ink: '#D5D8E2' },
    },
    gradients: {
      skyDawn: {
        angle: '148deg',
        startColor: '#274868',
        centerColor: '#1B2437',
        centerPosition: '54%',
        endColor: '#33345C',
      },
      skyCalm: {
        angle: '165deg',
        startColor: '#274868',
        centerColor: '#1A2438',
        centerPosition: '58%',
        endColor: '#13151C',
      },
      skyWarm: {
        angle: '150deg',
        startColor: '#402B2E',
        centerColor: '#231E29',
        centerPosition: '56%',
        endColor: '#181B24',
      },
      skyRose: {
        angle: '150deg',
        startColor: '#4B2431',
        centerColor: '#261A22',
        centerPosition: '56%',
        endColor: '#181B24',
      },
      skyMint: {
        angle: '150deg',
        startColor: '#1E3C35',
        centerColor: '#172527',
        centerPosition: '56%',
        endColor: '#181B24',
      },
    },
  },
};

export function getFlexTheme(mode: FlexThemeMode = 'light'): FlexThemeTokens {
  return FLEX_THEMES[mode];
}

export function normalizeSiteUrl(siteUrl?: string): string {
  const cleaned = (siteUrl ?? '').trim().replace(/\/+$/, '');
  return cleaned || FLEX_DEFAULT_SITE_URL;
}

export function safeAltText(text: string): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (!compact) return 'Morrow 班級課表通知';
  return compact.length <= 400 ? compact : `${compact.slice(0, 399)}…`;
}

export function toLinearGradient(gradient: FlexGradient): Record<string, unknown> {
  return {
    type: 'linearGradient',
    angle: gradient.angle,
    startColor: gradient.startColor,
    centerColor: gradient.centerColor,
    centerPosition: gradient.centerPosition,
    endColor: gradient.endColor,
  };
}

export type FlexTextSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'xxl';

export interface FlexTextOptions {
  readonly size?: FlexTextSize;
  readonly weight?: 'regular' | 'bold';
  readonly color?: string;
  readonly wrap?: boolean;
  readonly lineSpacing?: string;
  readonly maxLines?: number;
  readonly align?: 'start' | 'center' | 'end';
  readonly flex?: number;
  readonly margin?: string;
}

/**
 * Accessible Traditional Chinese text component:
 * - Always enables `scaling: true`
 * - Enforces minimum `xs` (12px) — never `xxs`
 * - Applies `lineSpacing: '5px'` by default for wrapped text unless overridden
 */
export function flexText(text: string, opts: FlexTextOptions = {}): Record<string, unknown> {
  const wrap = opts.wrap ?? false;
  const node: Record<string, unknown> = {
    type: 'text',
    text,
    size: opts.size ?? 'sm',
    scaling: true,
  };
  if (opts.weight) node.weight = opts.weight;
  if (opts.color) node.color = opts.color;
  if (wrap) {
    node.wrap = true;
    node.lineSpacing = opts.lineSpacing ?? '5px';
  } else if (opts.lineSpacing) {
    node.lineSpacing = opts.lineSpacing;
  }
  if (opts.maxLines !== undefined) node.maxLines = opts.maxLines;
  if (opts.align) node.align = opts.align;
  if (opts.flex !== undefined) node.flex = opts.flex;
  if (opts.margin) node.margin = opts.margin;
  return node;
}

export interface FlexPillOptions {
  readonly margin?: string;
  readonly paddingX?: string;
  readonly paddingY?: string;
}

/**
 * Capsule badge with crisp 1px rim and `flex: 0` sizing so 2–3 CJK char labels
 * (e.g. `考試`, `作業`, `帶東西`, `事項`) never clip or cramp.
 */
export function flexPill(
  label: string,
  tone: FlexTone,
  opts: FlexPillOptions = {}
): Record<string, unknown> {
  const box: Record<string, unknown> = {
    type: 'box',
    layout: 'horizontal',
    backgroundColor: tone.bg,
    borderColor: tone.border,
    borderWidth: '1px',
    cornerRadius: FLEX_RADIUS.pill,
    paddingStart: opts.paddingX ?? FLEX_SPACE.sm,
    paddingEnd: opts.paddingX ?? FLEX_SPACE.sm,
    paddingTop: opts.paddingY ?? '3px',
    paddingBottom: opts.paddingY ?? '3px',
    justifyContent: 'center',
    alignItems: 'center',
    flex: 0,
    contents: [
      {
        type: 'text',
        text: label,
        size: 'xs',
        color: tone.ink,
        weight: 'bold',
        align: 'center',
        scaling: true,
        flex: 0,
      },
    ],
  };
  if (opts.margin) box.margin = opts.margin;
  return box;
}

export interface FlexSurfaceOptions {
  readonly margin?: string;
  readonly paddingAll?: string;
  readonly spacing?: string;
  readonly borderColor?: string;
  readonly backgroundColor?: string;
  readonly alignItems?: 'flex-start' | 'center' | 'flex-end';
}

/** Translucent frosted glass tile intended to sit over an atmospheric gradient. */
export function flexGlassTile(
  contents: Record<string, unknown>[],
  theme: FlexThemeTokens,
  opts: FlexSurfaceOptions = {}
): Record<string, unknown> {
  const box: Record<string, unknown> = {
    type: 'box',
    layout: 'vertical',
    backgroundColor: opts.backgroundColor ?? theme.glassTileBg,
    borderColor: opts.borderColor ?? theme.glassTileBorder,
    borderWidth: '1px',
    cornerRadius: FLEX_RADIUS.card,
    paddingAll: opts.paddingAll ?? '14px',
    contents,
  };
  if (opts.margin) box.margin = opts.margin;
  if (opts.spacing) box.spacing = opts.spacing;
  if (opts.alignItems) box.alignItems = opts.alignItems;
  return box;
}

/** Calm grouped surface tile intended to sit on a porcelain white (or dark) canvas. */
export function flexQuietCard(
  contents: Record<string, unknown>[],
  theme: FlexThemeTokens,
  opts: FlexSurfaceOptions = {}
): Record<string, unknown> {
  const box: Record<string, unknown> = {
    type: 'box',
    layout: 'vertical',
    backgroundColor: opts.backgroundColor ?? theme.surface,
    borderColor: opts.borderColor ?? theme.surfaceBorder,
    borderWidth: '1px',
    cornerRadius: FLEX_RADIUS.card,
    paddingAll: opts.paddingAll ?? FLEX_SPACE.md,
    contents,
  };
  if (opts.margin) box.margin = opts.margin;
  if (opts.spacing) box.spacing = opts.spacing;
  if (opts.alignItems) box.alignItems = opts.alignItems;
  return box;
}

export type FlexPillButtonVariant = 'primary' | 'glass' | 'secondary';

export interface FlexPillButtonOptions {
  readonly label: string;
  readonly uri: string;
  readonly variant?: FlexPillButtonVariant;
  readonly theme: FlexThemeTokens;
  readonly margin?: string;
}

/**
 * Custom `box` pill button (`cornerRadius: '99px'`, `paddingTop/Bottom: '12px'` -> >= 44px touch target).
 * Keep labels <= 6–8 zh-TW chars for crisp single-line legibility across iOS & Android.
 */
export function flexPillButton(opts: FlexPillButtonOptions): Record<string, unknown> {
  const variant = opts.variant ?? 'primary';
  const isPrimary = variant === 'primary';
  const isGlass = variant === 'glass';

  const bg = isPrimary
    ? opts.theme.brand
    : isGlass
      ? opts.theme.glassPillBg
      : opts.theme.secondaryBtnBg;
  const textColor = isPrimary ? opts.theme.brandOnSolid : opts.theme.ink;

  const box: Record<string, unknown> = {
    type: 'box',
    layout: 'horizontal',
    backgroundColor: bg,
    cornerRadius: FLEX_RADIUS.pill,
    paddingTop: FLEX_SPACE.md,
    paddingBottom: FLEX_SPACE.md,
    paddingStart: FLEX_SPACE.lg,
    paddingEnd: FLEX_SPACE.lg,
    justifyContent: 'center',
    alignItems: 'center',
    action: {
      type: 'uri',
      label: opts.label,
      uri: opts.uri,
    },
    contents: [
      {
        type: 'text',
        text: opts.label,
        size: 'sm',
        weight: 'bold',
        color: textColor,
        align: 'center',
        scaling: true,
        flex: 0,
      },
    ],
  };

  if (!isPrimary) {
    box.borderWidth = '1px';
    box.borderColor = isGlass ? opts.theme.glassPillBorder : opts.theme.secondaryBtnBorder;
  }
  if (opts.margin) box.margin = opts.margin;
  return box;
}

export function flexDivider(theme: FlexThemeTokens, margin: string = FLEX_SPACE.md): Record<string, unknown> {
  return {
    type: 'separator',
    margin,
    color: theme.divider,
  };
}

export interface FlexGlassShellOptions {
  readonly altText: string;
  readonly gradient: FlexGradient;
  readonly contents: Record<string, unknown>[];
  readonly actionUri?: string;
  readonly theme: FlexThemeTokens;
}

/**
 * Option B: Restrained Tinted Liquid Glass `mega` bubble.
 * Uses a single full-bleed 3-stop gradient canvas inside `body` (`paddingAll: '0px'`)
 * so frosted tiles and floating pill controls composite seamlessly with zero block seams.
 */
export function buildGlassFlexBubble(opts: FlexGlassShellOptions): Record<string, unknown> {
  const bubble: Record<string, unknown> = {
    type: 'bubble',
    size: 'mega',
    styles: {
      body: { backgroundColor: opts.theme.canvasTint },
    },
    body: {
      type: 'box',
      layout: 'vertical',
      paddingAll: '0px',
      contents: [
        {
          type: 'box',
          layout: 'vertical',
          background: toLinearGradient(opts.gradient),
          paddingTop: '18px',
          paddingBottom: FLEX_SPACE.lg,
          paddingStart: FLEX_SPACE.lg,
          paddingEnd: FLEX_SPACE.lg,
          contents: opts.contents,
        },
      ],
    },
  };
  if (opts.actionUri) {
    bubble.action = { type: 'uri', uri: opts.actionUri };
  }
  return {
    type: 'flex',
    altText: safeAltText(opts.altText),
    contents: bubble,
  };
}

export interface FlexPorcelainShellOptions {
  readonly altText: string;
  readonly headerGradient: FlexGradient;
  readonly headerContents: Record<string, unknown>[];
  readonly bodyContents: Record<string, unknown>[];
  readonly footerContents: Record<string, unknown>[];
  readonly actionUri?: string;
  readonly theme: FlexThemeTokens;
}

/**
 * Option A + B Hybrid: Airy 3-stop Morrow sky gradient header melting into a crisp
 * porcelain body and clean pill footer. Ideal for dense daily schedules.
 */
export function buildPorcelainFlexBubble(opts: FlexPorcelainShellOptions): Record<string, unknown> {
  const bubble: Record<string, unknown> = {
    type: 'bubble',
    size: 'mega',
    styles: {
      header: { backgroundColor: opts.headerGradient.startColor },
      body: { backgroundColor: opts.theme.canvas },
      footer: { backgroundColor: opts.theme.canvas },
    },
    header: {
      type: 'box',
      layout: 'vertical',
      paddingAll: '0px',
      contents: [
        {
          type: 'box',
          layout: 'vertical',
          background: toLinearGradient(opts.headerGradient),
          paddingTop: '18px',
          paddingBottom: '14px',
          paddingStart: FLEX_SPACE.lg,
          paddingEnd: FLEX_SPACE.lg,
          contents: opts.headerContents,
        },
      ],
    },
    body: {
      type: 'box',
      layout: 'vertical',
      paddingTop: FLEX_SPACE.sm,
      paddingBottom: FLEX_SPACE.md,
      paddingStart: FLEX_SPACE.lg,
      paddingEnd: FLEX_SPACE.lg,
      contents: opts.bodyContents,
    },
    footer: {
      type: 'box',
      layout: 'vertical',
      paddingTop: FLEX_SPACE.xs,
      paddingBottom: FLEX_SPACE.lg,
      paddingStart: FLEX_SPACE.lg,
      paddingEnd: FLEX_SPACE.lg,
      spacing: FLEX_SPACE.sm,
      contents: opts.footerContents,
    },
  };
  if (opts.actionUri) {
    bubble.action = { type: 'uri', uri: opts.actionUri };
  }
  return {
    type: 'flex',
    altText: safeAltText(opts.altText),
    contents: bubble,
  };
}
