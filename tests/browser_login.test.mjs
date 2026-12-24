import { after, afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// The web bundler finds './api' without its ending; Node needs it spelled out.
const hooks = registerHooks({
  resolve: (name, context, next) => next(/^\.\/\w+$/.test(name) ? `${name}.ts` : name, context),
});
after(() => hooks.deregister());

const SITE = 'https://morrow.test/';
const USER = { userId: 'U1', displayName: '測試同學', isAdmin: false, seatNumber: 7 };
const SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) Version/18.7 Mobile/15E148 Safari/604.1';
const names = ['window', 'document', 'navigator', 'localStorage', 'sessionStorage', 'fetch'];
const original = Object.fromEntries(names.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)]));
const set = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

function storage() {
  const map = new Map();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

const saying = (words) => (error) => error.message.includes(words);

let load = 0;
/** Opens one page: `inits` says how each liff.init goes, `signedIn` what LINE answers afterwards. */
async function openPage({ inits = ['ok'], signedIn = false, ua = SAFARI, reply = { success: true, user: USER } } = {}) {
  const seen = { logins: [], inits: 0, posts: 0 };
  const liff = {
    init: async () => {
      const step = inits[Math.min(seen.inits++, inits.length - 1)];
      if (step !== 'ok') throw new Error(step);
    },
    isLoggedIn: () => signedIn,
    isInClient: () => /Line\//.test(ua),
    login: (o) => seen.logins.push(o.redirectUri),
    getIDToken: () => 'id',
    getAccessToken: () => 'access',
  };
  const location = { href: SITE, origin: SITE.slice(0, -1), pathname: '/', search: '' };
  const page = { location, dispatchEvent: () => true, addEventListener() {} };
  set('window', page);
  const tags = [];
  set('document', {
    querySelector: () => tags[0] ?? null,
    createElement: () => ({ remove: () => tags.pop() }),
    head: {
      appendChild: (tag) => {
        tags.push(tag);
        setTimeout(() => {
          page.liff = liff;
          tag.onload();
        });
      },
    },
  });
  set('navigator', { userAgent: ua, onLine: true });
  set('fetch', async (url, init) => {
    if (String(url).includes('public-config')) return Response.json({ success: true, data: { liffId: 'L1' } });
    seen.posts += init?.method === 'POST' ? 1 : 0;
    return Response.json(reply, { status: reply.success ? 200 : 403 });
  });
  const auth = await import(`../web/src/lib/auth.ts?page=${load++}`);
  return { auth, seen, location };
}

describe('Signing in from a browser outside LINE', () => {
  beforeEach(() => {
    set('localStorage', storage());
    set('sessionStorage', storage());
  });
  afterEach(() => {
    for (const n of names) {
      if (original[n]) Object.defineProperty(globalThis, n, original[n]);
      else delete globalThis[n];
    }
  });

  it('signs in when LINE sends the person back', async () => {
    const start = await openPage();
    await start.auth.startLogin();
    assert.deepEqual(start.seen.logins, [SITE]);

    const back = await openPage({ signedIn: true });
    assert.equal((await back.auth.finishBrowserLogin(false)).user.userId, 'U1');
    assert.equal(back.seen.posts, 1);
  });

  it('tries LINE again after a failed return, and never opens the LINE app instead', async () => {
    const { auth, seen, location } = await openPage({ inits: ['invalid authorization code', 'ok'] });
    await assert.rejects(auth.finishBrowserLogin(false));
    await auth.startLogin();
    assert.deepEqual(seen.logins, [SITE]);
    assert.equal(location.href, SITE);
  });

  it('says so when LINE cannot be reached, and stays on the page', async () => {
    const { auth, seen, location } = await openPage({ inits: ['timeout'] });
    await assert.rejects(auth.startLogin(), saying('連不上 LINE'));
    assert.deepEqual(seen.logins, []);
    assert.equal(location.href, SITE);
  });

  it('tells another browser, a cancelled sign-in and a failed one apart', async () => {
    const other = await openPage();
    await assert.rejects(other.auth.finishBrowserLogin(false), saying('換了一個瀏覽器'));

    await (await openPage()).auth.startLogin();
    await assert.rejects((await openPage()).auth.finishBrowserLogin(false), saying('沒有登入成功'));

    await assert.rejects((await openPage()).auth.finishBrowserLogin(true), saying('取消'));
  });

  it('keeps the reason the server gives', async () => {
    const { auth } = await openPage({ signedIn: true, reply: { success: false, error: '僅限班級成員', code: 'X' } });
    await assert.rejects(auth.finishBrowserLogin(false), saying('僅限班級成員'));
  });

  it('still opens the LINE address inside LINE', async () => {
    const { auth, seen, location } = await openPage({ ua: `${SAFARI} Line/26.20.0` });
    await auth.startLogin();
    assert.equal(location.href, 'https://liff.line.me/L1');
    assert.deepEqual(seen.logins, []);
  });
});
