#!/usr/bin/env node
// Post-build step for the Next.js static export: renders per-page Content-Security-Policy
// rules (with the sha256 hashes of that page's inline scripts) into web/out/_headers.
//
// Cloudflare Workers Static Assets ignores _headers lines longer than 2000 characters, so
// a single CSP line containing every exported page's hashes cannot be used. Instead we
// render one rule block per exported page path from the web/public/_headers template.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const OUT_DIR = resolve(ROOT, 'web/out');
const TEMPLATE_PATH = resolve(ROOT, 'web/public/_headers');
const HEADERS_PATH = resolve(OUT_DIR, '_headers');
const MARKER = '# __CSP_RULES__';
const MAX_HEADER_LINE_LENGTH = 2000;
const SCRIPT_TAG = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const CSP_TEMPLATE =
  "default-src 'self'; script-src 'self' {{SCRIPT_HASHES}} https://static.line-scdn.net https://liffsdk.line-scdn.net https://challenges.cloudflare.com https://access.line.me https://liff.line.me https://www.youtube.com https://s.ytimg.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://static.line-scdn.net https://profile.line-scdn.net https://i.ytimg.com https://yt3.ggpht.com; font-src 'self' data:; connect-src 'self' https://api.line.me https://access.line.me https://liff.line.me https://static.line-scdn.net https://liffsdk.line-scdn.net https://challenges.cloudflare.com; object-src 'none'; frame-src 'self' https://challenges.cloudflare.com https://access.line.me https://liff.line.me https://www.youtube.com https://www.youtube-nocookie.com; frame-ancestors 'self' https://access.line.me https://liff.line.me; base-uri 'self'; form-action 'self'";

function fail(message) {
  console.error(`[csp-hashes] ${message}`);
  process.exit(1);
}

function collectHtmlFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...collectHtmlFiles(full));
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.html')) files.push(full);
  }
  return files;
}

export function pathRulesForFile(relPath) {
  if (relPath === 'index.html') return ['/'];
  if (relPath.endsWith('/index.html')) {
    const dir = relPath.slice(0, -'/index.html'.length);
    return [`/${dir}/`, `/${dir}`];
  }
  return [`/${relPath}`];
}

export function hashInlineScripts(html) {
  const hashes = new Set();
  let inlineCount = 0;
  SCRIPT_TAG.lastIndex = 0;
  let match;
  while ((match = SCRIPT_TAG.exec(html)) !== null) {
    const attrs = match[1] ?? '';
    const content = match[2] ?? '';
    if (/\bsrc\s*=/i.test(attrs)) continue;
    if (content.trim() === '') continue;
    inlineCount += 1;
    const digest = createHash('sha256').update(content, 'utf8').digest('base64');
    hashes.add(`'sha256-${digest}'`);
  }
  return { hashes: [...hashes].sort(), inlineCount };
}

export function generateStaticCspHeaders({
  outDir = OUT_DIR,
  templatePath = TEMPLATE_PATH,
  headersPath = resolve(outDir, '_headers'),
  maxLineLengthLimit = MAX_HEADER_LINE_LENGTH,
} = {}) {
  const die = (message) => {
    throw new Error(`[csp-hashes] ${message}`);
  };

  if (!existsSync(outDir) || !statSync(outDir).isDirectory()) {
    die(`static export directory not found: ${outDir}. Run the Next.js build first.`);
  }
  if (!existsSync(templatePath)) {
    die(`_headers template not found at ${templatePath}.`);
  }

  const template = readFileSync(templatePath, 'utf8');
  const templateLines = template.split(/\r?\n/);
  const markerIndexes = templateLines.flatMap((line, index) =>
    line === MARKER ? [index] : []
  );
  if (markerIndexes.length === 0) {
    die(`${MARKER} marker is missing from ${relative(ROOT, templatePath)}.`);
  }
  if (markerIndexes.length > 1) {
    die(`found ${markerIndexes.length} ${MARKER} markers in ${relative(ROOT, templatePath)}; expected exactly 1.`);
  }
  const markerIndex = markerIndexes[0];

  const files = collectHtmlFiles(outDir).sort();
  if (files.length === 0) {
    die(`no HTML files found under ${outDir}.`);
  }

  const pages = [];
  let totalInlineScripts = 0;
  const allHashes = new Set();

  for (const file of files) {
    const relPath = relative(outDir, file).split(sep).join('/');
    const html = readFileSync(file, 'utf8');
    const { hashes, inlineCount } = hashInlineScripts(html);
    totalInlineScripts += inlineCount;
    for (const hash of hashes) allHashes.add(hash);
    pages.push({
      relPath,
      paths: pathRulesForFile(relPath),
      hashes,
    });
  }

  // Next also emits 404/index.html and _not-found/index.html in current builds (covered by the
  // generic dir/index.html mapping above). If a build only emits 404.html, still cover the
  // /404/ and /404 aliases with that page's hashes.
  const mappedPaths = new Set(pages.flatMap((page) => page.paths));
  const root404 = pages.find((page) => page.relPath === '404.html');
  if (root404 && !mappedPaths.has('/404/')) {
    root404.paths = ['/404.html', '/404/', '/404'];
  }

  pages.sort((a, b) => (a.paths[0] < b.paths[0] ? -1 : a.paths[0] > b.paths[0] ? 1 : 0));

  const seenRulePaths = new Set();
  const generatedLines = ['# Generated by scripts/generate-static-csp-hashes.mjs'];
  for (const page of pages) {
    const scriptSources = page.hashes.length > 0 ? ` ${page.hashes.join(' ')}` : '';
    const csp = CSP_TEMPLATE.replace(' {{SCRIPT_HASHES}}', () => scriptSources);
    for (const rulePath of page.paths) {
      if (seenRulePaths.has(rulePath)) {
        die(`duplicate _headers path rule generated for ${rulePath} (from ${page.relPath}).`);
      }
      seenRulePaths.add(rulePath);
      generatedLines.push(rulePath);
      generatedLines.push(`  Content-Security-Policy: ${csp}`);
    }
  }

  const outputLines = [
    ...templateLines.slice(0, markerIndex),
    ...generatedLines,
    ...templateLines.slice(markerIndex + 1),
  ];

  let maxLineLength = 0;
  let maxLineNumber = 0;
  for (let index = 0; index < outputLines.length; index += 1) {
    const line = outputLines[index];
    const length = line.length;
    if (length > maxLineLength) {
      maxLineLength = length;
      maxLineNumber = index + 1;
    }
    if (length > maxLineLengthLimit) {
      die(
        `generated ${relative(ROOT, headersPath)} line ${index + 1} is ${length} characters ` +
          `(max ${maxLineLengthLimit}); Cloudflare would ignore it.`
      );
    }
  }

  const output = outputLines.join('\n');
  if (output.split('\n').includes(MARKER)) {
    die(`refusing to write: generated _headers still contains ${MARKER}.`);
  }
  writeFileSync(headersPath, output, 'utf8');

  return {
    pages: pages.length,
    rules: seenRulePaths.size,
    inlineScripts: totalInlineScripts,
    uniqueHashes: allHashes.size,
    maxLineLength,
    maxLineNumber,
    output,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  try {
    const stats = generateStaticCspHeaders({ outDir: OUT_DIR, templatePath: TEMPLATE_PATH, headersPath: HEADERS_PATH });
    console.log(
      `[csp-hashes] pages=${stats.pages} rules=${stats.rules} ` +
        `inlineScripts=${stats.inlineScripts} uniqueHashes=${stats.uniqueHashes} ` +
        `maxLineLength=${stats.maxLineLength} (line ${stats.maxLineNumber})`
    );
  } catch (err) {
    fail(err instanceof Error ? err.message.replace(/^\[csp-hashes\]\s*/, '') : String(err));
  }
}
