import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const storage = () => {
  const kept = new Map();
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => kept.set(key, String(value)),
    removeItem: (key) => kept.delete(key),
  };
};

describe('Asking early, while the sign-in is being checked', () => {
  const realFetch = globalThis.fetch;
  let asked;
  let answer;
  let lib;

  beforeEach(async () => {
    globalThis.localStorage = storage();
    globalThis.sessionStorage = storage();
    asked = [];
    answer = () => Response.json({ success: true, data: asked.length });
    globalThis.fetch = async (url, init) => {
      asked.push(`${init?.method ?? 'GET'} ${url}`);
      return answer();
    };
    lib = await import('../web/src/lib/api.ts');
    lib.writeLocal(lib.KEYS.user, '{}');
  });
  afterEach(async () => {
    await lib.api('/api/end', { method: 'POST' }).catch(() => null);
    globalThis.fetch = realFetch;
    delete globalThis.localStorage;
    delete globalThis.sessionStorage;
  });

  it('uses an early reply once instead of asking twice', async () => {
    lib.preload('/api/todos');
    assert.equal((await lib.api('/api/todos')).data, 1);
    assert.equal(asked.length, 1);
    await lib.api('/api/todos');
    assert.equal(asked.length, 2);
  });

  it('asks again when the early request was refused', async () => {
    answer = () => new Response('{}', { status: asked.length === 1 ? 401 : 200 });
    lib.preload('/api/todos');
    await lib.api('/api/todos');
    assert.equal(asked.length, 2);
  });

  it('drops early replies when someone signs in, signs out or saves', async () => {
    lib.preload('/api/todos');
    await lib.api('/api/auth/logout', { method: 'POST' });
    await lib.api('/api/todos');
    assert.deepEqual(asked, ['GET /api/todos', 'POST /api/auth/logout', 'GET /api/todos']);
  });

  it('asks for nothing early when no one is signed in', () => {
    lib.writeLocal(lib.KEYS.user, null);
    lib.preload('/api/todos');
    assert.equal(asked.length, 0);
  });
});
