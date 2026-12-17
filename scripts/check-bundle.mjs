import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const OUT_DIR = resolve(REPO_ROOT, '.wrangler/dry-run');
// 50% of Cloudflare Workers Free Plan 3 MiB gzipped Worker size ceiling.
const MAX_GZIP_BYTES = 1_572_864;

function walkFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (/\.(?:js|mjs|cjs|wasm)$/.test(entry)) {
      results.push(full);
    }
  }
  return results;
}

rmSync(OUT_DIR, { recursive: true, force: true });

try {
  execFileSync(
    'npx',
    ['--no-install', 'wrangler', 'deploy', '--dry-run', '--outdir', OUT_DIR],
    { cwd: REPO_ROOT, stdio: 'inherit' }
  );

  const files = walkFiles(OUT_DIR);
  if (files.length === 0) {
    console.error('Bundle size check FAIL: wrangler dry-run produced no Worker bundle files.');
    process.exit(1);
  }

  let rawBytes = 0;
  let gzipBytes = 0;
  for (const file of files) {
    const buf = readFileSync(file);
    rawBytes += buf.length;
    gzipBytes += gzipSync(buf, { level: 9 }).length;
  }

  const rawKiB = (rawBytes / 1024).toFixed(1);
  const gzipKiB = (gzipBytes / 1024).toFixed(1);
  const limitKiB = (MAX_GZIP_BYTES / 1024).toFixed(0);
  const passed = gzipBytes <= MAX_GZIP_BYTES;

  console.log(
    `Worker bundle size: wrangler deploy --dry-run (${files.length} file(s)), gzip = ${gzipKiB} KiB (${rawKiB} KiB raw), target <= ${limitKiB} KiB (50% of 3 MiB CF Free limit) -> ${passed ? 'PASS' : 'FAIL'}`
  );

  if (!passed) {
    process.exit(1);
  }
} finally {
  rmSync(OUT_DIR, { recursive: true, force: true });
}
