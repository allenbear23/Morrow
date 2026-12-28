#!/usr/bin/env node
// Measure the static export in web/out for local web load-speed baselines.
//
// Deterministic: no timestamps, no network, no build. Every "gzip" number is
// zlib.gzipSync(data, { level: 9 }).length on the file bytes as shipped.
//
// Usage:
//   node scripts/measure-web.mjs [--json] [--out <dir>]
//   npm run measure:web [-- --json]
//
// Page mapping: index.html -> /, dir/index.html -> /dir/, anything else -> /file.
// Initial modern JS: <script src="/_next/static/....js"> without a noModule attribute.
// CSS: <link rel="stylesheet" href="..."> stylesheets plus inline <style> blocks
// in the page HTML (Next `experimental.inlineCss`). Inline blocks are reported as
// synthetic entries named `inline:<page>#<n>` and take part in CSS totals and
// the font estimate. Missing referenced assets make the script exit non-zero.
//
// Font slice estimate: sum of local font files whose @font-face unicode-range
// covers any codepoint in the visible <body> text. See FONT_ESTIMATE_NOTE.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { gzipSync } from 'node:zlib';

const ROOT = resolve(import.meta.dirname, '..');
const DEFAULT_OUT_DIR = resolve(ROOT, 'web/out');
const GZIP_LEVEL = 9;

const FONT_ESTIMATE_NOTE =
  'Font est. is an estimate: sum of local font files whose @font-face unicode-range matches any codepoint in visible <body> text, taking the first matching @font-face in CSS order (linked stylesheets and inline <style> blocks). It ignores CSS content strings, fonts loaded at runtime, and font-family fallback.';

const INLINE_CSS_NOTE =
  'CSS entries whose path looks like "inline:<page>#<n>" are <style> blocks embedded in that page HTML. Their rawBytes/gzipBytes cover the CSS text only (not the <style> tags). totals.css.gzipBytes = on-disk .css files + every inline block across pages (one per page that embeds it). An inline block that duplicates a stylesheet already counted on the same page (same data-href path or identical CSS text) is skipped.';

const USAGE =
  'Usage: node scripts/measure-web.mjs [--json] [--out <dir>]\n' +
  '  --json       print machine-readable JSON instead of the text report\n' +
  '  --out <dir>  measure another static export directory (default: web/out)\n' +
  '  --help       show this message\n';

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

let asJson = false;
let outArg = null;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i];
  if (arg === '--json') {
    asJson = true;
  } else if (arg === '--out' || arg.startsWith('--out=')) {
    const value = arg === '--out' ? argv[i + 1] : arg.slice('--out='.length);
    if (arg === '--out') i += 1;
    if (!value || value.startsWith('-')) {
      console.error(`measure-web: --out requires a directory\n${USAGE}`);
      process.exit(2);
    }
    outArg = value;
  } else if (arg === '--help' || arg === '-h') {
    process.stdout.write(USAGE);
    process.exit(0);
  } else {
    console.error(`measure-web: unknown argument "${arg}"\n${USAGE}`);
    process.exit(2);
  }
}

const OUT_DIR = outArg === null ? DEFAULT_OUT_DIR : resolve(process.cwd(), outArg);
const OUT_LABEL = outArg === null ? 'web/out' : outArg;

if (!existsSync(OUT_DIR) || !statSync(OUT_DIR).isDirectory()) {
  console.error(`measure-web: ${OUT_LABEL} not found. Build the web export first (npm run build:web).`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// File helpers
// ---------------------------------------------------------------------------

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function walk(dir, base = dir) {
  const files = [];
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => compareStrings(a.name, b.name));
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walk(full, base));
    } else if (entry.isFile()) {
      files.push({ abs: full, rel: relative(base, full).split(sep).join('/') });
    }
  }
  return files;
}

const rawCache = new Map();
const gzipCache = new Map();

function readCached(abs) {
  let buf = rawCache.get(abs);
  if (buf === undefined) {
    buf = readFileSync(abs);
    rawCache.set(abs, buf);
  }
  return buf;
}

function gzipBytes(abs) {
  let bytes = gzipCache.get(abs);
  if (bytes === undefined) {
    bytes = gzipSync(readCached(abs), { level: GZIP_LEVEL }).length;
    gzipCache.set(abs, bytes);
  }
  return bytes;
}

function rawSize(abs) {
  return statSync(abs).size;
}

// Raw and gzip sizes for an inline <style> block's CSS text. Cached by text so
// pages that embed identical CSS do not gzip it again.
const inlineStatsCache = new Map();

function inlineCssStats(text) {
  let stats = inlineStatsCache.get(text);
  if (stats === undefined) {
    const buffer = Buffer.from(text, 'utf8');
    stats = {
      rawBytes: buffer.length,
      gzipBytes: gzipSync(buffer, { level: GZIP_LEVEL }).length,
    };
    inlineStatsCache.set(text, stats);
  }
  return stats;
}

const missing = new Set();

function assetStats(abs, urlPath) {
  if (!existsSync(abs) || !statSync(abs).isFile()) {
    missing.add(urlPath);
    return null;
  }
  return {
    path: urlPath,
    rawBytes: rawSize(abs),
    gzipBytes: gzipBytes(abs),
  };
}

// Resolve a root-relative URL path (as emitted by the Next static export) to a
// file inside web/out. Returns null for external, data:, or escaping URLs.
function resolveLocalAsset(url) {
  if (!url) return null;
  const rawPath = url.split(/[?#]/, 1)[0];
  if (!rawPath.startsWith('/')) return null;
  let urlPath = rawPath;
  try {
    urlPath = decodeURIComponent(rawPath);
  } catch {
    // keep the raw path when it is not valid percent-encoding
  }
  const abs = resolve(OUT_DIR, '.' + urlPath);
  const rel = relative(OUT_DIR, abs);
  if (rel === '' || rel.startsWith('..') || rel.includes(`..${sep}`)) return null;
  return { abs, rel: rel.split(sep).join('/'), urlPath };
}

// ---------------------------------------------------------------------------
// Minimal HTML parsing (tag-level regexes, sufficient for Next static export)
// ---------------------------------------------------------------------------

function getAttr(attrs, name) {
  const re = new RegExp(
    `(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\x60]+))`,
    'i'
  );
  const match = re.exec(attrs);
  if (!match) return null;
  return match[1] ?? match[2] ?? match[3] ?? '';
}

function hasAttr(attrs, name) {
  // Blank out quoted values first so a value string can never look like an attribute.
  const withoutValues = attrs.replace(/"[^"]*"|'[^']*'/g, '""');
  return new RegExp(`(?:^|\\s)${name}(?=\\s|=|/|$)`, 'i').test(withoutValues);
}

function pagePathFor(rel) {
  if (rel === 'index.html') return '/';
  if (rel.endsWith('/index.html')) return '/' + rel.slice(0, -'index.html'.length);
  return '/' + rel;
}

function parsePage(file) {
  const htmlBuffer = readCached(file.abs);
  const html = htmlBuffer.toString('utf8');
  const page = pagePathFor(file.rel);
  const jsFiles = [];
  const cssFiles = [];
  const cssSources = [];
  const nomoduleFiles = [];
  const seenJs = new Set();
  const seenCss = new Set();
  const seenCssAssets = new Set();
  const seenLinkedCssText = new Set();
  const seenInlineCssText = new Set();
  const seenNomodule = new Set();
  let inlineCssIndex = 0;

  for (const match of html.matchAll(/<script\b([^>]*)>/gi)) {
    const attrs = match[1] ?? '';
    const src = getAttr(attrs, 'src');
    if (!src) continue;
    const local = resolveLocalAsset(src);
    if (!local) continue;
    if (!local.urlPath.startsWith('/_next/static/') || !local.urlPath.endsWith('.js')) continue;

    if (hasAttr(attrs, 'nomodule')) {
      if (seenNomodule.has(local.rel)) continue;
      seenNomodule.add(local.rel);
      const stats = assetStats(local.abs, local.urlPath);
      if (stats) nomoduleFiles.push(stats);
      continue;
    }

    if (seenJs.has(local.rel)) continue;
    seenJs.add(local.rel);
    const stats = assetStats(local.abs, local.urlPath);
    if (stats) jsFiles.push(stats);
  }

  // Linked stylesheets and inline <style> blocks, in document order so the font
  // estimate sees @font-face rules in the same order a browser would.
  for (const match of html.matchAll(
    /<link\b([^>]*)>|<style\b([^>]*)>([\s\S]*?)<\/style\s*>/gi
  )) {
    if (match[1] !== undefined) {
      const attrs = match[1];
      const rel = getAttr(attrs, 'rel');
      if (!rel || !rel.toLowerCase().split(/\s+/).includes('stylesheet')) continue;
      const href = getAttr(attrs, 'href');
      if (!href) continue;
      const local = resolveLocalAsset(href);
      if (!local || !local.urlPath.endsWith('.css')) continue;
      const text = readCached(local.abs).toString('utf8');
      // Symmetric with the inline branch: the same CSS text must not count twice.
      if (seenInlineCssText.has(text)) continue;
      if (seenCss.has(local.rel)) continue;
      seenCss.add(local.rel);
      seenCssAssets.add(local.rel);
      const stats = assetStats(local.abs, local.urlPath);
      if (stats) {
        cssFiles.push(stats);
        cssSources.push({ kind: 'file', path: stats.path });
        seenLinkedCssText.add(text);
      }
      continue;
    }

    const attrs = match[2] ?? '';
    const type = getAttr(attrs, 'type');
    if (type && !type.toLowerCase().trim().startsWith('text/css')) continue;
    const text = match[3] ?? '';
    if (text.trim() === '') continue;

    // React hoists inline CSS into <style data-precedence data-href="...">.
    // Use the referenced stylesheet paths only for dedupe, never as CSS files
    // (they may have been inlined instead of linked).
    const dataHref = getAttr(attrs, 'data-href') ?? getAttr(attrs, 'href');
    const hrefRels = [];
    if (dataHref) {
      for (const href of dataHref.split(/\s+/)) {
        const local = resolveLocalAsset(href);
        if (local && local.urlPath.endsWith('.css')) hrefRels.push(local.rel);
      }
    }
    if (hrefRels.length > 0 && hrefRels.every((rel) => seenCssAssets.has(rel))) continue;
    if (seenInlineCssText.has(text) || seenLinkedCssText.has(text)) continue;

    inlineCssIndex += 1;
    const path = `inline:${page}#${inlineCssIndex}`;
    const stats = inlineCssStats(text);
    cssFiles.push({ path, rawBytes: stats.rawBytes, gzipBytes: stats.gzipBytes });
    cssSources.push({ kind: 'inline', label: path, text });
    for (const rel of hrefRels) seenCssAssets.add(rel);
    seenInlineCssText.add(text);
  }

  return {
    page,
    file: file.rel,
    html: {
      rawBytes: htmlBuffer.length,
      gzipBytes: gzipBytes(file.abs),
    },
    htmlText: html,
    initialJs: {
      gzipBytes: jsFiles.reduce((sum, f) => sum + f.gzipBytes, 0),
      chunks: jsFiles.length,
      files: jsFiles,
    },
    css: {
      gzipBytes: cssFiles.reduce((sum, f) => sum + f.gzipBytes, 0),
      files: cssFiles,
    },
    cssSources,
    nomoduleFiles,
  };
}

// ---------------------------------------------------------------------------
// Optional font slice estimate (@font-face unicode-range vs visible text)
// ---------------------------------------------------------------------------

const ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  hellip: '\u2026',
  mdash: '\u2014',
  ndash: '\u2013',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
  middot: '\u00b7',
  bull: '\u2022',
  times: '\u00d7',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
  rarr: '\u2192',
  larr: '\u2190',
  uarr: '\u2191',
  darr: '\u2193',
  deg: '\u00b0',
  laquo: '\u00ab',
  raquo: '\u00bb',
  thinsp: '\u2009',
  ensp: '\u2002',
  emsp: '\u2003',
};

function decodeEntities(text) {
  return text
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (match, code) => {
      const cp = code[0].toLowerCase() === 'x' ? parseInt(code.slice(1), 16) : parseInt(code, 10);
      try {
        return String.fromCodePoint(cp);
      } catch {
        return match;
      }
    })
    .replace(/&([a-z][a-z0-9]+);/gi, (match, name) => ENTITIES[name.toLowerCase()] ?? match);
}

function visibleCodePoints(html) {
  const bodyMatch = /<body\b[^>]*>([\s\S]*)<\/body\s*>/i.exec(html);
  let text = bodyMatch ? bodyMatch[1] : html;
  text = text
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ');
  text = decodeEntities(text);
  const codepoints = new Set();
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp >= 0x20 && cp !== 0x7f) codepoints.add(cp);
  }
  return codepoints;
}

function parseUnicodeRange(value) {
  const ranges = [];
  for (const part of value.split(',')) {
    const token = part.trim();
    if (!/^u\+/i.test(token)) continue;
    const body = token.slice(2);
    const dash = body.indexOf('-');
    if (dash === -1) {
      if (body.includes('?')) {
        const lo = parseInt(body.replace(/\?/g, '0'), 16);
        const hi = parseInt(body.replace(/\?/g, 'F'), 16);
        if (Number.isFinite(lo) && Number.isFinite(hi)) ranges.push([lo, hi]);
      } else {
        const cp = parseInt(body, 16);
        if (Number.isFinite(cp)) ranges.push([cp, cp]);
      }
    } else {
      const lo = parseInt(body.slice(0, dash), 16);
      const hi = parseInt(body.slice(dash + 1), 16);
      if (Number.isFinite(lo) && Number.isFinite(hi)) ranges.push([lo, hi]);
    }
  }
  return ranges;
}

function parseFontFaces(cssText) {
  const faces = [];
  for (const match of cssText.matchAll(/@font-face\s*\{([^{}]*)\}/g)) {
    const body = match[1] ?? '';
    const rangeDecl = /unicode-range\s*:\s*([^;]+)/i.exec(body);
    const urlDecl = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/i.exec(body);
    if (!rangeDecl || !urlDecl) continue;
    const rawUrl = (urlDecl[1] ?? urlDecl[2] ?? urlDecl[3] ?? '').trim();
    const local = resolveLocalAsset(rawUrl);
    if (!local || !/\.(?:woff2?|ttf|otf)$/i.test(local.urlPath)) continue;
    const ranges = parseUnicodeRange(rangeDecl[1]);
    if (ranges.length === 0) continue;
    faces.push({ rel: local.rel, ranges });
  }
  return faces;
}

const facesCache = new Map();
const matcherCache = new Map();

// Concatenate CSS text in source order: linked files are read from web/out and
// inline <style> blocks use their embedded text.
function cssTextForSources(sources) {
  return sources
    .map((source) => {
      if (source.kind === 'inline') return source.text;
      return readCached(resolve(OUT_DIR, '.' + source.path)).toString('utf8');
    })
    .join('\n');
}

function fontFacesForCssText(cssText) {
  let faces = facesCache.get(cssText);
  if (faces === undefined) {
    faces = parseFontFaces(cssText);
    facesCache.set(cssText, faces);
  }
  return faces;
}

function fontMatcherForCssText(cssText) {
  let match = matcherCache.get(cssText);
  if (match === undefined) {
    const faces = fontFacesForCssText(cssText);
    const cpCache = new Map();
    match = (cp) => {
      if (cpCache.has(cp)) return cpCache.get(cp);
      let rel = null;
      outer: for (const face of faces) {
        for (const [lo, hi] of face.ranges) {
          if (cp >= lo && cp <= hi) {
            rel = face.rel;
            break outer;
          }
        }
      }
      cpCache.set(cp, rel);
      return rel;
    };
    matcherCache.set(cssText, match);
  }
  return match;
}

function estimateFontSlice(html, cssSources) {
  const match = fontMatcherForCssText(cssTextForSources(cssSources));
  const files = new Set();
  let bytes = 0;
  for (const cp of visibleCodePoints(html)) {
    const rel = match(cp);
    if (!rel || files.has(rel)) continue;
    const abs = resolve(OUT_DIR, rel);
    if (!existsSync(abs) || !statSync(abs).isFile()) {
      missing.add('/' + rel);
      continue;
    }
    files.add(rel);
    bytes += rawSize(abs);
  }
  return { bytes, files: [...files].sort(compareStrings) };
}

// ---------------------------------------------------------------------------
// Collect measurements
// ---------------------------------------------------------------------------

function htmlFilesToPages(files) {
  const result = [];
  for (const file of files) {
    if (!/\.html$/i.test(file.rel)) continue;
    result.push(parsePage(file));
  }
  return result;
}

const allFiles = walk(OUT_DIR);
const pages = htmlFilesToPages(allFiles);
pages.sort((a, b) => {
  if (a.page === '/') return -1;
  if (b.page === '/') return 1;
  return compareStrings(a.page, b.page);
});

const home = pages.find((p) => p.page === '/') ?? null;
for (const page of pages) {
  page.extraJsVsHome = home ? page.initialJs.gzipBytes - home.initialJs.gzipBytes : null;
  page.fontEstimate = estimateFontSlice(page.htmlText, page.cssSources);
}

// Nomodule polyfill: unique modules referenced with noModule on any page.
const nomoduleMap = new Map();
for (const page of pages) {
  for (const entry of page.nomoduleFiles) {
    if (!nomoduleMap.has(entry.path)) nomoduleMap.set(entry.path, entry);
  }
}
const nomoduleFiles = [...nomoduleMap.values()].sort((a, b) => compareStrings(a.path, b.path));
const nomoduleGzipBytes = nomoduleFiles.reduce((sum, f) => sum + f.gzipBytes, 0);

// Export totals.
let outputBytes = 0;
for (const file of allFiles) outputBytes += rawSize(file.abs);

const fontFiles = allFiles.filter(
  (f) => f.rel.startsWith('fonts/') && /\.(?:woff2?|ttf|otf)$/i.test(f.rel)
);
let fontBytes = 0;
for (const file of fontFiles) fontBytes += rawSize(file.abs);

const allCssFiles = allFiles.filter((f) => /\.css$/i.test(f.rel));
let allCssGzipBytes = 0;
for (const file of allCssFiles) allCssGzipBytes += gzipBytes(file.abs);

// Inline <style> blocks embedded in page HTML (one entry per block per page).
let inlineCssBlocks = 0;
let inlineCssGzipBytes = 0;
for (const page of pages) {
  for (const source of page.cssSources) {
    if (source.kind !== 'inline') continue;
    inlineCssBlocks += 1;
    inlineCssGzipBytes += inlineCssStats(source.text).gzipBytes;
  }
}

const allJsFiles = allFiles.filter((f) => /\.m?js$/i.test(f.rel));
let allJsGzipBytes = 0;
for (const file of allJsFiles) allJsGzipBytes += gzipBytes(file.abs);

// Font files actually declared by @font-face in the exported CSS (on-disk CSS
// files plus inline <style> blocks in the page HTML).
const referencedFontRels = new Set();
for (const file of allCssFiles) {
  const cssText = readCached(file.abs).toString('utf8');
  for (const face of fontFacesForCssText(cssText)) referencedFontRels.add(face.rel);
}
for (const page of pages) {
  for (const source of page.cssSources) {
    if (source.kind !== 'inline') continue;
    for (const face of fontFacesForCssText(source.text)) referencedFontRels.add(face.rel);
  }
}
let referencedFontBytes = 0;
let referencedFontCount = 0;
for (const rel of referencedFontRels) {
  const abs = resolve(OUT_DIR, rel);
  if (!existsSync(abs) || !statSync(abs).isFile()) {
    missing.add('/' + rel);
    continue;
  }
  referencedFontCount += 1;
  referencedFontBytes += rawSize(abs);
}

const result = {
  outDir: OUT_LABEL,
  gzipLevel: GZIP_LEVEL,
  baseline: home
    ? {
        page: home.page,
        initialJs: home.initialJs,
        css: home.css,
        html: home.html,
      }
    : null,
  pages: pages.map((page) => ({
    page: page.page,
    file: page.file,
    initialJs: page.initialJs,
    extraJsVsHome: page.extraJsVsHome,
    css: page.css,
    html: page.html,
    fontEstimate: page.fontEstimate,
  })),
  totals: {
    output: { files: allFiles.length, bytes: outputBytes },
    fonts: {
      files: fontFiles.length,
      bytes: fontBytes,
      referencedFiles: referencedFontCount,
      referencedBytes: referencedFontBytes,
    },
    js: { files: allJsFiles.length, gzipBytes: allJsGzipBytes },
    css: {
      files: allCssFiles.length + inlineCssBlocks,
      gzipBytes: allCssGzipBytes + inlineCssGzipBytes,
      diskFiles: allCssFiles.length,
      diskGzipBytes: allCssGzipBytes,
      inlineBlocks: inlineCssBlocks,
      inlineGzipBytes: inlineCssGzipBytes,
    },
    nomodule: { gzipBytes: nomoduleGzipBytes, files: nomoduleFiles },
  },
  missingFiles: [...missing].sort(compareStrings),
  notes: [FONT_ESTIMATE_NOTE, INLINE_CSS_NOTE],
};

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

function fmtInt(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function fmtKiB(n) {
  return `${(n / 1024).toFixed(1)} KiB`;
}

function fmtBytes(n) {
  return `${fmtInt(n)} B`;
}

function fmtDiff(n) {
  if (n === null) return '—';
  const sign = n < 0 ? '-' : '+';
  return `${sign}${fmtKiB(Math.abs(n))}`;
}

function renderTable(headers, rows, aligns) {
  const widths = headers.map((header, i) =>
    Math.max(header.length, ...rows.map((row) => row[i].length))
  );
  const formatRow = (cells) =>
    cells
      .map((cell, i) => (aligns[i] === 'right' ? cell.padStart(widths[i]) : cell.padEnd(widths[i])))
      .join('  ')
      .trimEnd();
  return [
    formatRow(headers),
    formatRow(widths.map((width) => '-'.repeat(width))),
    ...rows.map(formatRow),
  ];
}

function renderReport(data) {
  const lines = [];
  lines.push(`Morrow web static export measurement (${data.outDir})`);
  lines.push('gzip = zlib level 9; deterministic local snapshot, no network or build.');
  lines.push('');

  lines.push('Baseline page /');
  if (data.baseline) {
    const b = data.baseline;
    const cssInlineCount = b.css.files.filter((f) => f.path.startsWith('inline:')).length;
    const cssCountText =
      cssInlineCount === 0
        ? `${String(b.css.files.length).padStart(2)} files`
        : `${String(b.css.files.length).padStart(2)} ${b.css.files.length === 1 ? 'entry ' : 'entries'}`;
    lines.push(
      `  Initial modern JS   ${String(b.initialJs.chunks).padStart(2)} chunks   ${fmtKiB(b.initialJs.gzipBytes)} gzip (${fmtBytes(b.initialJs.gzipBytes)})`
    );
    lines.push(
      `  CSS                 ${cssCountText}    ${fmtKiB(b.css.gzipBytes)} gzip (${fmtBytes(b.css.gzipBytes)})`
    );
    lines.push(
      `  HTML                ${fmtBytes(b.html.rawBytes)} raw, ${fmtKiB(b.html.gzipBytes)} gzip (${fmtBytes(b.html.gzipBytes)})`
    );
  } else {
    lines.push(`  not found (no index.html in ${data.outDir})`);
  }
  lines.push('');

  lines.push('Per-page initial load');
  const headers = ['Page', 'JS gzip', 'vs home', 'Chunks', 'CSS gzip', 'HTML gzip', 'HTML raw', 'Font est.*'];
  const aligns = ['left', 'right', 'right', 'right', 'right', 'right', 'right', 'right'];
  const rows = data.pages.map((p) => [
    p.page,
    fmtKiB(p.initialJs.gzipBytes),
    p.page === data.baseline?.page ? '—' : fmtDiff(p.extraJsVsHome),
    String(p.initialJs.chunks),
    fmtKiB(p.css.gzipBytes),
    fmtKiB(p.html.gzipBytes),
    fmtInt(p.html.rawBytes),
    fmtKiB(p.fontEstimate.bytes),
  ]);
  lines.push(...renderTable(headers, rows, aligns));
  lines.push(`* ${FONT_ESTIMATE_NOTE}`);
  lines.push('');

  lines.push(`Totals (${data.outDir})`);
  const t = data.totals;
  const cssTotalText =
    t.css.inlineBlocks === 0
      ? `${fmtInt(t.css.files)} files, ${fmtKiB(t.css.gzipBytes)} (${fmtBytes(t.css.gzipBytes)})`
      : `${fmtInt(t.css.files)} ${t.css.files === 1 ? 'entry' : 'entries'} (${fmtInt(t.css.diskFiles)} file${t.css.diskFiles === 1 ? '' : 's'} + ${fmtInt(t.css.inlineBlocks)} inline block${t.css.inlineBlocks === 1 ? '' : 's'}), ${fmtKiB(t.css.gzipBytes)} (${fmtBytes(t.css.gzipBytes)})`;
  const totalRows = [
    ['Export files', `${fmtInt(t.output.files)} files, ${fmtKiB(t.output.bytes)} (${fmtBytes(t.output.bytes)})`],
    [
      'Fonts on disk',
      `${fmtInt(t.fonts.files)} files, ${fmtKiB(t.fonts.bytes)} (${fmtBytes(t.fonts.bytes)}); ${fmtInt(t.fonts.referencedFiles)} referenced by @font-face CSS (${fmtKiB(t.fonts.referencedBytes)})`,
    ],
    [
      'All JS gzip',
      `${fmtInt(t.js.files)} files, ${fmtKiB(t.js.gzipBytes)} (${fmtBytes(t.js.gzipBytes)}) [includes noModule]`,
    ],
    ['All CSS gzip', cssTotalText],
  ];
  if (t.nomodule.files.length === 0) {
    totalRows.push(['noModule polyfill', '0 files, 0 B gzip']);
  } else {
    const detail = t.nomodule.files
      .map((f) => `${f.path} (${fmtKiB(f.gzipBytes)} gzip, ${fmtBytes(f.rawBytes)} raw)`)
      .join(', ');
    totalRows.push([
      'noModule polyfill',
      `${t.nomodule.files.length} file${t.nomodule.files.length === 1 ? '' : 's'}, ${fmtKiB(t.nomodule.gzipBytes)} gzip (${fmtBytes(t.nomodule.gzipBytes)}): ${detail}`,
    ]);
  }
  const labelWidth = Math.max(...totalRows.map(([label]) => label.length));
  for (const [label, value] of totalRows) {
    lines.push(`  ${label.padEnd(labelWidth)}  ${value}`);
  }
  if (t.css.inlineBlocks > 0) {
    lines.push(`* ${INLINE_CSS_NOTE}`);
  }
  if (data.missingFiles.length > 0) {
    lines.push('');
    lines.push(`WARNING: ${data.missingFiles.length} referenced file(s) missing from ${data.outDir}:`);
    for (const path of data.missingFiles) lines.push(`  ${path}`);
  }

  return `${lines.join('\n')}\n`;
}

if (asJson) {
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} else {
  process.stdout.write(renderReport(result));
}

if (missing.size > 0) {
  console.error(
    `measure-web: ${missing.size} referenced asset(s) missing from ${OUT_LABEL}: ${[...missing].sort(compareStrings).join(', ')}`
  );
  process.exitCode = 1;
}
