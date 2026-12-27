#!/usr/bin/env node
/**
 * Post-deploy live verification script for Morrow on Cloudflare Workers.
 * Checks health, D1 connectivity, API auth guards, shortlinks, and web pages.
 * Retries transient edge-propagation failures before exiting non-zero.
 */

const SITE_URL = (process.env.SITE_URL || 'https://morrow.allenwesu.workers.dev').replace(/\/+$/, '');
const MAX_ATTEMPTS = Number(process.env.VERIFY_ATTEMPTS || 4);
const RETRY_DELAY_MS = Number(process.env.VERIFY_RETRY_MS || 4000);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { redirect: 'manual', ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

const checks = [
  {
    name: 'Health & D1 (/health)',
    async run() {
      const res = await fetchWithTimeout(`${SITE_URL}/health`);
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data?.dbOk) throw new Error(`dbOk is not true: ${JSON.stringify(data)}`);
      return `200 dbOk=true`;
    },
  },
  {
    name: 'Music API & YouTube search (/api/music/state)',
    async run() {
      const res = await fetchWithTimeout(`${SITE_URL}/api/music/state`);
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      const payload = await res.json();
      const data = payload?.data;
      if (!payload?.success || !Array.isArray(data?.queue)) throw new Error('invalid music state payload');
      if (data?.searchConfigured !== true) throw new Error(`searchConfigured=${String(data?.searchConfigured)}`);
      return `200 searchConfigured=true queue=${data.queue.length}`;
    },
  },
  {
    name: 'Music Play page (/music/play/)',
    async run() {
      const res = await fetchWithTimeout(`${SITE_URL}/music/play/`);
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      const html = await res.text();
      if (!html.includes('/_next/static/')) throw new Error('missing Next.js static assets');
      return `200 (${html.length} B)`;
    },
  },
  {
    name: 'Slides page (/slides/)',
    async run() {
      const res = await fetchWithTimeout(`${SITE_URL}/slides/`);
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      return `200`;
    },
  },
  {
    name: 'Slides Admin page (/slides/admin/)',
    async run() {
      const res = await fetchWithTimeout(`${SITE_URL}/slides/admin/`);
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      return `200`;
    },
  },
  {
    name: 'Auth guard (/api/presentations -> 401)',
    async run() {
      const res = await fetchWithTimeout(`${SITE_URL}/api/presentations`);
      if (res.status !== 401) throw new Error(`expected 401, got ${res.status}`);
      return `401 unauthorized (expected)`;
    },
  },
  {
    name: 'Shortlink /m -> /music/play/',
    async run() {
      const res = await fetchWithTimeout(`${SITE_URL}/m`);
      const loc = res.headers.get('location') || '';
      if (res.status !== 302 || !loc.endsWith('/music/play/')) {
        throw new Error(`expected 302 -> /music/play/, got ${res.status} (${loc})`);
      }
      return `302 -> ${loc}`;
    },
  },
  {
    name: 'Shortlink /d -> /slides/desk/',
    async run() {
      const res = await fetchWithTimeout(`${SITE_URL}/d`);
      const loc = res.headers.get('location') || '';
      if (res.status !== 302 || !loc.endsWith('/slides/desk/')) {
        throw new Error(`expected 302 -> /slides/desk/, got ${res.status} (${loc})`);
      }
      return `302 -> ${loc}`;
    },
  },
];

async function runCheck(check) {
  let lastErr;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const detail = await check.run();
      return { ok: true, name: check.name, detail, attempts: attempt };
    } catch (err) {
      lastErr = err;
      if (attempt < MAX_ATTEMPTS) await sleep(RETRY_DELAY_MS);
    }
  }
  return {
    ok: false,
    name: check.name,
    error: lastErr instanceof Error ? lastErr.message : String(lastErr),
    attempts: MAX_ATTEMPTS,
  };
}

console.log(`Verifying live deployment at ${SITE_URL} ...`);
const results = await Promise.all(checks.map(runCheck));

let failed = 0;
for (const r of results) {
  if (r.ok) {
    console.log(`  PASS  ${r.name}: ${r.detail}`);
  } else {
    failed += 1;
    console.error(`  FAIL  ${r.name}: ${r.error} (after ${r.attempts} attempts)`);
  }
}

if (failed > 0) {
  console.error(`\nLive verification failed: ${failed}/${results.length} checks failed.`);
  process.exit(1);
}

console.log(`\nLive verification passed: ${results.length}/${results.length} checks OK.`);
