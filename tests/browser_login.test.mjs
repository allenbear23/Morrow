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
const LINE_APP = `${SAFARI} Line/26.20.0`;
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
const STARTED = 'morrow_login_started';
const TICK_MS = 50;

/** Tracks timers set while `fn` runs, so a test watching a LIFF timeout does not wait for it. */
async function withTrackedTimers(fn) {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const ids = new Set();
  globalThis.setTimeout = (callback, ms, ...args) => {
    const id = realSetTimeout(() => {
      ids.delete(id);
      callback(...args);
    }, ms);
    ids.add(id);
    return id;
  };
  try {
    return await fn();
  } finally {
    globalThis.setTimeout = realSetTimeout;
    for (const id of ids) realClearTimeout(id);
  }
}

let load = 0;
/**
 * Opens one page: `inits` says how each liff.init goes, `signedIn` what LINE answers afterwards,
 * `search` is the page URL's query, `offline` makes the session POST fail like a lost network.
 */
async function openPage({
  inits = ['ok'],
  signedIn = false,
  ua = SAFARI,
  reply = { success: true, user: USER },
  status,
  search = '',
  offline = false,
  loginThrows = false,
  configFails = 0,
} = {}) {
  const seen = { logins: [], inits: 0, posts: 0, configs: 0 };
  const liff = {
    init: () => {
      const step = inits[Math.min(seen.inits++, inits.length - 1)];
      // A page that LINE redirects away from never finishes init, like the callback page once LINE sends the browser back.
      if (step === 'redirect') return new Promise(() => {});
      if (step !== 'ok') return Promise.reject(new Error(step));
      return Promise.resolve();
    },
    isLoggedIn: () => signedIn,
    isInClient: () => /Line\//.test(ua),
    login: (o) => {
      if (loginThrows) throw new Error('login blocked');
      seen.logins.push(o.redirectUri);
    },
    getIDToken: () => 'id',
    getAccessToken: () => 'access',
  };
  const location = { href: SITE, origin: SITE.slice(0, -1), pathname: '/', search };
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
    if (String(url).includes('public-config')) {
      seen.configs += 1;
      if (seen.configs <= configFails) return Response.json({ success: false, error: 'down' }, { status: 500 });
      return Response.json({ success: true, data: { liffId: 'L1' } });
    }
    if (init?.method === 'POST') {
      if (offline) throw new TypeError('Failed to fetch');
      seen.posts += 1;
    }
    return Response.json(reply, { status: status ?? (reply.success ? 200 : 403) });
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
    assert.ok(Number(globalThis.localStorage.getItem(STARTED)) > 0, 'startLogin records when it began');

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
    assert.equal(globalThis.localStorage.getItem(STARTED), null);
    assert.equal(location.href, SITE);
  });

  it('tells another browser, a cancelled sign-in and a failed one apart', async () => {
    const other = await openPage();
    await assert.rejects(other.auth.finishBrowserLogin(false), saying('換了一個瀏覽器'));

    await (await openPage()).auth.startLogin();
    const failed = await openPage({ search: '?code=abc&state=xyz' });
    await assert.rejects(failed.auth.finishBrowserLogin(false), saying('沒有登入成功'));
    assert.equal(globalThis.localStorage.getItem(STARTED), null);

    await (await openPage()).auth.startLogin();
    const cancelled = await openPage({ search: '?error=access_denied' });
    await assert.rejects(cancelled.auth.finishBrowserLogin(true), saying('取消'));
    assert.equal(globalThis.localStorage.getItem(STARTED), null);
  });

  it('keeps the reason the server gives and stops retrying a refused sign-in', async () => {
    await (await openPage()).auth.startLogin();
    const { auth } = await openPage({
      search: '?code=abc',
      signedIn: true,
      reply: { success: false, error: '僅限班級成員', code: 'X' },
    });
    await assert.rejects(auth.finishBrowserLogin(false), saying('僅限班級成員'));
    assert.equal(globalThis.localStorage.getItem(STARTED), null);
  });

  it('still opens the LINE address inside LINE', async () => {
    const { auth, seen, location } = await openPage({ ua: LINE_APP });
    await auth.startLogin();
    assert.equal(location.href, 'https://liff.line.me/L1');
    assert.deepEqual(seen.logins, []);
  });

  it('still opens the LIFF address inside LINE when the first config lookup fails', async () => {
    const { auth, seen, location } = await openPage({ ua: LINE_APP, configFails: 1 });
    await auth.startLogin();
    assert.equal(location.href, 'https://liff.line.me/L1');
    assert.equal(seen.configs, 2);
    assert.deepEqual(seen.logins, []);
    assert.equal(globalThis.localStorage.getItem(STARTED), null);
  });

  it('opens LINE at once inside LINE even when LINE cannot start', async () => {
    for (const step of ['timeout', 'redirect']) {
      const { outcome, seen, location, marker } = await withTrackedTimers(async () => {
        const page = await openPage({ ua: LINE_APP, inits: [step] });
        const outcome = await Promise.race([
          page.auth.startLogin().then(
            () => 'done',
            (error) => `failed: ${error.message}`
          ),
          new Promise((resolve) => setTimeout(() => resolve('waiting'), TICK_MS)),
        ]);
        return { outcome, seen: page.seen, location: page.location, marker: globalThis.localStorage.getItem(STARTED) };
      });
      assert.equal(outcome, 'done', `liff.init ${step}`);
      assert.equal(location.href, 'https://liff.line.me/L1');
      assert.deepEqual(seen.logins, []);
      assert.equal(marker, null);
    }
  });

  it('knows a sign-in is pending only while its marker is fresh', async () => {
    const { auth } = await openPage();
    assert.equal(auth.pendingBrowserLogin(), false);

    globalThis.localStorage.setItem(STARTED, '');
    assert.equal(auth.pendingBrowserLogin(), false);

    // The old release's flag has no age, so it cannot be trusted to still be on its way.
    globalThis.localStorage.setItem(STARTED, '1');
    assert.equal(auth.pendingBrowserLogin(), false);

    globalThis.localStorage.setItem(STARTED, String(Date.now()));
    assert.equal(auth.pendingBrowserLogin(), true);

    globalThis.localStorage.setItem(STARTED, String(Date.now() - 11 * 60_000));
    assert.equal(auth.pendingBrowserLogin(), false);

    // Just past the ten-minute window, and a clock that ran ahead by more than a minute, are not trusted.
    globalThis.localStorage.setItem(STARTED, String(Date.now() - 10 * 60_000 - 1_000));
    assert.equal(auth.pendingBrowserLogin(), false);
    globalThis.localStorage.setItem(STARTED, String(Date.now() + 30_000));
    assert.equal(auth.pendingBrowserLogin(), true);
    globalThis.localStorage.setItem(STARTED, String(Date.now() + 61_000));
    assert.equal(auth.pendingBrowserLogin(), false);

    globalThis.sessionStorage.setItem(STARTED, String(Date.now()));
    globalThis.localStorage.removeItem(STARTED);
    assert.equal(auth.pendingBrowserLogin(), true);

    globalThis.sessionStorage.removeItem(STARTED);
    assert.equal(auth.pendingBrowserLogin(), false);
  });

  it('treats a fresh marker as a LINE return on any page, but not inside LINE', async () => {
    const { auth } = await openPage();
    assert.deepEqual(auth.loginReturnKind('', false), { returningFromLine: false, backInBrowser: false });
    assert.deepEqual(auth.loginReturnKind('?code=abc&state=xyz', false), {
      returningFromLine: true,
      backInBrowser: true,
    });
    assert.deepEqual(auth.loginReturnKind('?error=access_denied', false), {
      returningFromLine: false,
      backInBrowser: true,
    });
    assert.deepEqual(auth.loginReturnKind('?code=abc&state=xyz', true), {
      returningFromLine: true,
      backInBrowser: false,
    });

    globalThis.localStorage.setItem(STARTED, String(Date.now()));
    assert.deepEqual(auth.loginReturnKind('', false), { returningFromLine: true, backInBrowser: true });
    assert.deepEqual(auth.loginReturnKind('', true), { returningFromLine: true, backInBrowser: false });

    globalThis.localStorage.setItem(STARTED, String(Date.now() - 11 * 60_000));
    assert.deepEqual(auth.loginReturnKind('', false), { returningFromLine: false, backInBrowser: false });
  });

  it('finishes the sign-in on the landing page after the callback page redirects to it', async () => {
    const start = await openPage();
    await start.auth.startLogin();
    const marker = globalThis.localStorage.getItem(STARTED);
    assert.ok(Number(marker) > Date.now() - 60_000, 'startLogin records when it began');
    assert.ok(Number(marker) <= Date.now(), 'the marker is a timestamp, not the legacy flag');
    assert.equal(start.auth.pendingBrowserLogin(), true);
    assert.deepEqual(start.seen.logins, [SITE]);

    // The page LINE returns to: LIFF trades the code for tokens and replaces the location with /me/.
    // Its init never settles, so finishBrowserLogin must keep waiting and leave the marker alone.
    await withTrackedTimers(async () => {
      const callback = await openPage({ search: '?liff.state=%2Fme%2F&code=fakecode&state=xyz', inits: ['redirect'] });
      const attempt = callback.auth.finishBrowserLogin(false);
      attempt.catch(() => {});
      const outcome = await Promise.race([
        attempt.then(() => 'settled', () => 'settled'),
        new Promise((resolve) => setTimeout(() => resolve('pending'), TICK_MS)),
      ]);
      assert.equal(outcome, 'pending');
      assert.ok(Number(globalThis.localStorage.getItem(STARTED)) >= Number(marker));
      assert.equal(callback.auth.pendingBrowserLogin(), true);
    });

    // /me/ has no query parameters left, but the marker still says a sign-in is on its way.
    const landing = await openPage({ search: '' });
    assert.equal(landing.auth.pendingBrowserLogin(), true);
    const session = await landing.auth.finishBrowserLogin(false);
    assert.equal(session, null, 'LINE has no tokens yet until the callback exchanges them');
    assert.equal(globalThis.localStorage.getItem(STARTED) !== null, true, 'a fresh marker is kept for the finishing tab');

    const signedIn = await openPage({ signedIn: true });
    const done = await signedIn.auth.finishBrowserLogin(false);
    assert.equal(done.user.userId, 'U1');
    assert.equal(signedIn.seen.posts, 1);
    assert.equal(signedIn.auth.pendingBrowserLogin(), false);
    assert.equal(globalThis.localStorage.getItem(STARTED), null);
  });

  it('marks a callback return that opened without a marker, so its landing page can still finish', async () => {
    await withTrackedTimers(async () => {
      const callback = await openPage({ search: '?liff.state=%2Fme%2F&code=fakecode&state=xyz', inits: ['redirect'] });
      const attempt = callback.auth.finishBrowserLogin(false);
      attempt.catch(() => {});
      const outcome = await Promise.race([
        attempt.then(() => 'settled', () => 'settled'),
        new Promise((resolve) => setTimeout(() => resolve('pending'), TICK_MS)),
      ]);
      assert.equal(outcome, 'pending');
    });
    const landing = await openPage({ signedIn: true });
    assert.equal(landing.auth.pendingBrowserLogin(), true);
    const session = await landing.auth.finishBrowserLogin(false);
    assert.equal(session.user.userId, 'U1');
    assert.equal(landing.seen.posts, 1);
    assert.equal(globalThis.localStorage.getItem(STARTED), null);
  });

  it('restarts the clock on the callback page so a slow sign-in still lands', async () => {
    const stale = String(Date.now() - 20 * 60_000);
    globalThis.localStorage.setItem(STARTED, stale);
    await withTrackedTimers(async () => {
      const callback = await openPage({ search: '?liff.state=%2Fme%2F&code=fakecode&state=xyz', inits: ['redirect'] });
      const attempt = callback.auth.finishBrowserLogin(false);
      attempt.catch(() => {});
      const outcome = await Promise.race([
        attempt.then(() => 'settled', () => 'settled'),
        new Promise((resolve) => setTimeout(() => resolve('pending'), TICK_MS)),
      ]);
      assert.equal(outcome, 'pending');
    });
    const refreshed = globalThis.localStorage.getItem(STARTED);
    assert.ok(Number(refreshed) > Number(stale), 'the callback page refreshes the marker');
    assert.equal((await openPage()).auth.pendingBrowserLogin(), true);

    const landing = await openPage({ signedIn: true });
    const session = await landing.auth.finishBrowserLogin(false);
    assert.equal(session.user.userId, 'U1');
    assert.equal(landing.seen.posts, 1);
    assert.equal(globalThis.localStorage.getItem(STARTED), null);
  });

  it('leaves the marker for the finishing tab when another tab loads mid sign-in', async () => {
    await (await openPage()).auth.startLogin();
    const marker = globalThis.localStorage.getItem(STARTED);

    // Another tab has no LINE tokens yet: it must not claim failure or clear the marker.
    const otherTab = await openPage();
    assert.equal(await otherTab.auth.finishBrowserLogin(false), null);
    assert.ok(Number(globalThis.localStorage.getItem(STARTED)) >= Number(marker));
    assert.equal(otherTab.auth.pendingBrowserLogin(), true);

    // The tab that went to LINE comes back with tokens and signs in.
    const finishingTab = await openPage({ signedIn: true });
    const session = await finishingTab.auth.finishBrowserLogin(false);
    assert.equal(session.user.userId, 'U1');
    assert.equal(finishingTab.seen.posts, 1);
    assert.equal(globalThis.localStorage.getItem(STARTED), null);
  });

  it('clears the sign-in marker after a failed, unreachable, cancelled or stale return', async () => {
    await (await openPage()).auth.startLogin();
    assert.ok(globalThis.localStorage.getItem(STARTED));

    const signedOut = await openPage({ search: '?code=abc' });
    await assert.rejects(signedOut.auth.finishBrowserLogin(false), saying('沒有登入成功'));
    assert.equal(globalThis.localStorage.getItem(STARTED), null);
    assert.equal(signedOut.auth.pendingBrowserLogin(), false);

    await (await openPage()).auth.startLogin();
    // On a LINE return the SDK may still be exchanging the code, so the marker survives; an ordinary page clears it.
    const unreachable = await openPage({ search: '?code=abc', inits: ['timeout'] });
    await assert.rejects(unreachable.auth.finishBrowserLogin(false), saying('沒有登入成功'));
    assert.equal(unreachable.auth.pendingBrowserLogin(), true);
    const stillUnreachable = await openPage({ inits: ['timeout'] });
    await assert.rejects(stillUnreachable.auth.finishBrowserLogin(false), saying('沒有登入成功'));
    assert.equal(globalThis.localStorage.getItem(STARTED), null);
    assert.equal(stillUnreachable.auth.pendingBrowserLogin(), false);

    await (await openPage()).auth.startLogin();
    const cancelled = await openPage({ search: '?error=access_denied' });
    await assert.rejects(cancelled.auth.finishBrowserLogin(true), saying('取消'));
    assert.equal(globalThis.localStorage.getItem(STARTED), null);
    assert.equal(cancelled.auth.pendingBrowserLogin(), false);

    // Even a stale marker means the sign-in began here, and its failure clears it too.
    globalThis.localStorage.setItem(STARTED, String(Date.now() - 11 * 60_000));
    assert.equal(cancelled.auth.pendingBrowserLogin(), false);
    const stale = await openPage();
    await assert.rejects(stale.auth.finishBrowserLogin(false), saying('沒有登入成功'));
    assert.equal(globalThis.localStorage.getItem(STARTED), null);
  });

  it('keeps the marker across a lost connection or server error so the next load can finish', async () => {
    await (await openPage()).auth.startLogin();
    const offline = await openPage({ signedIn: true, offline: true });
    await assert.rejects(offline.auth.finishBrowserLogin(false), saying('連不上伺服器'));
    assert.equal(offline.auth.pendingBrowserLogin(), true);

    const serverError = await openPage({
      signedIn: true,
      status: 503,
      reply: { success: false, error: '伺服器出了問題，請再試一次。' },
    });
    await assert.rejects(serverError.auth.finishBrowserLogin(false), saying('伺服器出了問題'));
    assert.equal(serverError.auth.pendingBrowserLogin(), true);

    const online = await openPage({ signedIn: true });
    const session = await online.auth.finishBrowserLogin(false);
    assert.equal(session.user.userId, 'U1');
    assert.equal(globalThis.localStorage.getItem(STARTED), null);
  });

  it('drops a leftover marker in a browser that is signed out, without calling LINE', async () => {
    globalThis.localStorage.setItem(STARTED, String(Date.now()));
    globalThis.localStorage.setItem('ckhs_logged_out', '1');
    const { auth, seen } = await openPage({ signedIn: true });
    assert.equal(await auth.finishBrowserLogin(false), null);
    assert.equal(globalThis.localStorage.getItem(STARTED), null);
    assert.equal(seen.inits, 0);
    assert.equal(seen.posts, 0);
  });

  it('gives up on a stuck LINE start after the timeout, and tries again next time', async () => {
    const page = await openPage({ inits: ['redirect', 'ok'] });
    assert.equal(await page.auth.loadLiff(20), null);
    assert.ok(await page.auth.loadLiff(20));
    assert.equal(page.seen.inits, 2);
  });

  it('keeps an abandoned sign-in from living forever, and survives a slow callback', async () => {
    // An abandoned sign-in (no OAuth return params) is not refreshed by ordinary page loads.
    await (await openPage()).auth.startLogin();
    const before = Number(globalThis.localStorage.getItem(STARTED));
    await new Promise((resolve) => setTimeout(resolve, 5));
    const landing = await openPage();
    assert.equal(await landing.auth.finishBrowserLogin(false), null);
    assert.equal(Number(globalThis.localStorage.getItem(STARTED)), before);

    // A callback whose LINE exchange is still running when the timeout fires keeps the marker.
    await withTrackedTimers(async () => {
      const callback = await openPage({ search: '?code=abc&state=xyz', inits: ['timeout'] });
      await assert.rejects(callback.auth.finishBrowserLogin(false), saying('沒有登入成功'));
    });
    assert.equal((await openPage()).auth.pendingBrowserLogin(), true, 'callback return keeps the marker');

    // ...whereas an ordinary page that cannot reach LINE clears it.
    const offlinePage = await openPage({ inits: ['timeout'] });
    await assert.rejects(offlinePage.auth.finishBrowserLogin(false), saying('沒有登入成功'));
    assert.equal(globalThis.localStorage.getItem(STARTED), null);
  });

  it('does not leave a marker behind when LINE will not open', async () => {
    const { auth } = await openPage({ loginThrows: true });
    await assert.rejects(auth.startLogin(), saying('login blocked'));
    assert.equal(globalThis.localStorage.getItem(STARTED), null);
  });
});
