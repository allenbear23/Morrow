import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTomorrowScheduleMessage,
  createAiAnswerCard,
  createAiTaskConfirmationCard,
  createAiTaskDeletionCard,
  createGroupBindCard,
  createGroupInfoCard,
  createGroupWelcomeCard,
  createPromptInjectionWarningCard,
  createSlideUploadZoneCard,
  createUserProfileCard,
  getCategoryStyle,
} from '../worker/src/services/line.ts';
import {
  buildSeatReminderFlexMessage,
  buildSeatReminderTextMessage,
  MODE_LABELS,
} from '../worker/src/services/seatReminders.ts';
import {
  FLEX_PRIMARY_CTA_LABEL,
  FLEX_THEMES,
  getFlexTheme,
  safeAltText,
} from '../worker/src/services/lineFlexTheme.ts';

const SITE_URL = 'https://morrow.class10.tw/';

function walkNodes(node, visit, boxDepth = 0) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) walkNodes(item, visit, boxDepth);
    return;
  }
  const nextDepth = node.type === 'box' ? boxDepth + 1 : boxDepth;
  visit(node, nextDepth);
  for (const key of ['header', 'hero', 'body', 'footer', 'contents']) {
    if (key in node) walkNodes(node[key], visit, nextDepth);
  }
}

function collectTexts(flexMessage) {
  const texts = [];
  walkNodes(flexMessage.contents, (node) => {
    if (node.type === 'text') {
      if (typeof node.text === 'string') texts.push(node.text);
      if (Array.isArray(node.contents)) {
        texts.push(node.contents.map((s) => s.text ?? '').join(''));
      }
    }
  });
  return texts;
}

function parseHexRgb(hex) {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex) {
  const [r, g, b] = parseHexRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgHex, bgHex) {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function assertValidFlexCard(flexMessage, label, opts = {}) {
  assert.equal(flexMessage.type, 'flex', `${label}: must be flex message`);
  assert.equal(typeof flexMessage.altText, 'string', `${label}: altText must be string`);
  assert.ok(flexMessage.altText.length > 0, `${label}: altText must not be empty`);
  assert.ok(flexMessage.altText.length <= 400, `${label}: altText must be <= 400 chars`);

  const bubble = flexMessage.contents;
  assert.ok(bubble && typeof bubble === 'object', `${label}: contents must exist`);
  assert.equal(bubble.type, 'bubble', `${label}: contents must be bubble`);
  assert.equal(bubble.size, 'mega', `${label}: bubble size must be unified mega`);

  assert.ok(bubble.styles && typeof bubble.styles === 'object', `${label}: explicit styles required`);
  assert.equal(
    typeof bubble.styles.body?.backgroundColor,
    'string',
    `${label}: styles.body.backgroundColor required`
  );
  if (bubble.header) {
    assert.equal(
      typeof bubble.styles.header?.backgroundColor,
      'string',
      `${label}: styles.header.backgroundColor required when header exists`
    );
  }
  if (bubble.footer) {
    assert.equal(
      typeof bubble.styles.footer?.backgroundColor,
      'string',
      `${label}: styles.footer.backgroundColor required when footer exists`
    );
  }

  const serialized = JSON.stringify(flexMessage);
  const byteSize = Buffer.byteLength(serialized, 'utf8');
  assert.ok(byteSize <= 30 * 1024, `${label}: JSON byte size ${byteSize} exceeds 30KB`);
  assert.ok(!serialized.includes('#C44614') && !serialized.includes('#c44614'), `${label}: stale #C44614 found`);
  assert.ok(
    !serialized.includes('morrow.allenwesu.workers.dev'),
    `${label}: stale workers.dev fallback URL found`
  );

  let maxBoxDepth = 0;
  let pillButtonCount = 0;
  walkNodes(bubble, (node, boxDepth) => {
    if (boxDepth > maxBoxDepth) maxBoxDepth = boxDepth;

    if (node.type === 'text') {
      assert.notEqual(node.size, 'xxs', `${label}: text "${node.text ?? ''}" must not use xxs`);
      assert.equal(node.scaling, true, `${label}: text "${node.text ?? ''}" must enable scaling: true`);
    }

    if (node.type === 'box' && node.action?.type === 'uri') {
      assert.ok(
        typeof node.action.uri === 'string' && node.action.uri.startsWith('https://'),
        `${label}: URI action must use https://`
      );
      assert.ok(
        typeof node.action.label === 'string' && node.action.label.length > 0,
        `${label}: URI box action must have label`
      );
      if (node.cornerRadius === '99px') {
        pillButtonCount += 1;
        assert.equal(node.paddingTop, '12px', `${label}: pill button must meet >=44px touch height`);
        assert.equal(node.paddingBottom, '12px', `${label}: pill button must meet >=44px touch height`);
        assert.ok(
          node.action.label.length <= 10,
          `${label}: pill button label "${node.action.label}" should stay concise`
        );
      } else {
        assert.equal(node.cornerRadius, '8px', `${label}: clickable item row must use 8px cornerRadius`);
        assert.ok(
          node.action.label.length <= 20,
          `${label}: clickable item row label "${node.action.label}" must stay <= 20 chars`
        );
      }
    }
  });

  assert.ok(maxBoxDepth <= 20, `${label}: box nesting depth ${maxBoxDepth} exceeds LINE cap 20`);
  if (opts.allowNoCta) {
    assert.equal(pillButtonCount, 0, `${label}: cta=none card must omit pill CTA`);
  } else {
    assert.ok(pillButtonCount >= 1, `${label}: card must include at least one pill CTA`);
  }
}

function makeBaseScheduleInput(overrides = {}) {
  return {
    targetDate: '2026-11-18',
    displayDateTitle: '11月18日 星期三',
    isHoliday: false,
    holidayName: null,
    isWeekend: false,
    exam: null,
    examCountdown: { examName: '第 2 次定期考', days: 13 },
    weather: {
      cityName: '臺北市',
      condition: '短暫陣雨',
      tempMin: 19,
      tempMax: 24,
      rainProb: 60,
      tip: '出門記得帶把折疊傘，傍晚微涼。',
      singleLineText: '臺北市 短暫陣雨 19~24°C 降雨率60%',
    },
    duties: [
      {
        reminderId: 1,
        title: '今日值日生',
        scheduleTime: '07:30',
        mode: 'order',
        assignedList: [
          { seatNumber: 7, displayName: '林柏宇', userId: 'U1', label: '7 號 (林柏宇)' },
          { seatNumber: 8, displayName: '陳思妤', userId: 'U2', label: '8 號 (陳思妤)' },
        ],
        summaryText: '今日值日生：7 號 (林柏宇)、8 號 (陳思妤)',
      },
    ],
    classes: [
      {
        period: 1,
        periodName: '第一節',
        time: '08:10',
        subject: '選修化學－物質與能',
        todos: [
          {
            id: 1,
            text: '[考試] 第三章酸鹼滴定小考（範圍 p.42–58）',
            category: 'exam',
            author: { displayName: '[12] 超級無敵宇宙霹靂長LINE暱稱測試王同學' },
          },
          {
            id: 2,
            text: '[帶東西] 實驗衣與護目鏡',
            category: 'bring',
            author: { displayName: '許家豪' },
          },
        ],
      },
      {
        period: 5,
        periodName: '第五節',
        time: '13:00',
        subject: '國語文',
        todos: [
          {
            id: 3,
            text: '[作業] 繳交赤壁賦學習單',
            category: 'homework',
            author: { displayName: '張語彤' },
          },
        ],
      },
      {
        period: 9,
        periodName: '其他事項',
        time: '',
        subject: '其他事項',
        todos: [
          {
            id: 4,
            text: '[事項] 班費 200 元交給總務股長',
            category: 'other',
            author: { displayName: '班長' },
          },
        ],
      },
    ],
    siteUrl: SITE_URL,
    ...overrides,
  };
}

describe('LINE Flex theme & WCAG AA contrast tokens', () => {
  it('defines complete light (default) and dark themes passing WCAG AA >= 4.5:1', () => {
    const light = getFlexTheme('light');
    const dark = getFlexTheme('dark');
    assert.equal(light, FLEX_THEMES.light);
    assert.equal(dark, FLEX_THEMES.dark);

    // Light mode contrast checks
    assert.ok(contrastRatio(light.ink, light.canvas) >= 4.5);
    assert.ok(contrastRatio(light.inkSecondary, light.canvas) >= 4.5);
    assert.ok(contrastRatio(light.inkTertiary, light.canvas) >= 4.5);
    assert.ok(contrastRatio(light.brandOnSolid, light.brand) >= 4.5);
    assert.ok(contrastRatio(light.brandText, light.canvas) >= 4.5);
    assert.ok(contrastRatio(light.brandTextStrong, light.brandSoftBg) >= 4.5);
    for (const tone of Object.values(light.category)) {
      assert.ok(contrastRatio(tone.ink, tone.bg) >= 4.5);
    }
    for (const tone of Object.values(light.status)) {
      assert.ok(contrastRatio(tone.ink, tone.bg) >= 4.5);
    }

    // Dark mode contrast checks
    assert.ok(contrastRatio(dark.ink, dark.canvas) >= 4.5);
    assert.ok(contrastRatio(dark.inkSecondary, dark.canvas) >= 4.5);
    assert.ok(contrastRatio(dark.brandOnSolid, dark.brand) >= 4.5);
    for (const tone of Object.values(dark.category)) {
      assert.ok(contrastRatio(tone.ink, tone.bg) >= 4.5);
    }
  });

  it('clamps safeAltText to <= 400 chars', () => {
    const longText = '測'.repeat(500);
    const clamped = safeAltText(longText);
    assert.equal(clamped.length, 400);
    assert.ok(clamped.endsWith('…'));
  });

  it('getCategoryStyle provides visible blue pill for `other` category', () => {
    const other = getCategoryStyle({ text: '交回條', category: 'other' });
    assert.equal(other.type, 'other');
    assert.equal(other.tagBg, '#D9E6F7');
    assert.equal(other.textColor, '#1C4A80');
    assert.equal(other.borderColor, '#A5BFE0');
  });
});

describe('Tomorrow Schedule card (all 5 state variants)', () => {
  it('renders normal schedule with sky header, frosted weather, quiet duties, grouped classes, and countdown', () => {
    const { text, flexMessage } = buildTomorrowScheduleMessage(makeBaseScheduleInput());
    assertValidFlexCard(flexMessage, 'TomorrowSchedule:normal');

    // No redundant body.action (bubble.action + footer CTA suffice)
    assert.equal(flexMessage.contents.action.uri, 'https://morrow.class10.tw');
    assert.equal(flexMessage.contents.body.action, undefined);

    const texts = collectTexts(flexMessage);
    assert.ok(texts.some((t) => t.includes('11月18日 星期三')));
    assert.ok(texts.some((t) => t.includes('4 項待辦')));
    assert.ok(texts.some((t) => t.includes('帶東西')));
    assert.ok(texts.some((t) => t.includes('距離 第 2 次定期考 還有 13 天')));
    assert.ok(texts.includes(FLEX_PRIMARY_CTA_LABEL));
    assert.ok(text.includes('11月18日 星期三'));

    // Ensure no cramped fixed 46px width on category pills
    let hasFixed46 = false;
    walkNodes(flexMessage.contents, (node) => {
      if (node.width === '46px') hasFixed46 = true;
    });
    assert.equal(hasFixed46, false);
  });

  it('renders holiday state cleanly', () => {
    const { flexMessage } = buildTomorrowScheduleMessage(
      makeBaseScheduleInput({
        isHoliday: true,
        holidayName: '行憲紀念日',
        duties: [],
        classes: [],
      })
    );
    assertValidFlexCard(flexMessage, 'TomorrowSchedule:holiday');
    const texts = collectTexts(flexMessage);
    assert.ok(texts.some((t) => t.includes('行憲紀念日')));
    assert.ok(texts.includes('國定假日'));
  });

  it('renders exam state with scheduled exam items', () => {
    const { flexMessage } = buildTomorrowScheduleMessage(
      makeBaseScheduleInput({
        exam: { start: '2026-12-01', end: '2026-12-02', name: '第 2 次定期考' },
        examCountdown: null,
      })
    );
    assertValidFlexCard(flexMessage, 'TomorrowSchedule:exam');
    const texts = collectTexts(flexMessage);
    assert.ok(texts.includes('定期考'));
    assert.ok(texts.some((t) => t.includes('明日為 第 2 次定期考')));
  });

  it('renders weekend state cleanly', () => {
    const { flexMessage } = buildTomorrowScheduleMessage(
      makeBaseScheduleInput({
        isWeekend: true,
        duties: [],
        classes: [],
        weather: null,
      })
    );
    assertValidFlexCard(flexMessage, 'TomorrowSchedule:weekend');
    const texts = collectTexts(flexMessage);
    assert.ok(texts.includes('週末'));
    assert.ok(texts.some((t) => t.includes('週末無排定課程')));
  });

  it('renders empty weekday state cleanly', () => {
    const { flexMessage } = buildTomorrowScheduleMessage(
      makeBaseScheduleInput({
        duties: [],
        classes: [],
        examCountdown: null,
      })
    );
    assertValidFlexCard(flexMessage, 'TomorrowSchedule:empty');
    const texts = collectTexts(flexMessage);
    assert.ok(texts.some((t) => t.includes('明天沒有待辦事項')));
  });

  it('links every todo item row to the exact website slot + item and shows detail preview when present', () => {
    const { flexMessage } = buildTomorrowScheduleMessage(
      makeBaseScheduleInput({
        targetDate: '2026-11-18', // Week 12, Wednesday (Day 3)
        classes: [
          {
            period: 2,
            periodName: '第 2 節',
            time: '09:10–10:00',
            subject: '英語文',
            todos: [
              {
                text: '[考] 英文單字 U5',
                category: 'exam',
                detail: '範圍：L5 單字與片語\n記得帶藍筆',
                createdAt: '2026-11-17T10:00:00.000Z',
              },
              {
                text: '[作] 習作 p.30',
                category: 'homework',
              },
            ],
          },
        ],
      })
    );
    assertValidFlexCard(flexMessage, 'TomorrowSchedule:clickable-items');

    const itemActions = [];
    walkNodes(flexMessage.contents.body, (node) => {
      if (node.type === 'box' && node.action?.type === 'uri') {
        itemActions.push(node.action);
      }
    });
    assert.equal(itemActions.length, 2);

    const url0 = new URL(itemActions[0].uri);
    assert.equal(url0.origin, 'https://morrow.class10.tw');
    assert.equal(url0.searchParams.get('w'), '12');
    assert.equal(url0.searchParams.get('d'), '3');
    assert.equal(url0.searchParams.get('p'), '2');
    assert.equal(url0.searchParams.get('item'), '2026-11-17T10:00:00.000Z');

    const url1 = new URL(itemActions[1].uri);
    assert.equal(url1.searchParams.get('p'), '2');
    assert.equal(url1.searchParams.get('item'), '習作 p.30');

    const texts = collectTexts(flexMessage);
    assert.ok(texts.includes('範圍：L5 單字與片語'));
  });
});

describe('Focus & System Liquid Glass cards (8 builders)', () => {
  it('createGroupWelcomeCard hides groupId, uses concise 1-line subtitle, and renders 2 pill CTAs', () => {
    const groupId = 'C1234567890abcdef1234567890abcdef';
    const card = createGroupWelcomeCard(groupId, '18:00', SITE_URL);
    assertValidFlexCard(card, 'GroupWelcome');
    const texts = collectTexts(card);
    assert.ok(!texts.some((t) => t.includes(groupId)), 'Welcome card must not display raw groupId');
    assert.ok(!texts.some((t) => t.includes('群組 ID')), 'Welcome card must not show group ID label');
    assert.ok(!texts.some((t) => t.includes('已成功加入本群組並就緒')));
    assert.ok(texts.includes('每天幫班上整理課表、考試與值日。'));
    assert.ok(texts.includes(FLEX_PRIMARY_CTA_LABEL));
    assert.ok(texts.includes('使用說明'));
  });

  it('createGroupBindCard hides groupId while GroupInfo & UserProfile remain diagnostic ID cards', () => {
    const groupId = 'Cabcdef1234567890';
    const bindCard = createGroupBindCard(groupId, SITE_URL);
    const infoActive = createGroupInfoCard(groupId, true, SITE_URL);
    const infoInactive = createGroupInfoCard(groupId, false, SITE_URL);
    const userCard = createUserProfileCard('U9988776655443322', SITE_URL);

    assertValidFlexCard(bindCard, 'GroupBind');
    assertValidFlexCard(infoActive, 'GroupInfo:active');
    assertValidFlexCard(infoInactive, 'GroupInfo:inactive');
    assertValidFlexCard(userCard, 'UserProfile');

    const bindTexts = collectTexts(bindCard);
    assert.ok(!bindTexts.some((t) => t.includes(groupId)), 'Bind card must not display raw groupId');
    assert.ok(bindTexts.includes('每日課表與輪值將自動推播到這裡。'));

    assert.ok(collectTexts(infoActive).includes('目前推播目標'));
    assert.ok(collectTexts(infoActive).includes(groupId));
    assert.ok(collectTexts(infoInactive).includes('未設為推播目標'));
    assert.ok(collectTexts(userCard).includes('U9988776655443322'));
  });

  it('createAiTaskConfirmationCard renders visible `other` pill and overflow summary when > 6 tasks', () => {
    const tasks = Array.from({ length: 9 }, (_, i) => ({
      week: 12,
      day: 3,
      day_name: '星期三',
      period: (i % 7) + 1,
      period_name: `第${(i % 7) + 1}節`,
      subject: i === 0 ? '班會' : '數學',
      category: i === 0 ? 'other' : i === 1 ? 'exam' : i === 2 ? 'bring' : 'homework',
      content: i === 0 ? '交校慶園遊會同意書' : `習題練習 #${i + 1}`,
    }));
    const card = createAiTaskConfirmationCard(tasks, SITE_URL, '林柏宇');
    assertValidFlexCard(card, 'AiTaskConfirmation:overflow');

    const texts = collectTexts(card);
    assert.ok(texts.includes('還有 3 筆，點開課表看全部'));
    assert.ok(texts.includes('事項'));

    // Verify `other` badge fill is distinct from its parent frosted tile (#FFFFFFE8)
    let foundOtherPill = false;
    walkNodes(card.contents, (node) => {
      if (
        node.type === 'box' &&
        node.backgroundColor === '#D9E6F7' &&
        node.borderColor === '#A5BFE0'
      ) {
        foundOtherPill = true;
      }
    });
    assert.equal(foundOtherPill, true, '`other` pill must have distinct blue fill and border');
  });

  it('createAiTaskDeletionCard is visually distinct from Confirmation and shows overflow when > 8 items', () => {
    const confirmCard = createAiTaskConfirmationCard(
      [
        {
          week: 12,
          day: 2,
          day_name: '星期二',
          period: 1,
          period_name: '第一節',
          subject: '物理',
          category: 'exam',
          content: '力學小考',
        },
      ],
      SITE_URL,
      '陳思妤'
    );
    const items = Array.from({ length: 11 }, (_, i) => ({
      text: `[作業] 數學講義第 ${i + 1} 頁`,
      day_name: '星期四',
      period_name: '第六節',
      subject: '數學',
    }));
    const deleteCard = createAiTaskDeletionCard(items, SITE_URL, '陳思妤');
    assertValidFlexCard(deleteCard, 'AiTaskDeletion:overflow');

    const confirmBg = confirmCard.contents.body.contents[0].background.startColor;
    const deleteBg = deleteCard.contents.body.contents[0].background.startColor;
    assert.notEqual(confirmBg, deleteBg, 'Deletion card gradient must differ from Confirmation card');

    const texts = collectTexts(deleteCard);
    assert.ok(texts.includes('已移除'));
    assert.ok(texts.includes('還有 3 筆，點開課表看全部'));
  });

  it('createPromptInjectionWarningCard uses concise non-orphan calm copy', () => {
    const card = createPromptInjectionWarningCard(SITE_URL);
    assertValidFlexCard(card, 'PromptInjectionWarning');
    const texts = collectTexts(card);
    assert.ok(texts.includes('安全提醒'));
    assert.ok(texts.includes('為了保護班級課表，已略過這次要求。'));
    assert.ok(texts.includes('想記小考或作業，直接留言給我就好。'));
    assert.ok(!texts.some((t) => t.includes('系統已自動阻斷並拒絕執行該要求')));
  });

  it('createSlideUploadZoneCard uses 2-row key-value tile so count never orphans', () => {
    const withZone = createSlideUploadZoneCard(
      {
        id: 42,
        title: '高二化學專題期末口頭報告',
        subject: '選修化學',
        presentationDate: '2026-12-18',
        submissionCount: 14,
      },
      SITE_URL
    );
    const withoutZone = createSlideUploadZoneCard(null, '');

    assertValidFlexCard(withZone, 'SlideUploadZone:active');
    assertValidFlexCard(withoutZone, 'SlideUploadZone:null');

    const zoneTexts = collectTexts(withZone);
    assert.ok(zoneTexts.includes('選修化學'));
    assert.ok(zoneTexts.includes('2026/12/18'));
    assert.ok(zoneTexts.includes('目前已交'));
    assert.ok(zoneTexts.includes('14 份'));
    assert.ok(zoneTexts.includes('上傳簡報'));
    assert.ok(zoneTexts.includes('班級電腦開啟'));

    // Verify date and submission count values use flex: 0 so they never orphan
    let dateFlex0 = false;
    let countFlex0 = false;
    walkNodes(withZone.contents, (node) => {
      if (node.type === 'text' && node.text === '2026/12/18' && node.flex === 0) dateFlex0 = true;
      if (node.type === 'text' && node.text === '14 份' && node.flex === 0) countFlex0 = true;
    });
    assert.equal(dateFlex0, true);
    assert.equal(countFlex0, true);

    const nullTexts = collectTexts(withoutZone);
    assert.ok(nullTexts.includes('快速上傳'));
    assert.ok(nullTexts.includes('立即上傳'));
  });

  it('buildSeatReminderFlexMessage keeps mode pill solo on top row, date under title, and preserves textV2', () => {
    const assigned = [
      { seatNumber: 3, displayName: '王小明', userId: 'U123456', label: '3 號 (王小明)' },
      {
        seatNumber: 24,
        displayName: '超級長名字的同學測試換行顯示有沒有正常',
        userId: null,
        label: '24 號 (超級長名字的同學測試換行顯示有沒有正常)',
      },
      { seatNumber: 31, displayName: null, userId: null, label: '31 號' },
    ];

    for (const mode of Object.keys(MODE_LABELS)) {
      const cardWithNote = buildSeatReminderFlexMessage(
        {
          title: '每日值日生與放學教室門窗檢查',
          content: '擦黑板、倒垃圾，放學前確認冷氣與門窗皆已關閉。',
          mode,
        },
        assigned,
        SITE_URL,
        '2026-11-18'
      );
      assertValidFlexCard(cardWithNote, `SeatReminder:${mode}:withNote`);
      const topRow = cardWithNote.contents.body.contents[0].contents[0];
      assert.equal(topRow.contents.length, 1, 'Mode pill must sit solo on top row');
      const texts = collectTexts(cardWithNote);
      assert.ok(texts.includes(MODE_LABELS[mode]));
      assert.ok(texts.includes('11月18日 星期三'));
      assert.ok(texts.includes('任務說明'));
      assert.ok(texts.includes('3 號'));
      assert.ok(texts.includes(FLEX_PRIMARY_CTA_LABEL));
    }

    const cardNoNote = buildSeatReminderFlexMessage(
      { title: '午餐抬餐', content: '   ', mode: 'order' },
      assigned.slice(0, 1),
      SITE_URL,
      '2026-11-18'
    );
    assertValidFlexCard(cardNoNote, 'SeatReminder:noNote');
    assert.ok(!collectTexts(cardNoNote).includes('任務說明'));

    // Verify buildSeatReminderTextMessage textV2 behavior is preserved untouched
    const textV2 = buildSeatReminderTextMessage(
      { title: '今日值日生', content: '記得擦黑板' },
      assigned
    );
    assert.equal(textV2.type, 'textV2');
    assert.ok(String(textV2.text).includes('{mentionUser0}'));
    assert.equal(textV2.substitution.mentionUser0.mentionee.userId, 'U123456');
  });
});

describe('Pre-designed AI Answer cards (4 templates + source_note + CTA whitelist)', () => {
  it('renders qa_answer, schedule_brief, duty_notice, and quick_tip with distinct gradients and source_note', () => {
    const qa = createAiAnswerCard(
      {
        template: 'qa_answer',
        badge: 'Classroom',
        title: '物理報告繳交期限',
        cta: 'slides',
        source_note: '依據：Classroom 11/16 公告',
      },
      '選修物理期末簡報需於 12/18（五）晚上 10 點前上傳至班級簡報區。',
      SITE_URL
    );
    const brief = createAiAnswerCard(
      {
        template: 'schedule_brief',
        badge: '明日重點',
        title: '明天共有 3 項課堂事項',
        items: [
          { label: '第一節 選修化學', value: '酸鹼滴定小考（p.42–58）', tag: 'exam' },
          { label: '第五節 國語文', value: '繳交赤壁賦學習單', tag: 'homework' },
          { label: '第七節 體育', value: '羽球拍與水壺', tag: 'bring' },
        ],
        cta: 'timetable',
        source_note: '依據：第 12 週班級課表',
      },
      '明天有化學小考、國文學習單和體育課帶羽球拍。',
      SITE_URL
    );
    const duty = createAiAnswerCard(
      {
        template: 'duty_notice',
        badge: '明日輪值',
        title: '明天的值日與抬餐名單',
        items: [
          { label: '今日值日生', value: '7 號 (林柏宇)、8 號 (陳思妤)' },
          { label: '午餐抬餐', value: '12 號 (許家豪)、13 號 (黃子軒)' },
        ],
        cta: 'mo',
        source_note: '依據：班級輪值排程',
      },
      '明天值日生是 7、8 號，午餐抬餐是 12、13 號。',
      SITE_URL
    );
    const tip = createAiAnswerCard(
      {
        template: 'quick_tip',
        badge: '小提醒',
        title: '明天目前沒有待辦事項',
        cta: 'none',
        source_note: '依據：本週課表與 Classroom',
      },
      '課表與 Classroom 都沒有查到明天的考試或作業，要直接 @Mo 幫你記下來嗎？',
      SITE_URL
    );

    assertValidFlexCard(qa, 'AiAnswer:qa_answer');
    assertValidFlexCard(brief, 'AiAnswer:schedule_brief');
    assertValidFlexCard(duty, 'AiAnswer:duty_notice');
    assertValidFlexCard(tip, 'AiAnswer:quick_tip', { allowNoCta: true });

    // Distinct gradients across templates
    const gradients = [qa, brief, duty, tip].map(
      (c) => c.contents.body.contents[0].background.startColor
    );
    assert.equal(new Set(gradients).size, 4, 'All 4 AI answer templates must use distinct sky gradients');

    // Whitelisted CTA URI checks
    assert.equal(qa.contents.action.uri, 'https://morrow.class10.tw/slides/');
    assert.equal(brief.contents.action.uri, 'https://morrow.class10.tw');
    assert.equal(duty.contents.action.uri, 'https://morrow.class10.tw/mo/');
    assert.equal(tip.contents.action, undefined);

    // Source note & category tags verified
    assert.ok(collectTexts(qa).includes('依據：Classroom 11/16 公告'));
    assert.ok(collectTexts(brief).includes('考試'));
    assert.ok(collectTexts(brief).includes('帶東西'));
    assert.ok(collectTexts(duty).includes('7 號 (林柏宇)、8 號 (陳思妤)'));
    assert.ok(collectTexts(tip).includes('依據：本週課表與 Classroom'));
  });

  it('clamps oversized badge, title, source_note, and caps items at 6 safely', () => {
    const card = createAiAnswerCard(
      {
        template: 'schedule_brief',
        badge: '超級無敵長超過十個字的標籤名稱',
        title: '這是一個超級無敵長超過二十四個字以上的標題內容用來測試截斷邏輯',
        items: Array.from({ length: 10 }, (_, idx) => ({
          label: `第 ${idx + 1} 節`,
          value: `事項內容 #${idx + 1}`,
          tag: 'other',
        })),
        cta: 'timetable',
        source_note: '依據：這是一段超過二十八個字的來源備註文字應該要被安全截斷',
      },
      '測試截斷',
      SITE_URL
    );
    assertValidFlexCard(card, 'AiAnswer:clamped');

    const texts = collectTexts(card);
    assert.ok(!texts.some((t) => t.includes('事項內容 #7')), 'Must cap items at 6');
    const topBadge = card.contents.body.contents[0].contents[0].contents[0].contents[0].text;
    const titleText = card.contents.body.contents[0].contents[1].text;
    assert.ok(topBadge.length <= 10, `badge length ${topBadge.length} must be <= 10`);
    assert.ok(titleText.length <= 24, `title length ${titleText.length} must be <= 24`);
    const noteNode = card.contents.body.contents[0].contents.at(-2);
    assert.ok(noteNode.text.length <= 28, `source_note length ${noteNode.text.length} must be <= 28`);
  });
});
