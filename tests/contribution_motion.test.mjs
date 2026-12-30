import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  CONTRIBUTION_EVENT,
  CONTRIBUTION_HOLD_MS,
  celebrateContribution,
  contributionCopy,
} from '../web/src/lib/celebration.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const read = (path) => readFileSync(resolve(REPO_ROOT, path), 'utf8');

const celebrationTs = read('web/src/lib/celebration.ts');
const celebrationComponent = read('web/src/components/ContributionCelebration.tsx');
const celebrationCss = read('web/src/styles/celebration.css');
const layoutSource = read('web/src/app/layout.tsx');
const slotSheetSource = read('web/src/components/SlotSheet.tsx');
const moPasteSource = read('web/src/components/MoPaste.tsx');
const packageJson = JSON.parse(read('package.json'));

/** Extract a brace-delimited block starting at `selector` (handles nested braces). */
function cssBlock(source, selector) {
  const start = source.indexOf(selector);
  assert.ok(start >= 0, `expected to find ${selector}`);
  const open = source.indexOf('{', start);
  assert.ok(open >= 0, `expected an opening brace after ${selector}`);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  throw new Error(`unclosed block for ${selector}`);
}

describe('contribution copy', () => {
  it('formats add copy with a category label, count or generic fallback', () => {
    assert.deepEqual(contributionCopy({ kind: 'add', points: 3, label: '考試' }), {
      title: '貢獻 +3',
      subtitle: '考試',
    });
    assert.deepEqual(contributionCopy({ kind: 'add', points: 4, count: 2 }), {
      title: '貢獻 +4',
      subtitle: '已加入 2 筆事項',
    });
    assert.deepEqual(contributionCopy({ kind: 'add', points: 2 }), {
      title: '貢獻 +2',
      subtitle: '已記錄你的貢獻',
    });
    assert.deepEqual(contributionCopy({ kind: 'add', points: 5, count: 3, label: '  ' }), {
      title: '貢獻 +5',
      subtitle: '已加入 3 筆事項',
    });
    // A single item never gets the multi-item copy.
    assert.deepEqual(contributionCopy({ kind: 'add', points: 3, count: 1 }), {
      title: '貢獻 +3',
      subtitle: '已記錄你的貢獻',
    });
  });

  it('formats remove copy with points only when they were actually revoked', () => {
    assert.deepEqual(contributionCopy({ kind: 'remove', points: 3 }), {
      title: '已刪除',
      subtitle: '貢獻 −3',
    });
    assert.deepEqual(contributionCopy({ kind: 'remove', points: 0 }), {
      title: '已刪除',
      subtitle: '已從課表移除',
    });
    assert.deepEqual(contributionCopy({ kind: 'remove', points: 2, label: '作業' }), {
      title: '已刪除',
      subtitle: '貢獻 −2',
    });
  });

  it('normalizes odd points without throwing', () => {
    assert.equal(contributionCopy({ kind: 'add', points: Number.NaN }).title, '貢獻 +0');
    assert.equal(contributionCopy({ kind: 'add', points: -4 }).title, '貢獻 +0');
    assert.equal(contributionCopy({ kind: 'remove', points: -1 }).subtitle, '已從課表移除');
  });
});

describe('celebration event helper', () => {
  it('exports the event name, hold time and a TS-erasable dispatcher', () => {
    assert.equal(CONTRIBUTION_EVENT, 'morrow:contribution');
    assert.ok(CONTRIBUTION_HOLD_MS >= 2000 && CONTRIBUTION_HOLD_MS <= 2200);
    assert.ok(!/\benum\b|\bnamespace\b/.test(celebrationTs), 'celebration.ts stays erasable for node:test');
    assert.doesNotMatch(celebrationTs, /@shared\//, 'celebration.ts must not import app aliases');
  });

  it('is SSR-safe and dispatches a CustomEvent on window when available', () => {
    assert.equal(typeof window, 'undefined');
    assert.doesNotThrow(() => celebrateContribution({ kind: 'add', points: 3 }));

    const events = [];
    const fakeWindow = {
      dispatchEvent(event) {
        events.push(event);
        return true;
      },
    };
    globalThis.window = fakeWindow;
    globalThis.CustomEvent = class CustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    };
    try {
      celebrateContribution({ kind: 'remove', points: 2, label: '作業' });
    } finally {
      delete globalThis.window;
      delete globalThis.CustomEvent;
    }
    assert.equal(events.length, 1);
    assert.equal(events[0].type, CONTRIBUTION_EVENT);
    assert.deepEqual(events[0].detail, { kind: 'remove', points: 2, label: '作業' });
  });
});

describe('ContributionCelebration component', () => {
  it('listens for the event, replaces one burst at a time and auto-clears', () => {
    assert.match(celebrationComponent, /^'use client';/);
    assert.match(
      celebrationComponent,
      /import\s*\{[^}]*\bCONTRIBUTION_EVENT\b[^}]*\bCONTRIBUTION_HOLD_MS\b[^}]*\bcontributionCopy\b[^}]*\}\s*from\s*'\.\.\/lib\/celebration'/
    );
    assert.match(celebrationComponent, /window\.addEventListener\(CONTRIBUTION_EVENT, onContribution\)/);
    assert.match(celebrationComponent, /window\.removeEventListener\(CONTRIBUTION_EVENT, onContribution\)/);
    assert.match(celebrationComponent, /nextId\.current \+= 1;/);
    assert.match(celebrationComponent, /setBurst\(\{ \.\.\.detail, id: nextId\.current \}\)/);
    assert.match(celebrationComponent, /key=\{burst\.id\}/, 'a newer event restarts the burst');
    assert.match(celebrationComponent, /if \(clearTimer !== null\) clearTimeout\(clearTimer\);/);
    assert.match(celebrationComponent, /clearTimer = setTimeout\([\s\S]*?setBurst\(null\);[\s\S]*?\}, CONTRIBUTION_HOLD_MS\)/);
    assert.match(celebrationComponent, /clearTimeout\(clearTimer\)/, 'unmount cleanup clears the timer');
    assert.match(celebrationComponent, /if \(!burst\) return null;/);
  });

  it('renders a manual popover decorative layer with the Mo face', () => {
    assert.match(celebrationComponent, /popover="manual"/);
    assert.match(celebrationComponent, /aria-hidden="true"/);
    assert.match(celebrationComponent, /data-kind=\{burst\.kind\}/);
    assert.match(celebrationComponent, /typeof layer\.showPopover !== 'function'/);
    assert.match(celebrationComponent, /layer\.showPopover\(\)/);
    assert.match(celebrationComponent, /\}, \[burst\]\);/);
    assert.match(celebrationComponent, /import \{ Mo \} from '\.\/Scene'/);
    assert.match(celebrationComponent, /<Mo\b[^>]*\/>/);
    assert.match(celebrationComponent, /contribution-card glass/);
    assert.match(celebrationComponent, /className="contribution-title">\{copy\.title\}/);
    assert.match(celebrationComponent, /className="contribution-subtitle">\{copy\.subtitle\}/);
    assert.match(celebrationComponent, /className="contribution-badge"/);
    const sparks = celebrationComponent.match(/className="contribution-spark s\d"/g) ?? [];
    assert.ok(sparks.length >= 4 && sparks.length <= 6, `4-6 decorative sparks, got ${sparks.length}`);
  });

  it('is mounted once in the layout inside AppProvider with its CSS after chrome-motion', () => {
    assert.match(layoutSource, /import \{ ContributionCelebration \} from '\.\.\/components\/ContributionCelebration';/);
    assert.equal((layoutSource.match(/<ContributionCelebration \/>/g) ?? []).length, 1);
    const providerAt = layoutSource.indexOf('<AppProvider>');
    const componentAt = layoutSource.indexOf('<ContributionCelebration />');
    const providerEndAt = layoutSource.indexOf('</AppProvider>');
    assert.ok(componentAt > providerAt && componentAt < providerEndAt, 'mounted inside AppProvider');
    assert.ok(componentAt > layoutSource.indexOf('<UndoBar />'), 'near UndoBar');

    const appAt = layoutSource.indexOf("import '../styles/app.css';");
    const chromeAt = layoutSource.indexOf("import '../styles/chrome-motion.css';");
    const celebrationAt = layoutSource.indexOf("import '../styles/celebration.css';");
    assert.ok(appAt >= 0 && chromeAt > appAt, 'chrome-motion after app.css');
    assert.ok(celebrationAt > chromeAt, 'celebration.css loads after chrome-motion.css');
  });
});

describe('add, delete and Mo paste wiring', () => {
  it('celebrates a manual add with the chosen category points and label', () => {
    const addForm = slotSheetSource.slice(slotSheetSource.indexOf('async function add()'));
    assert.match(slotSheetSource, /import \{ celebrateContribution \} from '\.\.\/lib\/celebration';/);
    assert.match(slotSheetSource, /CATEGORY_LABEL/);
    assert.match(slotSheetSource, /pointsForCategory/);
    assert.match(
      addForm,
      /if \(ok\) \{[\s\S]*?setDraft\(''\);[\s\S]*?setCategory\(null\);[\s\S]*?celebrateContribution\(\{ kind: 'add', points: pointsForCategory\(chosen\), label: CATEGORY_LABEL\[chosen\] \}\);[\s\S]*?\} else \{/
    );
  });

  it('celebrates delete with revoked points only for the item author, keeping the undo toast', () => {
    const remove = slotSheetSource.slice(slotSheetSource.indexOf('const remove = (item: Item'));
    const end = remove.indexOf('const save =');
    const removeBody = remove.slice(0, end);
    assert.match(removeBody, /const ok = await run\('刪除'/);
    assert.match(removeBody, /if \(!ok\) return;/);
    assert.match(removeBody, /const points = item\.author\?\.userId \? pointsForCategory\(categoryOf\(item\)\) : 0;/);
    assert.match(
      removeBody,
      /celebrateContribution\(\{ kind: 'remove', points, \.\.\.\(points > 0 \? \{ label: CATEGORY_LABEL\[categoryOf\(item\)\] \} : \{\}\) \}\);/
    );
    assert.ok(removeBody.includes('/api/contributions/revoke'), 'revoke API call stays');
    assert.ok(removeBody.includes('app.setUndo('), 'undo toast stays');
    assert.ok(
      removeBody.indexOf('const ok = await run') < removeBody.indexOf('celebrateContribution'),
      'celebrates only after the write succeeds'
    );
  });

  it('celebrates Mo paste once with summed points and a shared label only', () => {
    const addSelected = moPasteSource.slice(moPasteSource.indexOf('async function addSelected'));
    const end = addSelected.indexOf('if (added > 0 && !rows)');
    const body = addSelected.slice(0, end);
    assert.match(moPasteSource, /import \{ celebrateContribution \} from '\.\.\/lib\/celebration';/);
    assert.match(body, /if \(ok\) \{/);
    assert.match(body, /const points = chosen\.reduce\(\(sum, row\) => sum \+ pointsForCategory\(row\.category\), 0\);/);
    assert.match(body, /const sameCategory = chosen\.every\(\(row\) => row\.category === chosen\[0\]\.category\);/);
    assert.match(
      body,
      /celebrateContribution\(\{\s*kind: 'add',\s*points,\s*count: chosen\.length,\s*\.\.\.\(sameCategory \? \{ label: CATEGORY_LABEL\[chosen\[0\]\.category\] \} : \{\}\),\s*\}\);/
    );
    assert.equal((body.match(/celebrateContribution\(/g) ?? []).length, 1, 'celebrates once per batch');
    assert.ok(body.includes('setAdded(chosen.length)'), 'done note state stays');
    assert.ok(moPasteSource.includes('加好 ${added} 件了'), 'done note stays');
  });

  it('does not celebrate toggles, edits or undo restores', () => {
    const toggle = slotSheetSource.slice(slotSheetSource.indexOf('const toggle ='), slotSheetSource.indexOf('const remove ='));
    const save = slotSheetSource.slice(slotSheetSource.indexOf('const save ='), slotSheetSource.indexOf('if (list.length === 0)'));
    assert.ok(!toggle.includes('celebrateContribution'));
    assert.ok(!save.includes('celebrateContribution'));

    const remove = slotSheetSource.slice(slotSheetSource.indexOf('const remove ='), slotSheetSource.indexOf('const save ='));
    const restore = remove.slice(remove.indexOf('restore: async () =>'));
    assert.ok(restore.length > 0, 'the undo restore handler exists');
    assert.ok(!restore.includes('celebrateContribution'), 'undo restore does not replay the celebration');
  });
});

describe('celebration.css', () => {
  it('resets the popover UA box and hides until :popover-open', () => {
    const layer = cssBlock(celebrationCss, '.contribution-celebration {');
    assert.match(layer, /position:\s*fixed;/);
    assert.match(layer, /inset:\s*0;/);
    assert.match(layer, /width:\s*100%;/);
    assert.match(layer, /height:\s*100%;/);
    assert.match(layer, /max-width:\s*none;/);
    assert.match(layer, /max-height:\s*none;/);
    assert.match(layer, /margin:\s*0;/);
    assert.match(layer, /border:\s*0;/);
    assert.match(layer, /background:\s*transparent;/);
    assert.match(layer, /overflow:\s*hidden;/);
    assert.match(layer, /display:\s*grid;/);
    assert.match(layer, /place-items:\s*center;/);
    assert.match(layer, /pointer-events:\s*none;/);
    assert.match(
      celebrationCss,
      /\.contribution-celebration\[popover\]:not\(:popover-open\)\s*\{\s*display:\s*none;\s*\}/
    );
  });

  it('only animates transform and opacity, with no transition: all', () => {
    assert.doesNotMatch(celebrationCss, /transition:\s*all\b/);
    const keyframes = [...celebrationCss.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]);
    assert.ok(keyframes.length >= 5, 'defines the burst keyframes');
    for (const name of keyframes) {
      const body = cssBlock(celebrationCss, `@keyframes ${name}`);
      const properties = [...body.matchAll(/(?:^|[;{\s])([a-z-]+)\s*:/g)].map((m) => m[1]);
      assert.ok(properties.length > 0, `${name} has declarations`);
      for (const property of properties) {
        assert.ok(
          ['opacity', 'transform', 'translate', 'scale'].includes(property),
          `${name} must not animate ${property}`
        );
      }
    }
  });

  it('uses the shared spring/easing tokens and distinct add/remove variants', () => {
    const foundationCss = read('web/src/styles/foundation.css');
    const snappyMatch = /--spring-snappy:\s*linear\(([^)]+)\);/.exec(foundationCss);
    const pressMatch = /--spring-press:\s*linear\(([^)]+)\);/.exec(foundationCss);
    assert.ok(snappyMatch && pressMatch, 'foundation.css defines --spring-snappy and --spring-press');
    const snappySamples = snappyMatch[1].split(',').map((v) => Number(v.trim()));
    const pressSamples = pressMatch[1].split(',').map((v) => Number(v.trim()));
    assert.ok(Math.max(...snappySamples) > 1.001, 'celebration --spring-snappy has genuine subtle overshoot');
    assert.equal(snappySamples.at(-1), 1);
    assert.equal(Math.max(...pressSamples), 1);

    assert.match(celebrationCss, /data-kind='add'/);
    assert.match(celebrationCss, /data-kind='remove'/);
    assert.match(celebrationCss, /var\(--spring-snappy\)/);
    assert.match(celebrationCss, /var\(--spring-press\)/);
    assert.match(celebrationCss, /var\(--ease-out-quart\)/);
    assert.match(celebrationCss, /var\(--radius-xl\)/);
    assert.match(celebrationCss, /var\(--mo-body\)/);
    assert.match(celebrationCss, /var\(--clay-text\)/);
    assert.match(celebrationCss, /var\(--text-secondary\)/);

    const cardAdd = cssBlock(celebrationCss, '@keyframes contribution-card-add');
    assert.match(cardAdd, /opacity:\s*0/);
    assert.match(cardAdd, /opacity:\s*1/);
    assert.match(cardAdd, /scale\(0\.9\)/);
    assert.match(cardAdd, /100% \{ opacity: 0;/, 'fades out by 2s');
    assert.match(celebrationCss, /animation:\s*contribution-card-add 2000ms/);

    const pop = cssBlock(celebrationCss, '@keyframes contribution-mo-pop');
    assert.match(pop, /scale\(0\.5\)/);
    assert.match(pop, /scale\(1\.08\)/);
    assert.match(pop, /rotate\(/);
    assert.match(celebrationCss, /@keyframes contribution-halo/);
    assert.match(celebrationCss, /@keyframes contribution-spark/);
    assert.match(celebrationCss, /@keyframes contribution-mo-float/);

    const dip = cssBlock(celebrationCss, '@keyframes contribution-mo-dip');
    assert.match(dip, /translateY\(-6px\)/);
    assert.match(dip, /scale\(0\.94\)/);
    assert.match(celebrationCss, /@keyframes contribution-dust/);
    assert.match(celebrationCss, /animation-name:\s*contribution-card-remove/);
  });

  it('keeps reduced motion static: no pop/spin/spark movement, short opacity fade <= 150ms', () => {
    const reduced = cssBlock(celebrationCss, '@media (prefers-reduced-motion: reduce)');
    assert.match(reduced, /\.contribution-card\s*\{[^}]*animation:\s*contribution-card-fade (\d+)ms linear both !important;/);
    const fadeMs = Number(/contribution-card-fade (\d+)ms/.exec(reduced)[1]);
    assert.ok(fadeMs > 0 && fadeMs <= 150, `reduced fade ${fadeMs}ms <= 150ms`);
    assert.match(reduced, /transform:\s*none !important;/);
    assert.match(reduced, /\.contribution-spark[^{]*\{[^}]*animation:\s*none !important;/);
    assert.ok(!/rotate\(|translate\(|scale\(/.test(reduced.slice(reduced.indexOf('@media'))), 'no motion transforms under reduced motion');
    const fade = cssBlock(celebrationCss, '@keyframes contribution-card-fade');
    assert.doesNotMatch(fade, /transform|translate|scale|rotate/);
    assert.match(fade, /opacity:\s*0/);
    assert.match(fade, /opacity:\s*1/);
  });

  it('adds no third-party dependency and keeps the local test runnable', () => {
    const deps = Object.keys(packageJson.dependencies ?? {});
    assert.ok(!deps.some((name) => /confetti|motion|canvas/i.test(name)), 'no new celebration libraries');
    assert.ok(!celebrationCss.includes('@import'), 'no remote stylesheet');
    assert.ok(!celebrateContribution.toString().includes('fetch'), 'no network dependency');
  });
});
