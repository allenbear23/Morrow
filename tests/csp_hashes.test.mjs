import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  generateStaticCspHeaders,
  hashInlineScripts,
  pathRulesForFile,
} from '../scripts/generate-static-csp-hashes.mjs';

function makeTempSite() {
  const dir = mkdtempSync(join(tmpdir(), 'morrow-csp-test-'));
  const outDir = join(dir, 'out');
  mkdirSync(outDir, { recursive: true });
  const templatePath = join(dir, '_headers.template');
  writeFileSync(templatePath, '/*\n  X-Content-Type-Options: nosniff\n\n# __CSP_RULES__\n', 'utf8');
  return { dir, outDir, templatePath, headersPath: join(outDir, '_headers') };
}

describe('generate-static-csp-hashes (OPS-03)', () => {
  it('hashes inline scripts while ignoring external src scripts and empty tags', () => {
    const code = 'window.__MORROW__=1;';
    const expectedHash = `'sha256-${createHash('sha256').update(code, 'utf8').digest('base64')}'`;
    const html = `<!doctype html><html><head>
      <script src="/_next/static/chunk.js"></script>
      <script>   </script>
      <script>${code}</script>
      <script>${code}</script>
    </head></html>`;

    const res = hashInlineScripts(html);
    assert.equal(res.inlineCount, 2);
    assert.deepEqual(res.hashes, [expectedHash]);
  });

  it('maps index.html and nested directory pages to expected _headers paths', () => {
    assert.deepEqual(pathRulesForFile('index.html'), ['/']);
    assert.deepEqual(pathRulesForFile('admin/index.html'), ['/admin/', '/admin']);
    assert.deepEqual(pathRulesForFile('404.html'), ['/404.html']);
  });

  it('omits {{SCRIPT_HASHES}} cleanly when a page has zero inline scripts (never emits self + none)', () => {
    const { dir, outDir, templatePath, headersPath } = makeTempSite();
    try {
      writeFileSync(join(outDir, 'index.html'), '<html><body><script>console.log(1)</script></body></html>', 'utf8');
      mkdirSync(join(outDir, 'plain'), { recursive: true });
      writeFileSync(join(outDir, 'plain', 'index.html'), '<html><body>No inline scripts</body></html>', 'utf8');

      const stats = generateStaticCspHeaders({ outDir, templatePath, headersPath });
      assert.equal(stats.pages, 2);
      const written = readFileSync(headersPath, 'utf8');
      const lines = written.split('\n');

      const plainIdx = lines.indexOf('/plain/');
      assert.ok(plainIdx !== -1, 'expected /plain/ rule');
      const plainCsp = lines[plainIdx + 1];
      assert.match(plainCsp, /script-src 'self' https:\/\/static\.line-scdn\.net/);
      assert.equal(plainCsp.includes("'self' 'none'"), false, 'must never emit invalid self + none');
      assert.equal(plainCsp.includes('  https://'), false, 'must not leave double spaces');
      assert.equal(written.includes('# __CSP_RULES__'), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('throws when a generated CSP header line exceeds the 2000-character Cloudflare limit', () => {
    const { dir, outDir, templatePath, headersPath } = makeTempSite();
    try {
      const scripts = Array.from({ length: 40 }, (_, i) => `<script>window._x=${i};</script>`).join('');
      writeFileSync(join(outDir, 'index.html'), `<html><body>${scripts}</body></html>`, 'utf8');

      assert.throws(
        () => generateStaticCspHeaders({ outDir, templatePath, headersPath }),
        /max 2000/
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
