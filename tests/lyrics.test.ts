import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isSafeYouTubeCaptionUrl, parseLrc, parseSongQuery } from '../worker/src/services/lyrics.ts';

describe('synced lyrics service (unit)', () => {
  it('parses standard LRC timestamps, multi-tag lines, and skips credits', () => {
    const lrc = [
      '[00:00.00]作詞：方文山',
      '[00:12.50]故事的小黃花',
      '[00:16.25][01:40.00]從出生那年就飄著',
      '[00:20.125]童年的盪鞦韆',
      '[00:24.00]   ',
    ].join('\n');

    const lines = parseLrc(lrc);
    assert.equal(lines.length, 4);
    assert.deepEqual(lines[0], { time: 12.5, text: '故事的小黃花' });
    assert.deepEqual(lines[1], { time: 16.25, text: '從出生那年就飄著' });
    assert.deepEqual(lines[2], { time: 20.13, text: '童年的盪鞦韆' });
    assert.deepEqual(lines[3], { time: 100, text: '從出生那年就飄著' });
  });

  it('extracts artist/track and CJK variants from messy YouTube MV titles', () => {
    const a = parseSongQuery('周杰倫 Jay Chou【晴天 Sunny Day】Official MV');
    assert.equal(a.artist, '周杰倫 Jay Chou');
    assert.equal(a.track, '晴天 Sunny Day');
    assert.ok(a.queries.includes('周杰倫 晴天'));

    const b = parseSongQuery('YOASOBI「アイドル」 Official Music Video | 推しの子');
    assert.equal(b.artist, 'YOASOBI');
    assert.equal(b.track, 'アイドル');
    assert.ok(b.queries[0] === 'YOASOBI アイドル');

    const c = parseSongQuery('五月天 Mayday - 突然好想你 (Official Music Video) [HD]');
    assert.equal(c.artist, '五月天 Mayday');
    assert.equal(c.track, '突然好想你');
    assert.ok(c.queries.includes('五月天 突然好想你'));
  });

  it('allows only HTTPS YouTube timedtext URLs for caption fetches', () => {
    assert.equal(
      isSafeYouTubeCaptionUrl('https://www.youtube.com/api/timedtext?v=abc12345678&lang=zh-TW'),
      true
    );
    assert.equal(
      isSafeYouTubeCaptionUrl('https://youtube.com/api/timedtext?v=abc12345678'),
      true
    );
    assert.equal(
      isSafeYouTubeCaptionUrl('http://www.youtube.com/api/timedtext?v=abc12345678'),
      false
    );
    assert.equal(
      isSafeYouTubeCaptionUrl('https://evil.example/api/timedtext?v=abc12345678'),
      false
    );
    assert.equal(
      isSafeYouTubeCaptionUrl('https://youtube.com.evil.example/api/timedtext?v=abc12345678'),
      false
    );
    assert.equal(
      isSafeYouTubeCaptionUrl('https://www.youtube.com/watch?v=abc12345678'),
      false
    );
    assert.equal(isSafeYouTubeCaptionUrl('not-a-url'), false);
  });
});
