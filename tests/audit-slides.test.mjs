import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import module from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createApp } from '../worker/src/index.ts';
import { createSession } from '../worker/src/security.ts';
import { invalidateSettingsCache, upsertLineGroupMember } from '../worker/src/db/repositories.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import {
  createPresentation,
  createQuickSlide,
  getPresentationStorageStats,
  getSubmissionById,
  listClassroomAccessKeys,
  listPresentations,
  listQuickSlides,
  SlideStorageQuotaExceededError,
  upsertPresentationSubmission,
} from '../worker/src/db/presentations.ts';
import { SLIDE_CHUNK_BYTES, SLIDE_TOTAL_STORAGE_LIMIT_BYTES } from '../shared/contracts.ts';
import { buildZipBlob } from '../web/src/lib/zip.ts';
import { createSqliteD1 } from './helpers/d1_sqlite.mjs';

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@shared/')) {
      return {
        url: pathToFileURL(path.resolve('shared', `${specifier.slice(8)}.ts`)).href,
        shortCircuit: true,
      };
    }
    if (specifier === './api' && context.parentURL?.endsWith('/web/src/lib/slides.ts')) {
      return {
        url: pathToFileURL(path.resolve('web/src/lib/api.ts')).href,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

const { formatDateTimeTaipei, formatRemainingTimeShort, parseTimestamp } = await import(
  '../web/src/lib/slides.ts'
);

function makeEnv(db) {
  return {
    DB: db,
    SESSION_SECRET: 'audit-slides-session-secret-0123456789',
    ADMIN_KEY: 'audit-slides-admin-key',
    LINE_CHANNEL_SECRET: 'audit-slides-line-secret',
    LINE_CHANNEL_ACCESS_TOKEN: 'audit-slides-line-token',
  };
}

function makePdfBytes(sizeBytes = 64, seed = 7) {
  const bytes = new Uint8Array(Math.max(sizeBytes, 16));
  const header = new TextEncoder().encode('%PDF-1.7\n%Morrow');
  bytes.set(header, 0);
  for (let i = header.length; i < bytes.length; i += 1) {
    bytes[i] = (i * 31 + seed) & 0xff;
  }
  return bytes;
}

function makePptxBytes(sizeBytes = 64, seed = 3) {
  const bytes = new Uint8Array(Math.max(sizeBytes, 16));
  bytes[0] = 0x50;
  bytes[1] = 0x4b;
  bytes[2] = 0x03;
  bytes[3] = 0x04;
  for (let i = 4; i < bytes.length; i += 1) {
    bytes[i] = (i * 17 + seed) & 0xff;
  }
  return bytes;
}

/** Parses local file header filenames and DOS date/time fields out of a PKZIP archive buffer. */
function parseZipLocalHeaders(buf) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const decoder = new TextDecoder();
  const entries = [];
  let offset = 0;
  while (offset + 30 <= buf.length && view.getUint32(offset, true) === 0x04034b50) {
    const dosTime = view.getUint16(offset + 10, true);
    const dosDate = view.getUint16(offset + 12, true);
    const compSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const name = decoder.decode(buf.subarray(offset + 30, offset + 30 + nameLen));
    entries.push({ name, dosTime, dosDate, compSize });
    offset += 30 + nameLen + extraLen + compSize;
  }
  return entries;
}

async function setupSqliteApp() {
  clearIsolateCache();
  invalidateSettingsCache();
  const db = createSqliteD1();
  const env = makeEnv(db);
  db.sqlite.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('line_group_id', ?)").run('C_AUDIT_SLIDES');
  invalidateSettingsCache();
  const app = createApp();
  const admin = await createSession(env, { userId: 'admin_audit', displayName: '管理員', isAdmin: true });
  const alice = await createSession(env, { userId: 'U_AUDIT_ALICE', displayName: '王小明', seatNumber: 5, isAdmin: false });
  await upsertLineGroupMember(env, 'C_AUDIT_SLIDES', 'U_AUDIT_ALICE');
  return { db, env, app, admin, alice };
}

describe('audit slides backend regressions (real SQLite)', () => {
  it('F10: atomic overwrite preserves previous file chunks and metadata when new upload fails mid-way', async () => {
    const { db, env, app, alice } = await setupSqliteApp();
    const pres = await createPresentation(env, { title: '物理專題', mode: 'individual' }, 'admin_audit');

    // Initial valid multi-chunk PDF submission
    const originalBytes = makePdfBytes(SLIDE_CHUNK_BYTES + 2048, 11);
    const first = await upsertPresentationSubmission(env, {
      presentationId: pres.id,
      userId: 'U_AUDIT_ALICE',
      displayName: '王小明',
      seatNumber: 5,
      groupLabel: '',
      membersText: '',
      title: '初版',
      note: '原檔',
      submissionType: 'file',
      linkUrl: '',
      fileName: 'original.pdf',
      fileMime: 'application/pdf',
      fileBytes: originalBytes,
    });
    assert.equal(first.hasFile, true);
    assert.equal(first.fileSize, originalBytes.byteLength);

    // Simulate a failure while writing chunks of a replacement upload (2nd batch / chunk write fails).
    let chunkBatchWrites = 0;
    const failingEnv = {
      ...env,
      DB: {
        prepare: db.prepare,
        batch: async (stmts) => {
          chunkBatchWrites += 1;
          if (chunkBatchWrites === 2) {
            throw new Error('Simulated D1 write error on chunk batch 2');
          }
          return db.batch(stmts);
        },
      },
    };

    const bigReplacement = makePptxBytes(SLIDE_CHUNK_BYTES * 5 + 512, 99);
    await assert.rejects(
      () =>
        upsertPresentationSubmission(failingEnv, {
          presentationId: pres.id,
          userId: 'U_AUDIT_ALICE',
          displayName: '王小明',
          seatNumber: 5,
          groupLabel: '',
          membersText: '',
          title: '壞掉的換檔',
          note: '',
          submissionType: 'file',
          linkUrl: '',
          fileName: 'broken.pptx',
          fileMime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          fileBytes: bigReplacement,
          existingSubmissionId: first.id,
        }),
      /Simulated D1 write error/
    );

    // Previous submission metadata MUST remain completely intact.
    const afterFailure = await getSubmissionById(env, pres.id, first.id);
    assert.ok(afterFailure);
    assert.equal(afterFailure.fileName, 'original.pdf');
    assert.equal(afterFailure.title, '初版');
    assert.equal(afterFailure.fileSize, originalBytes.byteLength);
    assert.equal(afterFailure.hasFile, true);
    assert.equal(afterFailure.fileCleared, false);

    // Zero orphaned negative staging chunks remain in SQLite.
    const negRows = db.sqlite
      .prepare('SELECT COUNT(*) AS cnt FROM presentation_file_chunks WHERE chunk_index < 0')
      .get();
    assert.equal(Number(negRows.cnt), 0);

    // Downloading the file returns the original bytes bit-for-bit.
    const dlRes = await app.fetch(
      new Request(`https://morrow.test/api/presentations/${pres.id}/submissions/${first.id}/file`, {
        headers: { Authorization: `Bearer ${alice.token}` },
      }),
      env
    );
    assert.equal(dlRes.status, 200);
    assert.deepEqual(new Uint8Array(await dlRes.arrayBuffer()), originalBytes);
  });

  it('F10: post-commit storage quota overflow rolls back both new submissions and overwrites intact', async () => {
    const { db, env, app, alice } = await setupSqliteApp();
    const pres = await createPresentation(env, { title: '容量測試', mode: 'individual' }, 'admin_audit');

    // Case 1: New submission hits post-commit limit -> rolled back, returns 0 used bytes.
    const fileA = makePdfBytes(4096, 1);
    await assert.rejects(
      () =>
        upsertPresentationSubmission(env, {
          presentationId: pres.id,
          userId: 'U_AUDIT_ALICE',
          displayName: '王小明',
          seatNumber: 5,
          groupLabel: '',
          membersText: '',
          title: '超額新檔',
          note: '',
          submissionType: 'file',
          linkUrl: '',
          fileName: 'too-big.pdf',
          fileMime: 'application/pdf',
          fileBytes: fileA,
          maxTotalStorageBytes: 1024,
        }),
      (err) => err instanceof SlideStorageQuotaExceededError && err.code === 'STORAGE_QUOTA_EXCEEDED'
    );
    const statsAfterNew = await getPresentationStorageStats(env);
    assert.equal(statsAfterNew.usedBytes, 0);
    assert.equal(statsAfterNew.fileCount, 0);
    assert.equal(
      Number(db.sqlite.prepare('SELECT COUNT(*) AS cnt FROM presentation_submissions').get().cnt),
      0
    );

    // Case 2: Existing submission overwritten beyond post-commit limit -> rolled back to exact original file!
    const origBytes = makePdfBytes(2048, 2);
    const orig = await upsertPresentationSubmission(env, {
      presentationId: pres.id,
      userId: 'U_AUDIT_ALICE',
      displayName: '王小明',
      seatNumber: 5,
      groupLabel: '',
      membersText: '',
      title: '原本檔案',
      note: '保留我',
      submissionType: 'file',
      linkUrl: '',
      fileName: 'keep-me.pdf',
      fileMime: 'application/pdf',
      fileBytes: origBytes,
      maxTotalStorageBytes: 4096,
    });

    const overBytes = makePptxBytes(8192, 5);
    await assert.rejects(
      () =>
        upsertPresentationSubmission(env, {
          presentationId: pres.id,
          userId: 'U_AUDIT_ALICE',
          displayName: '王小明',
          seatNumber: 5,
          groupLabel: '',
          membersText: '',
          title: '會爆空間的新檔',
          note: '',
          submissionType: 'file',
          linkUrl: '',
          fileName: 'overflow.pptx',
          fileMime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          fileBytes: overBytes,
          existingSubmissionId: orig.id,
          maxTotalStorageBytes: 4096,
        }),
      (err) => err instanceof SlideStorageQuotaExceededError
    );

    const restored = await getSubmissionById(env, pres.id, orig.id);
    assert.ok(restored);
    assert.equal(restored.fileName, 'keep-me.pdf');
    assert.equal(restored.title, '原本檔案');
    assert.equal(restored.fileSize, origBytes.byteLength);
    assert.equal(restored.hasFile, true);

    const dlRes = await app.fetch(
      new Request(`https://morrow.test/api/presentations/${pres.id}/submissions/${orig.id}/file`, {
        headers: { Authorization: `Bearer ${alice.token}` },
      }),
      env
    );
    assert.equal(dlRes.status, 200);
    assert.deepEqual(new Uint8Array(await dlRes.arrayBuffer()), origBytes);

    // Case 3: HTTP route returns 507 when concurrent upload fills DB right before commit.
    // Simulate another student filling DB to 1 byte below cap, then Alice uploads 2 KiB over the cap.
    db.sqlite
      .prepare(
        `INSERT INTO quick_slides (user_id, display_name, submission_type, file_name, file_mime, file_size, chunk_count, file_cleared)
         VALUES ('U_OTHER', '其他同學', 'file', 'huge.pdf', 'application/pdf', ?, 1, 0)`
      )
      .run(SLIDE_TOTAL_STORAGE_LIMIT_BYTES - 1024);

    const fd = new FormData();
    fd.append('file', new File([makePptxBytes(4096, 8)], 'over-cap.pptx'));
    const routeRes = await app.fetch(
      new Request(`https://morrow.test/api/presentations/${pres.id}/submissions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${alice.token}` },
        body: fd,
      }),
      env
    );
    assert.equal(routeRes.status, 507);
    assert.equal((await routeRes.json()).code, 'STORAGE_QUOTA_EXCEEDED');
  });

  it('F15: createQuickSlide keeps file_size=0 and chunk_count=0 until chunks finish writing and cleans up on failure', async () => {
    const { db, env } = await setupSqliteApp();
    let observedPreCommitRow = null;
    const observingEnv = {
      ...env,
      DB: {
        prepare: db.prepare,
        batch: async (stmts) => {
          // Before the first chunk batch runs, the quick_slides row must still have 0 size & 0 chunks.
          if (!observedPreCommitRow) {
            observedPreCommitRow = db.sqlite
              .prepare('SELECT file_size, chunk_count FROM quick_slides ORDER BY id DESC LIMIT 1')
              .get();
          }
          return db.batch(stmts);
        },
      },
    };

    const payload = makePdfBytes(2048, 3);
    const created = await createQuickSlide(observingEnv, {
      userId: 'U_AUDIT_ALICE',
      displayName: '王小明',
      seatNumber: 5,
      title: '快速上傳',
      note: '',
      submissionType: 'file',
      linkUrl: '',
      fileName: 'quick.pdf',
      fileMime: 'application/pdf',
      fileBytes: payload,
    });

    assert.ok(observedPreCommitRow);
    assert.equal(Number(observedPreCommitRow.file_size), 0);
    assert.equal(Number(observedPreCommitRow.chunk_count), 0);
    assert.equal(created.fileSize, payload.byteLength);
    assert.equal(created.hasFile, true);

    // Concurrent deletion mid-upload fails cleanly and removes orphan chunks.
    const deleteMidUploadEnv = {
      ...env,
      DB: {
        prepare: db.prepare,
        batch: async (stmts) => {
          const res = await db.batch(stmts);
          db.sqlite.prepare('DELETE FROM quick_slides WHERE id = (SELECT MAX(id) FROM quick_slides)').run();
          return res;
        },
      },
    };
    await assert.rejects(
      () =>
        createQuickSlide(deleteMidUploadEnv, {
          userId: 'U_AUDIT_ALICE',
          displayName: '王小明',
          seatNumber: 5,
          title: '中途刪除',
          note: '',
          submissionType: 'file',
          linkUrl: '',
          fileName: 'deleted.pdf',
          fileMime: 'application/pdf',
          fileBytes: makePdfBytes(1024, 9),
        }),
      /Quick slide removed during chunk upload/
    );
    const orphanChunks = db.sqlite
      .prepare('SELECT COUNT(*) AS cnt FROM quick_slide_chunks WHERE slide_id NOT IN (SELECT id FROM quick_slides)')
      .get();
    assert.equal(Number(orphanChunks.cnt), 0);
  });

  it('F17: real SQLite CURRENT_TIMESTAMP is normalized to ISO UTC (T+Z) across all slide records', async () => {
    const { db, env } = await setupSqliteApp();
    const pres = await createPresentation(env, { title: '時區測試', mode: 'individual' }, 'admin_audit');
    const sub = await upsertPresentationSubmission(env, {
      presentationId: pres.id,
      userId: 'U_AUDIT_ALICE',
      displayName: '王小明',
      seatNumber: 5,
      groupLabel: '',
      membersText: '',
      title: '簡報',
      note: '',
      submissionType: 'link',
      linkUrl: 'https://www.canva.com/design/abc/view',
      fileName: '',
      fileMime: '',
    });
    const quick = await createQuickSlide(env, {
      userId: 'U_AUDIT_ALICE',
      displayName: '王小明',
      seatNumber: 5,
      title: '快速',
      note: '',
      submissionType: 'link',
      linkUrl: 'https://www.canva.com/design/xyz/view',
      fileName: '',
      fileMime: '',
    });
    db.sqlite
      .prepare(
        `INSERT INTO classroom_access_keys (key_hash, key_hint, label, created_by_user_id, expires_at)
         VALUES ('hash_tz', 'ABC', '地理課', 'admin_audit', ?)`
      )
      .run(Date.now() + 60_000);

    const isoUtcRe = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
    assert.match(pres.createdAt, isoUtcRe);
    assert.match(pres.updatedAt, isoUtcRe);
    assert.match(sub.createdAt, isoUtcRe);
    assert.match(sub.updatedAt, isoUtcRe);
    assert.match(quick.createdAt, isoUtcRe);
    assert.match(quick.updatedAt, isoUtcRe);

    const listedPres = await listPresentations(env, 'U_AUDIT_ALICE');
    assert.match(listedPres[0].createdAt, isoUtcRe);
    const listedQuick = await listQuickSlides(env);
    assert.match(listedQuick[0].updatedAt, isoUtcRe);
    const listedKeys = await listClassroomAccessKeys(env);
    assert.match(listedKeys[0].createdAt, isoUtcRe);

    // Frontend parseTimestamp & formatDateTimeTaipei correctly treat UTC+0 -> UTC+8 (Taipei)
    const parsed = parseTimestamp('2026-12-29 06:30:00');
    assert.ok(parsed);
    assert.equal(parsed.toISOString(), '2026-12-29T06:30:00.000Z');
    assert.match(formatDateTimeTaipei('2026-12-29 06:30:00'), /14:30/);
  });

  it('F52: >140 char filenames preserve extension while still rejecting disallowed extensions', async () => {
    const { env, app, alice } = await setupSqliteApp();
    const pres = await createPresentation(env, { title: '長檔名測試', mode: 'individual' }, 'admin_audit');

    const longValidName = `${'簡報檔名測試'.repeat(30)}.pptx`;
    assert.ok(longValidName.length > 140);
    const fd = new FormData();
    fd.append('file', new File([makePptxBytes(512)], longValidName));
    const okRes = await app.fetch(
      new Request(`https://morrow.test/api/presentations/${pres.id}/submissions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${alice.token}` },
        body: fd,
      }),
      env
    );
    assert.equal(okRes.status, 200);
    const saved = (await okRes.json()).data;
    assert.ok(saved.fileName.length <= 140);
    assert.ok(saved.fileName.endsWith('.pptx'));

    const longBadName = `${'a'.repeat(150)}.html`;
    const fdBad = new FormData();
    fdBad.append('file', new File(['<html></html>'], longBadName));
    const badRes = await app.fetch(
      new Request(`https://morrow.test/api/presentations/${pres.id}/submissions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${alice.token}` },
        body: fdBad,
      }),
      env
    );
    assert.equal(badRes.status, 400);
    assert.equal((await badRes.json()).code, 'INVALID_FILE_TYPE');
  });
});

describe('audit slides frontend lib & UI invariants', () => {
  it('F52 & F17: zip.ts uniqueEntryName prevents _2 collisions and dosDateTime guards Invalid Date', async () => {
    const data = new TextEncoder().encode('slide-data');
    const blob = buildZipBlob([
      { name: 'report.pptx', data, modified: new Date('invalid-date') },
      { name: 'report_2.pptx', data, modified: new Date('2026-12-29T06:30:00Z') },
      { name: 'report.pptx', data, modified: new Date('2026-12-29T07:00:00Z') },
    ]);
    const buf = new Uint8Array(await blob.arrayBuffer());
    const headers = parseZipLocalHeaders(buf);
    assert.deepEqual(
      headers.map((h) => h.name),
      ['report.pptx', 'report_2.pptx', 'report_3.pptx']
    );
    // Invalid Date fell back to a valid non-zero DOS date (>= 1980)
    assert.ok(headers[0].dosDate > 0);
  });

  it('P02: formatRemainingTimeShort produces concise labels for 320px ClassroomKeys rows', () => {
    const now = Date.parse('2026-12-29T00:00:00Z');
    assert.equal(formatRemainingTimeShort(now - 1000, now), '已過期');
    assert.equal(formatRemainingTimeShort(now + 15 * 60_000, now), '剩 15 分');
    assert.equal(formatRemainingTimeShort(now + 120 * 60_000, now), '剩 2 時');
    assert.equal(formatRemainingTimeShort(now + (11 * 60 + 59) * 60_000, now), '11時59分');
  });

  it('F09, F11, F16, F18, F54, P01, P02, P10: static source regression checks on slides pages', () => {
    const slidesPage = readFileSync(new URL('../web/src/app/slides/page.tsx', import.meta.url), 'utf8');
    const adminPage = readFileSync(new URL('../web/src/app/slides/admin/page.tsx', import.meta.url), 'utf8');
    const deskPage = readFileSync(new URL('../web/src/app/slides/desk/page.tsx', import.meta.url), 'utf8');

    // F18: no error-swallowing .catch returning fake empty data
    assert.ok(!slidesPage.includes('data: [] }'));
    assert.ok(slidesPage.includes('Promise.allSettled'));
    assert.ok(adminPage.includes('Promise.allSettled'));
    assert.ok(slidesPage.includes("沒有網路"));
    assert.ok(adminPage.includes("沒有網路"));
    assert.ok(deskPage.includes("沒有網路"));

    // F09: editing opened report reloads instead of stalling on null submissions, and resets missing filter
    assert.ok(adminPage.includes('if (opened === saved.id)'));
    assert.ok(adminPage.includes("if (!missing && filter === 'missing') setFilter('all')"));

    // F16 & F17: batch ZIP aborts sibling workers on error and uses updatedAt
    assert.ok(adminPage.includes('controller.abort()'));
    assert.ok(adminPage.includes('parseTimestamp(entry.item.updatedAt)'));
    assert.ok(!adminPage.includes('new Date(entry.item.createdAt)'));

    // F54: BlankKey skeleton on !sessionReady + deletingId lock
    assert.ok(adminPage.includes('<BlankKey />'));
    assert.ok(adminPage.includes('deletingId'));

    // F11 & P10: desk auto-lock on expiry, fetch+Blob download, hide fake Open key when !hasFile, refresh lock
    assert.ok(deskPage.includes('onExpired={handleKeyExpired}'));
    assert.ok(deskPage.includes('downloadSlideFile('));
    assert.ok(deskPage.includes('canOpenNext'));
    assert.ok(deskPage.includes('disabled={refreshing}'));
    assert.ok(deskPage.includes('initError'));

    // P01, P02, P10 on redesigned two-level /slides + desk QR projection
    assert.ok(slidesPage.includes('>= 99'));
    assert.ok(slidesPage.includes("view.mode === 'lobby'"));
    assert.ok(slidesPage.includes("view.mode === 'zone'"));
    assert.ok(slidesPage.includes("view.mode === 'quick'"));
    assert.ok(slidesPage.includes('ZoneUploadPanel'));
    assert.ok(slidesPage.includes('InlineUploadForm'));
    assert.ok(slidesPage.includes('className="zone-card-title">{p.title}'));
    assert.ok(slidesPage.includes('className="song-name">{nameOf(slide)}'));
    assert.ok(deskPage.includes('<QrCode'));
  });
});
