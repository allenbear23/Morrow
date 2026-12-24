// Entry point of the test site: the real app plus a sign-in page for fixed test accounts.
//
// Production deploys worker/src/index.ts, which never imports this file, so no setting
// can turn test sign-in on there. The guards below cover a misconfigured test site.

import { Hono } from 'hono';
import { getUser, claimAdminUser, upsertLineGroupMember } from './db/repositories.ts';
import { readEnvString, type WorkerEnv } from './env.ts';
import { createApp } from './index.ts';
import {
  buildAdminCookieHeader,
  createRateLimiter,
  createSession,
  isCrossSiteCookieMutation,
  securityHeadersMiddleware,
  timingSafeEqualStrings,
  type AppEnv,
} from './security.ts';

const TEST_LOGIN_PATH = '/test-login';
const MIN_KEY_LENGTH = 24;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

interface TestAccount {
  readonly id: string;
  readonly userId: string;
  readonly displayName: string;
  readonly label: string;
  readonly seatNumber: number | null;
  readonly isAdmin: boolean;
}

// All-zero LINE ids: valid in shape, never issued to a real person.
const testUserId = (n: number) => `U${String(n).padStart(32, '0')}`;

const TEST_ACCOUNTS: readonly TestAccount[] = [
  {
    id: 'student',
    userId: testUserId(1),
    displayName: '測試同學甲',
    label: '同學（已綁 10 號）',
    seatNumber: 10,
    isAdmin: false,
  },
  {
    id: 'new-student',
    userId: testUserId(2),
    displayName: '測試同學乙',
    label: '同學（還沒綁座號）',
    seatNumber: null,
    isAdmin: false,
  },
  {
    id: 'admin',
    userId: testUserId(3),
    displayName: '測試管理員',
    label: '管理員',
    seatNumber: null,
    isAdmin: true,
  },
];

type Access = 'open' | 'key' | 'closed';

/** Local runs need no key; a deployed test site needs one; anything else has no test sign-in. */
function testLoginAccess(env: WorkerEnv, requestUrl: string): Access {
  const environment = readEnvString(env, 'ENVIRONMENT');
  if (environment === 'local') {
    return LOCAL_HOSTS.has(new URL(requestUrl).hostname) ? 'open' : 'closed';
  }
  if (environment === 'test') {
    const ready =
      readEnvString(env, 'TEST_LOGIN_KEY').length >= MIN_KEY_LENGTH &&
      readEnvString(env, 'SESSION_SECRET') !== '';
    return ready ? 'key' : 'closed';
  }
  return 'closed';
}

/** True when the database holds members of any group but the test one, i.e. a real class. */
async function hasRealClassData(env: WorkerEnv, testGroupId: string): Promise<boolean> {
  const row = await env.DB.prepare(
    'SELECT 1 AS found FROM line_group_members WHERE group_id <> ? LIMIT 1'
  )
    .bind(testGroupId)
    .first<{ found: number }>();
  return row !== null;
}

const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'";

function renderPage(needsKey: boolean, error = ''): string {
  const keyField = needsKey
    ? '<label>測試站密碼<input name="key" type="password" required autocomplete="current-password"></label>'
    : '';
  const buttons = TEST_ACCOUNTS.map(
    (a) => `<button name="account" value="${a.id}">${a.displayName}<small>${a.label}</small></button>`
  ).join('');
  return `<!doctype html>
<html lang="zh-Hant-TW">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>測試登入</title>
<style>
:root{color-scheme:light dark}
body{font:1rem/1.6 system-ui,sans-serif;max-width:24rem;margin:12vh auto;padding:0 1.25rem}
form,label{display:grid;gap:.75rem}
button,input{font:inherit;padding:.85rem 1rem;border-radius:.75rem;border:1px solid GrayText}
button{text-align:left;cursor:pointer}
small{display:block;opacity:.7}
[role=alert]{color:light-dark(#b00020,#ff8a80)}
</style>
<h1>測試登入</h1>
<p>這裡是測試站，資料和正式班級分開。</p>
${error ? `<p role="alert">${error}</p>` : ''}
<form method="post" action="${TEST_LOGIN_PATH}">${keyField}${buttons}</form>
</html>`;
}

export function createTestSite(): Hono<AppEnv> {
  const site = new Hono<AppEnv>();

  site.use(TEST_LOGIN_PATH, securityHeadersMiddleware);
  site.use(TEST_LOGIN_PATH, async (c, next) => {
    if (testLoginAccess(c.env, c.req.url) === 'closed') return c.text('Not found', 404);
    await next();
    c.header('Cache-Control', 'no-store');
    c.header('Content-Security-Policy', PAGE_CSP);
  });

  site.get(TEST_LOGIN_PATH, (c) =>
    c.html(renderPage(testLoginAccess(c.env, c.req.url) === 'key'))
  );

  const limiter = createRateLimiter({
    windowMs: 15 * 60_000,
    maxRequests: 30,
    message: '登入嘗試次數過多，請 15 分鐘後再試',
  });

  site.post(TEST_LOGIN_PATH, limiter, async (c) => {
    if (isCrossSiteCookieMutation(c)) return c.text('Forbidden', 403);

    const needsKey = testLoginAccess(c.env, c.req.url) === 'key';
    const form = await c.req.formData().catch(() => null);
    const key = form?.get('key');
    if (
      needsKey &&
      !timingSafeEqualStrings(
        typeof key === 'string' ? key : '',
        readEnvString(c.env, 'TEST_LOGIN_KEY')
      )
    ) {
      return c.html(renderPage(needsKey, '密碼不對。'), 401);
    }

    const account = TEST_ACCOUNTS.find((a) => a.id === form?.get('account'));
    if (!account) return c.html(renderPage(needsKey, '請選一個測試帳號。'), 400);

    const groupId = readEnvString(c.env, 'LINE_GROUP_ID');
    if (!groupId.startsWith('TEST_')) {
      return c.html(renderPage(needsKey, '測試站的 LINE_GROUP_ID 必須以 TEST_ 開頭。'), 409);
    }
    if (await hasRealClassData(c.env, groupId)) {
      return c.html(renderPage(needsKey, '這個資料庫裡有真的班級資料，不能用測試帳號。'), 409);
    }

    await upsertLineGroupMember(c.env, groupId, account.userId, {
      displayName: account.displayName,
    });
    const existing = await getUser(c.env, account.userId);
    const session = await createSession(c.env, {
      userId: account.userId,
      displayName: account.displayName,
      seatNumber: existing ? existing.seatNumber : account.seatNumber,
      isAdmin: account.isAdmin,
    });
    if (account.isAdmin) await claimAdminUser(c.env, account.userId);

    c.header('Set-Cookie', buildAdminCookieHeader(session.token, session.expiresAt));
    // Drops what the previous account left in the browser, including its signed-out marker.
    c.header('Clear-Site-Data', '"storage"');
    // The one-time intro would otherwise replay after every account switch.
    return c.redirect('/?intro=0', 303);
  });

  site.route('/', createApp());
  return site;
}

// No scheduled handler: the test site never pushes to LINE or wakes the secondary bot.
export default { fetch: createTestSite().fetch };
