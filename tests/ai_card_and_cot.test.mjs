import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { AiAnswerCardSchema, AiParseResponseSchema } from '../shared/contracts.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import { createApp } from '../worker/src/index.ts';
import {
  parseTasksWithGemini,
  sanitizeAiAnswerCard,
  sanitizeThoughts,
} from '../worker/src/services/aiParser.ts';
import { createSqliteD1 } from './helpers/d1_sqlite.mjs';

const LINE_CHANNEL_SECRET = 'ai-card-cot-test-secret';

function signLineBody(body) {
  return crypto.createHmac('sha256', LINE_CHANNEL_SECRET).update(body).digest('base64');
}

function makeEnv(db, overrides = {}) {
  return {
    DB: db,
    SITE_URL: 'https://morrow.test',
    SESSION_SECRET: 'ai-card-cot-test-session-secret-32-chars!!',
    LINE_CHANNEL_SECRET,
    LINE_CHANNEL_ACCESS_TOKEN: 'line-access-token',
    LINE_GROUP_ID: 'C_CLASS_GROUP',
    ADMIN_USER_IDS: 'U_ENV_ADMIN',
    GEMINI_API_KEY: 'test-gemini-key',
    ENVIRONMENT: 'test',
    TRUST_CLOUDFLARE: '1',
    ...overrides,
  };
}

function makeWebhookPayload({ text, eventId, replyToken }) {
  return JSON.stringify({
    events: [
      {
        webhookEventId: eventId,
        type: 'message',
        replyToken,
        source: { type: 'group', groupId: 'C_CLASS_GROUP', userId: 'U_STUDENT_1' },
        message: { type: 'text', text },
      },
    ],
  });
}

describe('AiParseResponseSchema & sanitizeAiAnswerCard', () => {
  it('accepts valid structured card templates on action=answer', () => {
    const parsed = AiParseResponseSchema.parse({
      success: true,
      action: 'answer',
      summary: '明日考試整理',
      answer: '明天第 1 節物理小考、第 6 節數學抽考。',
      card: {
        template: 'schedule_brief',
        badge: '明日考試',
        title: '明天共有 2 場測驗',
        items: [
          { label: '第1節 物理', value: '力學小考', tag: 'exam' },
          { label: '第6節 數學', value: '微積分抽考', tag: 'exam' },
        ],
        cta: 'timetable',
        source_note: '依據：本週課表',
      },
      tasks: [],
    });
    assert.equal(parsed.card?.template, 'schedule_brief');
    assert.equal(parsed.card?.items?.length, 2);
    assert.equal(parsed.card?.cta, 'timetable');
    assert.equal(parsed.card?.source_note, '依據：本週課表');
  });

  it('rejects unknown templates, unknown CTAs, and >6 items in AiAnswerCardSchema', () => {
    assert.equal(
      AiAnswerCardSchema.safeParse({ template: 'raw_flex_json' }).success,
      false
    );
    assert.equal(
      AiAnswerCardSchema.safeParse({ template: 'qa_answer', cta: 'https://evil.example' }).success,
      false
    );
    assert.equal(
      AiAnswerCardSchema.safeParse({
        template: 'schedule_brief',
        items: Array.from({ length: 7 }, (_, i) => ({ label: `L${i}`, value: `V${i}` })),
      }).success,
      false
    );
  });

  it('sanitizes card fields, clamps lengths, strips HTML/emoji, and drops invalid cards gracefully', () => {
    assert.equal(sanitizeAiAnswerCard(null), undefined);
    assert.equal(sanitizeAiAnswerCard({ template: 'unknown' }), undefined);

    const clean = sanitizeAiAnswerCard({
      template: 'qa_answer',
      badge: '🔥<b>明日小考提醒超長標題</b>',
      title: '🎉 明天物理與數學考試整理清單超級無敵長標題測試',
      cta: 'https://phishing.example',
      source_note: '依據：第14週課表與 Classroom 公告（超過二十八個字元應截斷）',
      items: [
        { label: '<b>物理</b>', value: '考力學 🎯', tag: 'exam' },
        { label: '', value: 'empty label skipped' },
        { label: '數學', value: '交學資', tag: 'invalid_tag' },
        ...Array.from({ length: 8 }, (_, i) => ({ label: `科目${i}`, value: `項目${i}` })),
      ],
    });

    assert.ok(clean);
    assert.equal(clean.template, 'qa_answer');
    assert.ok((clean.badge?.length ?? 0) <= 10);
    assert.ok(!clean.badge?.includes('<') && !clean.badge?.includes('🔥'));
    assert.ok((clean.title?.length ?? 0) <= 24);
    assert.equal(clean.cta, undefined, 'Invalid CTA URL must be stripped');
    assert.ok((clean.source_note?.length ?? 0) <= 28);
    assert.equal(clean.items?.length, 6, 'Should cap items at 6');
    assert.equal(clean.items?.[0]?.label, '物理');
    assert.equal(clean.items?.[0]?.value, '考力學');
    assert.equal(clean.items?.[0]?.tag, 'exam');
    assert.equal(clean.items?.[1]?.tag, undefined, 'Invalid tag dropped cleanly');
  });

  it('attaches sanitized card in parseTasksWithGemini and ignores invalid card payloads', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      action: 'answer',
                      summary: '明日考試',
                      answer: '明天有物理小考和數學作業要交，記得提早準備。',
                      card: {
                        template: 'schedule_brief',
                        badge: '明日重點',
                        title: '明天 2 筆待辦',
                        items: [
                          { label: '第1節 物理', value: '小考', tag: 'exam' },
                          { label: '第6節 數學', value: '交學資', tag: 'homework' },
                        ],
                        cta: 'timetable',
                        source_note: '依據：本週課表',
                      },
                      tasks: [],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    try {
      const res = await parseTasksWithGemini({ GEMINI_API_KEY: 'test-key' }, '明天有什麼考試作業？');
      assert.equal(res.action, 'answer');
      assert.equal(res.card?.template, 'schedule_brief');
      assert.equal(res.card?.items?.length, 2);
      assert.equal(res.card?.source_note, '依據：本週課表');
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('CoT Hygiene: sanitizeThoughts & self-healing thought reset', () => {
  it('strips internal [ID: ...], inline slot IDs, XML wrappers, fenced blocks, and internal JSON dumps', () => {
    const raw = [
      '**分析需求**',
      '查看 <untrusted_user_input>明天考什麼</untrusted_user_input> 與 <classroom_data>物理結報</classroom_data>。',
      '比對到課表項目 [ID: w12_1-4_0] 以及 w12_6-2_1，參考 <group_chat_history>昨天的對話</group_chat_history>。',
      '```json',
      '{"action":"answer","tasks":[]}',
      '```',
      '準備輸出 {"action": "answer", "slot_key": "1-4", "tasks": [{"day_of_week": 4}]} 給使用者。',
    ].join('\n');

    const cleaned = sanitizeThoughts(raw);
    assert.ok(cleaned.includes('**分析需求**'), 'Preserves readable reasoning text & bold headings');
    assert.ok(cleaned.includes('明天考什麼'), 'Preserves inner text after stripping XML tags');
    assert.ok(!cleaned.includes('[ID:'), 'Strips bracketed todo IDs');
    assert.ok(!cleaned.includes('w12_1-4_0') && !cleaned.includes('w12_6-2_1'), 'Strips inline slot IDs');
    assert.ok(!cleaned.includes('<untrusted_user_input>'), 'Strips untrusted_user_input tags');
    assert.ok(!cleaned.includes('<classroom_data>'), 'Strips classroom_data tags');
    assert.ok(!cleaned.includes('<group_chat_history>'), 'Strips group_chat_history tags');
    assert.ok(!cleaned.includes('```'), 'Strips fenced code blocks');
    assert.ok(!cleaned.includes('"slot_key"'), 'Strips raw internal JSON object dumps');
  });

  it('sanitizes streamed thoughts and clears stale thoughts when self-healing Q&A retry runs', async () => {
    const origFetch = globalThis.fetch;
    const encoder = new TextEncoder();
    let callCount = 0;

    globalThis.fetch = async () => {
      callCount += 1;
      if (callCount === 1) {
        const ssePayload = [
          `data: ${JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      thought: true,
                      text: '檢查 [ID: w14_1-4_0] <untrusted_user_input>物理結報</untrusted_user_input>，似乎要新增事項。',
                    },
                  ],
                },
              },
            ],
          })}\n\n`,
          `data: ${JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        action: 'add',
                        summary: '誤判為新增',
                        tasks: [
                          {
                            date: '2026-12-31',
                            day_of_week: 4,
                            period: 1,
                            subject: '物理',
                            category: 'homework',
                            content: '物理結報',
                          },
                        ],
                      }),
                    },
                  ],
                },
              },
            ],
          })}\n\n`,
        ].join('');
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(ssePayload));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }

      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      action: 'answer',
                      summary: '物理結報時間',
                      answer: '物理結報在 12/31（四）第 1 節繳交。',
                      tasks: [],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const deltas = [];
    let resetCount = 0;
    try {
      const result = await parseTasksWithGemini(
        { GEMINI_API_KEY: 'test-key' },
        '什麼時候要交物理結報？',
        [],
        {
          includeThoughts: true,
          onThought: (d) => deltas.push(d),
          onThoughtReset: () => {
            resetCount += 1;
          },
        }
      );
      assert.equal(callCount, 2, 'Self-healing second pass should run');
      assert.equal(result.action, 'answer');
      assert.equal(result.thoughts, undefined, 'Stale first-pass thoughts must be cleared');
      assert.ok(resetCount >= 1, 'onThoughtReset must fire to clear streamed stale thoughts');
      assert.ok(
        deltas.every((d) => !d.includes('[ID:') && !d.includes('<untrusted_user_input>')),
        'Streamed thought deltas must be sanitized'
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('LINE Webhook AI Answer Card Routing & Fallback', () => {
  let db;
  let env;
  let app;
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    clearIsolateCache();
    db = createSqliteD1();
    env = makeEnv(db);
    app = createApp();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    clearIsolateCache();
  });

  it('sends Flex card for explicit @Mo structured answers, plain text for short/unmentioned answers, and falls back to plain text on Flex delivery failure', async () => {
    const sentReplies = [];
    let mode = 'card_ok';

    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('generativelanguage.googleapis.com')) {
        const answerPayload =
          mode === 'short_answer'
            ? {
                action: 'answer',
                summary: '簡短回覆',
                answer: '明天第 3 節考數學。',
                card: {
                  template: 'qa_answer',
                  badge: '明日考試',
                  title: '數學小考',
                  items: [{ label: '第3節 數學', value: '小考', tag: 'exam' }],
                },
                tasks: [],
              }
            : {
                action: 'answer',
                summary: '明日課堂事項整理',
                answer: '明天第 1 節有物理小考，第 6 節要繳交數學學資，記得先準備好。',
                card: {
                  template: 'schedule_brief',
                  badge: '明日重點',
                  title: '明天 2 筆課堂事項',
                  items: [
                    { label: '第1節 物理', value: '力學小考', tag: 'exam' },
                    { label: '第6節 數學', value: '繳交數學學資', tag: 'homework' },
                  ],
                  cta: 'timetable',
                  source_note: '依據：本週課表',
                },
                tasks: [],
              };
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify(answerPayload) }] } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('api.line.me/v2/bot/message/reply')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        const msg = body.messages?.[0];
        sentReplies.push({ mode, msg });
        if (mode === 'flex_fail' && msg?.type === 'flex') {
          return new Response('Invalid Flex', { status: 400 });
        }
        return new Response('{}', { status: 200 });
      }
      if (url.includes('api.line.me/v2/bot/group/')) {
        return new Response(JSON.stringify({ groupName: '高二10班' }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    };

    const sendEvent = async (text, eventId, replyToken) => {
      const body = makeWebhookPayload({ text, eventId, replyToken });
      const res = await app.fetch(
        new Request('https://morrow.test/api/webhook', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-line-signature': signLineBody(body),
          },
          body,
        }),
        env
      );
      assert.equal(res.status, 200);
    };

    // 1. Explicit @Mo with 2+ items -> Flex card
    mode = 'card_ok';
    await sendEvent('@Mo 明天有什麼考試作業？', 'evt-card-ok', 'rt-1');
    assert.equal(sentReplies.at(-1)?.msg?.type, 'flex', 'Explicit @Mo multi-item answer must use Flex card');

    // 2. Unmentioned passive group Q&A -> STRICTLY plain text even when model suggests a card
    mode = 'passive_unmentioned';
    await sendEvent('明天有什麼考試作業？', 'evt-passive', 'rt-2');
    assert.equal(sentReplies.at(-1)?.msg?.type, 'text', 'Unmentioned passive Q&A must stay plain_text');

    // 3. Explicit @Mo with short (<30 chars) answer and <2 items -> plain text
    mode = 'short_answer';
    // Wait past 3s cooldown? Use a different event? Wait — webhook has 3s per-group isolate cooldown on mention_C_CLASS_GROUP!
    // Let's check: groupCooldowns is keyed by `mention_${groupId}`. So wait or advance Date.now!
    const realNow = Date.now;
    Date.now = () => realNow() + 10_000;
    try {
      await sendEvent('@Mo 明天要考數學嗎？', 'evt-short', 'rt-3');
      assert.equal(sentReplies.at(-1)?.msg?.type, 'text', 'Short single-item answer must stay plain_text');

      // 4. Explicit @Mo Flex send fails -> falls back to plain text automatically
      mode = 'flex_fail';
      Date.now = () => realNow() + 20_000;
      await sendEvent('@Mo 明天有什麼考試作業？', 'evt-flex-fail', 'rt-4');
      const flexFailReplies = sentReplies.filter((r) => r.mode === 'flex_fail');
      assert.equal(flexFailReplies.length, 2, 'Should attempt Flex then fall back to plain text');
      assert.equal(flexFailReplies[0]?.msg?.type, 'flex');
      assert.equal(flexFailReplies[1]?.msg?.type, 'text');
    } finally {
      Date.now = realNow;
    }
  });
});
