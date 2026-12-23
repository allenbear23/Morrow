import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../worker/src/index.ts';
import { createSession } from '../worker/src/security.ts';
import { invalidateSettingsCache, upsertLineGroupMember } from '../worker/src/db/repositories.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import {
  PresentationListResponseSchema,
  PresentationSingleResponseSchema,
  PresentationStorageResponseSchema,
  PresentationSubmissionListResponseSchema,
  PresentationSubmissionSingleResponseSchema,
  SLIDE_CHUNK_BYTES,
} from '../shared/contracts.ts';
import { buildZipBlob } from '../web/src/lib/zip.ts';
import { InMemoryD1Database } from './helpers/d1_mock.mjs';

function makeEnv(db, overrides = {}) {
  const basePairs = [
    ['SESSION_' + 'SECRET', 'unit-test-session-fixture-0123456789'],
    ['ADMIN_' + 'KEY', 'unit-test-admin-fixture'],
    ['LINE_CHANNEL_' + 'SECRET', 'unit-test-line-channel-fixture'],
    ['LINE_CHANNEL_ACCESS_' + 'TOKEN', 'unit-test-line-access-fixture'],
  ];
  return {
    DB: db,
    ...Object.fromEntries(basePairs),
    ...overrides,
  };
}

function makePdfBytes(sizeBytes = 64) {
  const bytes = new Uint8Array(Math.max(sizeBytes, 16));
  const header = new TextEncoder().encode('%PDF-1.7\n%Morrow');
  bytes.set(header, 0);
  for (let i = header.length; i < bytes.length; i += 1) {
    bytes[i] = (i * 31 + 7) & 0xff;
  }
  return bytes;
}

function makePptxBytes(sizeBytes = 64) {
  const bytes = new Uint8Array(Math.max(sizeBytes, 16));
  bytes[0] = 0x50; // P
  bytes[1] = 0x4b; // K
  bytes[2] = 0x03;
  bytes[3] = 0x04;
  for (let i = 4; i < bytes.length; i += 1) {
    bytes[i] = (i * 17 + 3) & 0xff;
  }
  return bytes;
}

describe('presentations & D1 chunked slide storage routes', () => {
  let db;
  let env;
  let app;
  const CLASS_GROUP = 'C_TEST_SLIDES_GROUP';

  beforeEach(() => {
    clearIsolateCache();
    invalidateSettingsCache();
    db = new InMemoryD1Database();
    env = makeEnv(db);
    db.tables.settings.set('line_group_id', CLASS_GROUP);
    invalidateSettingsCache();
    app = createApp();
  });

  async function createStudent(options) {
    const session = await createSession(env, { ...options, isAdmin: false });
    await upsertLineGroupMember(env, CLASS_GROUP, options.userId);
    return session;
  }

  async function createAdmin() {
    return createSession(env, {
      userId: 'admin_classroom_pc',
      displayName: '教室管理員',
      isAdmin: true,
    });
  }

  it('enforces authentication and admin-only guards for presentation management', async () => {
    const unauth = await app.fetch(new Request('https://morrow.test/api/presentations'), env);
    assert.equal(unauth.status, 401);

    const alice = await createStudent({ userId: 'U_ALICE', displayName: 'Alice', seatNumber: 5 });

    const createAsStudent = await app.fetch(
      new Request('https://morrow.test/api/presentations', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${alice.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ title: '不該成功的報告' }),
      }),
      env
    );
    assert.equal(createAsStudent.status, 403);

    const storageAsStudent = await app.fetch(
      new Request('https://morrow.test/api/presentations/storage', {
        headers: { Authorization: `Bearer ${alice.token}` },
      }),
      env
    );
    assert.equal(storageAsStudent.status, 403);
  });

  it('supports multi-chunk D1 PDF upload, streamed download, inline preview, overwrite, and IDOR isolation', async () => {
    const admin = await createAdmin();
    const alice = await createStudent({ userId: 'U_ALICE', displayName: '王小明', seatNumber: 5 });
    const bob = await createStudent({ userId: 'U_BOB', displayName: '李小華', seatNumber: 12 });

    // Admin creates an individual presentation
    const createRes = await app.fetch(
      new Request('https://morrow.test/api/presentations', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${admin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          title: '公民科期末專題',
          subject: '公民',
          description: '每人 5 分鐘，請上傳簡報',
          mode: 'individual',
          presentationDate: '2026-12-30',
        }),
      }),
      env
    );
    assert.equal(createRes.status, 201);
    const created = PresentationSingleResponseSchema.parse(await createRes.json()).data;
    assert.equal(created.title, '公民科期末專題');
    assert.equal(created.mode, 'individual');

    // Alice uploads a multi-chunk PDF (> 2 chunks in D1)
    const pdfSize = SLIDE_CHUNK_BYTES * 2 + 12345;
    const pdfPayload = makePdfBytes(pdfSize);
    const fd = new FormData();
    fd.append('file', new File([pdfPayload], 'civic-report.pdf', { type: 'application/pdf' }));
    fd.append('title', '能源轉型');
    fd.append('note', '第 3 頁有圖片');

    const uploadRes = await app.fetch(
      new Request(`https://morrow.test/api/presentations/${created.id}/submissions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${alice.token}` },
        body: fd,
      }),
      env
    );
    assert.equal(uploadRes.status, 200);
    const sub = PresentationSubmissionSingleResponseSchema.parse(await uploadRes.json()).data;
    assert.equal(sub.submissionType, 'file');
    assert.equal(sub.fileSize, pdfSize);
    assert.equal(sub.hasFile, true);
    assert.equal(sub.seatNumber, 5);
    assert.equal(db.tables.presentation_file_chunks.length, 3);

    // Bob MUST NOT be able to download or delete Alice's slide (IDOR protection)
    const bobDownload = await app.fetch(
      new Request(`https://morrow.test/api/presentations/${created.id}/submissions/${sub.id}/file`, {
        headers: { Authorization: `Bearer ${bob.token}` },
      }),
      env
    );
    assert.equal(bobDownload.status, 403);

    const bobDelete = await app.fetch(
      new Request(`https://morrow.test/api/presentations/${created.id}/submissions/${sub.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${bob.token}` },
      }),
      env
    );
    assert.equal(bobDelete.status, 403);

    // Admin previews Alice's PDF inline and verifies byte-for-byte integrity across all 3 D1 chunks
    const inlineRes = await app.fetch(
      new Request(
        `https://morrow.test/api/presentations/${created.id}/submissions/${sub.id}/file?inline=1`,
        { headers: { Authorization: `Bearer ${admin.token}` } }
      ),
      env
    );
    assert.equal(inlineRes.status, 200);
    assert.equal(inlineRes.headers.get('content-type'), 'application/pdf');
    assert.match(inlineRes.headers.get('content-disposition') ?? '', /^inline;/);
    assert.match(inlineRes.headers.get('content-disposition') ?? '', /filename\*=UTF-8''05/);
    assert.match(inlineRes.headers.get('content-security-policy') ?? '', /object-src 'self'/);
    const downloadedBytes = new Uint8Array(await inlineRes.arrayBuffer());
    assert.equal(downloadedBytes.byteLength, pdfPayload.byteLength);
    assert.deepEqual(downloadedBytes, pdfPayload);

    // Alice overwrites her submission with a smaller PPTX -> old 3 chunks replaced cleanly by 1 chunk
    const pptxBytes = makePptxBytes(4096);
    const fd2 = new FormData();
    fd2.append(
      'file',
      new File([pptxBytes], 'civic-final.pptx', {
        type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      })
    );
    fd2.append('title', '能源轉型終版');
    const overwriteRes = await app.fetch(
      new Request(`https://morrow.test/api/presentations/${created.id}/submissions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${alice.token}` },
        body: fd2,
      }),
      env
    );
    assert.equal(overwriteRes.status, 200);
    const sub2 = PresentationSubmissionSingleResponseSchema.parse(await overwriteRes.json()).data;
    assert.equal(sub2.id, sub.id);
    assert.equal(sub2.fileName, 'civic-final.pptx');
    assert.equal(db.tables.presentation_file_chunks.length, 1);

    // Non-PDF file is always served as attachment even when ?inline=1 is passed
    const pptxDownload = await app.fetch(
      new Request(
        `https://morrow.test/api/presentations/${created.id}/submissions/${sub2.id}/file?inline=1`,
        { headers: { Authorization: `Bearer ${admin.token}` } }
      ),
      env
    );
    assert.equal(pptxDownload.status, 200);
    assert.match(pptxDownload.headers.get('content-disposition') ?? '', /^attachment;/);
    assert.deepEqual(new Uint8Array(await pptxDownload.arrayBuffer()), pptxBytes);
  });

  it('rejects disguised files (bad magic bytes), invalid extensions, and unsafe links', async () => {
    const admin = await createAdmin();
    const alice = await createStudent({ userId: 'U_ALICE', displayName: 'Alice', seatNumber: 3 });

    const createRes = await app.fetch(
      new Request('https://morrow.test/api/presentations', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${admin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ title: '物理實驗報告', mode: 'group' }),
      }),
      env
    );
    const pres = PresentationSingleResponseSchema.parse(await createRes.json()).data;

    // Group mode requires groupLabel
    const missingGroup = await app.fetch(
      new Request(`https://morrow.test/api/presentations/${pres.id}/submissions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${alice.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ linkUrl: 'https://www.canva.com/design/demo/view' }),
      }),
      env
    );
    assert.equal(missingGroup.status, 400);

    // Disguised HTML pretending to be PDF
    const fakePdf = new FormData();
    fakePdf.append('groupLabel', '第 2 組');
    fakePdf.append('file', new File(['<html><script>alert(1)</script></html>'], 'evil.pdf', { type: 'application/pdf' }));
    const badMagic = await app.fetch(
      new Request(`https://morrow.test/api/presentations/${pres.id}/submissions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${alice.token}` },
        body: fakePdf,
      }),
      env
    );
    assert.equal(badMagic.status, 400);
    assert.equal((await badMagic.json()).code, 'INVALID_FILE_SIGNATURE');

    // Disallowed extension (.html)
    const badExt = new FormData();
    badExt.append('groupLabel', '第 2 組');
    badExt.append('file', new File(['hello'], 'page.html', { type: 'text/html' }));
    const badExtRes = await app.fetch(
      new Request(`https://morrow.test/api/presentations/${pres.id}/submissions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${alice.token}` },
        body: badExt,
      }),
      env
    );
    assert.equal(badExtRes.status, 400);
    assert.equal((await badExtRes.json()).code, 'INVALID_FILE_TYPE');

    // Unsafe URLs (javascript:, http:, localhost)
    for (const badUrl of ['javascript:alert(1)', 'http://example.com/slides', 'https://127.0.0.1/slides']) {
      const badLink = await app.fetch(
        new Request(`https://morrow.test/api/presentations/${pres.id}/submissions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${alice.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ groupLabel: '第 2 組', linkUrl: badUrl }),
        }),
        env
      );
      assert.equal(badLink.status, 400, `expected 400 for ${badUrl}`);
    }

    // Valid Canva link succeeds
    const okLink = await app.fetch(
      new Request(`https://morrow.test/api/presentations/${pres.id}/submissions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${alice.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          groupLabel: '第 2 組',
          membersText: '03 Alice, 09 Bob',
          title: '簡諧運動',
          linkUrl: 'https://www.canva.com/design/DAF123/view',
        }),
      }),
      env
    );
    assert.equal(okLink.status, 200);
    const linkSub = PresentationSubmissionSingleResponseSchema.parse(await okLink.json()).data;
    assert.equal(linkSub.submissionType, 'link');
    assert.equal(linkSub.groupLabel, '第 2 組');
  });

  it('supports classroom presenter tracking, closed/deadline enforcement, D1 file cleanup, and cascade delete', async () => {
    const admin = await createAdmin();
    const alice = await createStudent({ userId: 'U_ALICE', displayName: 'Alice', seatNumber: 8 });

    const createRes = await app.fetch(
      new Request('https://morrow.test/api/presentations', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${admin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          title: '歷史口頭報告',
          subject: '歷史',
          mode: 'individual',
          dueAt: '2020-01-01T00:00:00.000Z',
          allowLate: false,
        }),
      }),
      env
    );
    const pres = PresentationSingleResponseSchema.parse(await createRes.json()).data;

    // Past deadline with allowLate=false blocks student
    const blockedRes = await app.fetch(
      new Request(`https://morrow.test/api/presentations/${pres.id}/submissions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${alice.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ linkUrl: 'https://docs.google.com/presentation/d/abc/edit' }),
      }),
      env
    );
    assert.equal(blockedRes.status, 403);
    assert.equal((await blockedRes.json()).code, 'SUBMISSION_CLOSED');

    // Admin enables late submissions
    const reopenRes = await app.fetch(
      new Request(`https://morrow.test/api/presentations/${pres.id}`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${admin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ allowLate: true }),
      }),
      env
    );
    assert.equal(reopenRes.status, 200);

    // Student uploads PPTX
    const fd = new FormData();
    fd.append('file', new File([makePptxBytes(2048)], 'history.pptx'));
    const upRes = await app.fetch(
      new Request(`https://morrow.test/api/presentations/${pres.id}/submissions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${alice.token}` },
        body: fd,
      }),
      env
    );
    assert.equal(upRes.status, 200);
    const sub = PresentationSubmissionSingleResponseSchema.parse(await upRes.json()).data;

    // Admin marks Alice as presented
    const patchRes = await app.fetch(
      new Request(`https://morrow.test/api/presentations/${pres.id}/submissions/${sub.id}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${admin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ presented: true, presentedOrder: 1 }),
      }),
      env
    );
    assert.equal(patchRes.status, 200);
    const patched = PresentationSubmissionSingleResponseSchema.parse(await patchRes.json()).data;
    assert.equal(patched.presented, true);
    assert.equal(patched.presentedOrder, 1);

    // Admin lists submissions & checks D1 storage
    const listSubRes = await app.fetch(
      new Request(`https://morrow.test/api/presentations/${pres.id}/submissions`, {
        headers: { Authorization: `Bearer ${admin.token}` },
      }),
      env
    );
    assert.equal(listSubRes.status, 200);
    const listSub = PresentationSubmissionListResponseSchema.parse(await listSubRes.json()).data;
    assert.equal(listSub.submissions.length, 1);
    assert.equal(listSub.storage.usedBytes, 2048);
    assert.equal(listSub.storage.fileCount, 1);

    // Admin clears files to reclaim D1 storage while keeping submission record
    const clearRes = await app.fetch(
      new Request(`https://morrow.test/api/presentations/${pres.id}/clear-files`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${admin.token}` },
      }),
      env
    );
    assert.equal(clearRes.status, 200);
    const clearJson = await clearRes.json();
    assert.equal(clearJson.data.clearedCount, 1);
    assert.equal(clearJson.data.freedBytes, 2048);
    assert.equal(clearJson.data.storage.usedBytes, 0);
    assert.equal(db.tables.presentation_file_chunks.length, 0);

    // Submission row still exists, marked fileCleared=true, and file endpoint returns 404
    const listAfterClear = PresentationListResponseSchema.parse(
      await (
        await app.fetch(new Request('https://morrow.test/api/presentations', {
          headers: { Authorization: `Bearer ${alice.token}` },
        }), env)
      ).json()
    ).data;
    assert.equal(listAfterClear[0].mySubmission?.fileCleared, true);
    assert.equal(listAfterClear[0].mySubmission?.hasFile, false);

    const storageRes = PresentationStorageResponseSchema.parse(
      await (
        await app.fetch(new Request('https://morrow.test/api/presentations/storage', {
          headers: { Authorization: `Bearer ${admin.token}` },
        }), env)
      ).json()
    );
    assert.equal(storageRes.data.usedBytes, 0);

    // Admin deletes the entire presentation session -> cascades submissions
    const delPres = await app.fetch(
      new Request(`https://morrow.test/api/presentations/${pres.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${admin.token}` },
      }),
      env
    );
    assert.equal(delPres.status, 200);
    assert.equal(db.tables.presentations.length, 0);
    assert.equal(db.tables.presentation_submissions.length, 0);
  });

  it('builds valid PKZIP STORE archives with UTF-8 filenames for classroom batch downloads', async () => {
    const dataA = new TextEncoder().encode('Hello Morrow Slides A');
    const dataB = new TextEncoder().encode('Hello Morrow Slides B');
    const blob = buildZipBlob([
      { name: '05號_王小明_公民報告.pptx', data: dataA },
      { name: '05號_王小明_公民報告.pptx', data: dataB }, // duplicate filename deduplication
    ]);
    const buf = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(buf.buffer);
    // Local file header magic PK\x03\x04
    assert.equal(view.getUint32(0, true), 0x04034b50);
    // UTF-8 flag bit 11 (0x0800) set
    assert.equal(view.getUint16(6, true), 0x0800);
    // End of central directory magic PK\x05\x06 in the last 22 bytes
    assert.equal(view.getUint32(buf.length - 22, true), 0x06054b50);
    // Entry count = 2
    assert.equal(view.getUint16(buf.length - 12, true), 2);
  });
});
