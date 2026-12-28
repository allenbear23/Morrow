import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import { getWeatherForecast } from '../worker/src/services/weather.ts';

describe('weather service (OPS-07 + LOG-14)', () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    clearIsolateCache();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    clearIsolateCache();
  });

  it('fetches, formats, and caches weather forecast by target date key', async () => {
    let calls = 0;
    globalThis.fetch = async (url) => {
      calls += 1;
      assert.match(String(url), /^https:\/\/api\.open-meteo\.com\/v1\/forecast\?/);
      return new Response(
        JSON.stringify({
          daily: {
            time: ['2026-09-01', '2026-09-02'],
            weather_code: [1, 61],
            temperature_2m_max: [30.4, 24.2],
            temperature_2m_min: [23.8, 19.6],
            precipitation_probability_max: [10, 75],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const first = await getWeatherForecast('2026-09-02', '臺北市');
    assert.ok(first);
    assert.equal(first.cityName, '臺北市');
    assert.equal(first.condition, '短暫小雨');
    assert.equal(first.tempMin, 20);
    assert.equal(first.tempMax, 24);
    assert.equal(first.rainProb, 75);
    assert.match(first.tip, /雨具/);
    assert.equal(calls, 1);

    // Second call hits in-memory cache without re-fetching.
    const second = await getWeatherForecast('2026-09-02', '臺北市');
    assert.deepEqual(second, first);
    assert.equal(calls, 1);
  });

  it('returns null without caching when target date is outside the forecast window (LOG-14)', async () => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response(
        JSON.stringify({
          daily: {
            time: ['2026-09-01', '2026-09-02'],
            weather_code: [1, 2],
            temperature_2m_max: [30, 31],
            temperature_2m_min: [23, 24],
            precipitation_probability_max: [10, 20],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const outOfWindow = await getWeatherForecast('2026-10-15', '臺北市');
    assert.equal(outOfWindow, null);
    assert.equal(calls, 1);

    // Not cached under 2026-10-15: a subsequent call still hits upstream.
    const again = await getWeatherForecast('2026-10-15', '臺北市');
    assert.equal(again, null);
    assert.equal(calls, 2);
  });

  it('returns null gracefully on non-200 response or network error', async () => {
    globalThis.fetch = async () => new Response('upstream error', { status: 503 });
    assert.equal(await getWeatherForecast('2026-09-03', '臺北市'), null);

    globalThis.fetch = async () => {
      throw new Error('network down');
    };
    assert.equal(await getWeatherForecast('2026-09-04', '臺北市'), null);
  });
});
