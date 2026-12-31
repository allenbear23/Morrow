import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildUpcomingCalendarTable,
  classifyObviousIntent,
  formatExistingTodosForPrompt,
  parseTasksWithGemini,
  resolvePeriodForSubject,
} from '../worker/src/services/aiParser.ts';

describe('Mo AI intent classification, calendar table, period snapping & self-healing', () => {
  it('classifies clear questions (including punctuation-free voice transcripts) as question', () => {
    const questions = [
      '什麼時候要交物理結報',
      '明天要考什麼',
      '明天有什麼作業嗎',
      '下禮拜一第幾節有數學',
      '物理實驗報告何時截止',
      '明天課表',
      '今天值日生是誰',
      '英文單字小考是哪一天',
      '明天要帶什麼？',
      '請問禮拜四有化學課嗎',
      '這週五要交什麼作業',
      '國文抽背是幾號',
    ];
    for (const q of questions) {
      assert.equal(classifyObviousIntent(q), 'question', `Expected question for: ${q}`);
    }
  });

  it('classifies declarative classroom reminders and explicit add commands as add', () => {
    const adds = [
      '明天檢查數學學資',
      '禮拜三考英文單字U5',
      '下週一帶泳具',
      '星期四交物理結報',
      '後天考國文默寫跟交習作',
      '幫我新增明天英文小考',
      '12/31 交物理實驗報告',
      '記一下禮拜五要交地理學習單',
    ];
    for (const a of adds) {
      assert.equal(classifyObviousIntent(a), 'add', `Expected add for: ${a}`);
    }
  });

  it('classifies explicit specific delete requests as delete', () => {
    assert.equal(classifyObviousIntent('刪掉明天的數學學資'), 'delete');
    assert.equal(classifyObviousIntent('取消禮拜三的英文小考'), 'delete');
  });

  it('builds an accurate 14-day calendar lookup table across year boundary', () => {
    const table = buildUpcomingCalendarTable('2026-12-28');
    assert.match(table, /2026-12-28（星期一, day_of_week: 1）：今天 \/ 這週一/);
    assert.match(table, /2026-12-29（星期二, day_of_week: 2）：明天 \/ 這週二/);
    assert.match(table, /2026-12-30（星期三, day_of_week: 3）：後天 \/ 這週三/);
    assert.match(table, /2026-12-31（星期四, day_of_week: 4）：這週四/);
    assert.match(table, /2027-01-01（星期五, day_of_week: 5）：這週五/);
    assert.match(table, /2027-01-04（星期一, day_of_week: 1）：下週一/);
  });

  it('snaps periods to the first matching class period on that day timetable', () => {
    // Thursday (Day 4) Period 1 is 物理
    assert.equal(resolvePeriodForSubject(18, 4, 9, '', '物理實驗結報'), 1);
    // Tuesday (Day 2) Period 6 & 7 are 數學 -> snaps to first matching period 6
    assert.equal(resolvePeriodForSubject(18, 2, 9, '數學', '檢查數學學資'), 6);
    // Monday (Day 1) Period 1 & 2 are 選修化學 -> snaps to period 1
    assert.equal(resolvePeriodForSubject(18, 1, 9, '', '交化學講義'), 1);
    // Thursday (Day 4) has no Math -> stays Period 9 (其他事項)
    assert.equal(resolvePeriodForSubject(18, 4, 9, '數學', '數學作業'), 9);
  });

  it('self-heals when voice question is misclassified as add by Gemini', async () => {
    const origFetch = globalThis.fetch;
    let callCount = 0;
    globalThis.fetch = async () => {
      callCount += 1;
      const body =
        callCount === 1
          ? {
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          action: 'add',
                          transcript: '什麼時候要交物理結報',
                          summary: '找到 1 件',
                          tasks: [
                            {
                              date: '2026-12-31',
                              day_of_week: 4,
                              period: 9,
                              subject: '物理',
                              category: 'homework',
                              content: '物理實驗報告繳交期限',
                            },
                          ],
                        }),
                      },
                    ],
                  },
                },
              ],
            }
          : {
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          action: 'answer',
                          summary: '物理結報繳交時間',
                          answer: '物理實驗結報在 12/31（四）第 1 節物理課繳交。',
                          tasks: [],
                        }),
                      },
                    ],
                  },
                },
              ],
            };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    try {
      const result = await parseTasksWithGemini(
        { GEMINI_API_KEY: 'test-key' },
        '',
        [{ mimeType: 'audio/webm', data: 'UklGRg==' }],
        {}
      );
      assert.equal(callCount, 2, 'Should trigger self-healing Q&A second pass');
      assert.equal(result.action, 'answer');
      assert.equal(result.transcript, '什麼時候要交物理結報');
      assert.match(result.answer ?? '', /12\/31/);
      assert.equal(result.tasks.length, 0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('fixes mismatched weekday and snaps period 9 to matching subject period on add', async () => {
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
                      action: 'add',
                      summary: '新增物理結報',
                      tasks: [
                        {
                          date: '2026-12-31', // Thursday (Day 4)
                          day_of_week: 2, // Wrong weekday from model
                          period: 9, // Lazy "other" period from model
                          subject: '物理',
                          category: 'homework',
                          content: '交物理實驗結報',
                        },
                      ],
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
      const result = await parseTasksWithGemini({ GEMINI_API_KEY: 'test-key' }, '12/31 交物理實驗結報');
      assert.equal(result.action, 'add');
      assert.equal(result.tasks.length, 1);
      assert.equal(result.tasks[0]?.day_of_week, 4);
      assert.equal(result.tasks[0]?.day_name, '星期四');
      assert.equal(result.tasks[0]?.period, 1);
      assert.equal(result.tasks[0]?.subject, '物理');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('streams thought summaries via SSE when includeThoughts/onThought is enabled', async () => {
    const origFetch = globalThis.fetch;
    const encoder = new TextEncoder();
    const ssePayload = [
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ thought: true, text: '先比對明天的課表與待辦事項。' }] } }] })}\n\n`,
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ thought: true, text: '發現明天第三節有數學小考。' }] } }] })}\n\n`,
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ action: 'answer', summary: '查詢數學考試', answer: '明天第三節有數學小考。', tasks: [] }) }] } }] })}\n\n`,
    ].join('');

    globalThis.fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      assert.ok(url.includes(':streamGenerateContent?alt=sse'));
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
    };

    const deltas = [];
    try {
      const result = await parseTasksWithGemini({ GEMINI_API_KEY: 'test-key' }, '明天要考數學嗎？', [], {
        includeThoughts: true,
        onThought: (d) => deltas.push(d),
      });
      assert.equal(result.action, 'answer');
      assert.equal(result.answer, '明天第三節有數學小考。');
      assert.deepEqual(deltas, ['先比對明天的課表與待辦事項。', '發現明天第三節有數學小考。']);
      assert.equal(result.thoughts, '先比對明天的課表與待辦事項。發現明天第三節有數學小考。');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('extracts and sanitizes task detail notes and includes existing notes in prompt context', async () => {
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
                      action: 'add',
                      summary: '新增物理小考與數學作業',
                      tasks: [
                        {
                          date: '2026-12-31',
                          day_of_week: 4,
                          period: 1,
                          subject: '物理',
                          category: 'exam',
                          content: '物理小考',
                          detail: '<b>範圍</b>：第三章牛頓運動定律 p.45-62，記得帶計算機 😊',
                        },
                        {
                          date: '2026-12-31',
                          day_of_week: 4,
                          period: 4,
                          subject: '英語文',
                          category: 'homework',
                          content: '交英文習作',
                          detail: '交英文習作',
                        },
                      ],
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
      const result = await parseTasksWithGemini(
        { GEMINI_API_KEY: 'test-key' },
        '12/31 物理小考考第三章 p.45-62 記得帶計算機，還有交英文習作'
      );
      assert.equal(result.action, 'add');
      assert.equal(result.tasks.length, 2);
      assert.equal(result.tasks[0]?.detail, '範圍：第三章牛頓運動定律 p.45-62，記得帶計算機');
      // Identical detail to content should be omitted to avoid redundant noise.
      assert.equal(result.tasks[1]?.detail, undefined);

      const promptText = formatExistingTodosForPrompt({
        'w18_1-4': [
          {
            text: '[考] 物理小考',
            category: 'exam',
            done: false,
            detail: '範圍：第三章牛頓運動定律 p.45-62\n記得帶計算機',
          },
        ],
      });
      assert.match(promptText, /物理小考｜備註：範圍：第三章牛頓運動定律 p\.45-62 記得帶計算機/);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
