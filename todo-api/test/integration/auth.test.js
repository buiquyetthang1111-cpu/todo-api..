'use strict';

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../../app');
const { createAuthService } = require('../../src/authService');
const { createTokenService } = require('../../src/tokens');
const { createUserStore } = require('../../src/users');
const spec = require('../../openapi.json');
const { setCookies, cookieValue } = require('../../test-support/auth');

const SECRET = 'integration-test-secret-123456';
const START = Date.parse('2026-01-01T00:00:00Z');
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

const servers = [];

/** Starts an app whose token clock the test controls. */
async function start(options = {}) {
  const clock = { t: START };
  const now = () => clock.t;
  const auth = createAuthService({
    now,
    tokens: createTokenService({ secret: SECRET, now }),
    users: createUserStore([{ username: 'alice', password: 'pw-alice' }]),
  });
  const server = createApp({ auth, rateLimits: { global: null, auth: null }, ...options }).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  servers.push(server);
  return { url: `http://127.0.0.1:${server.address().port}`, clock };
}

afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

async function send(url, method, path, { json, token, cookie, headers = {} } = {}) {
  const h = { ...headers };
  if (json !== undefined) h['content-type'] = 'application/json';
  if (token) h.authorization = `Bearer ${token}`;
  if (cookie) h.cookie = `refreshToken=${cookie}`;
  const res = await fetch(url + path, {
    method,
    headers: h,
    body: json === undefined ? undefined : JSON.stringify(json),
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, headers: res.headers, body, raw: res };
}

const ALICE = { username: 'alice', password: 'pw-alice' };

async function loginAs(url, credentials = ALICE) {
  const res = await send(url, 'POST', '/login', { json: credentials });
  assert.equal(res.status, 200);
  return { accessToken: res.body.accessToken, refreshToken: cookieValue(res.raw, 'refreshToken'), res };
}

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------

describe('POST /login', () => {
  it('returns an access token and sets the refresh token as an HTTP-only cookie', async () => {
    const { url } = await start();
    const { res, accessToken, refreshToken } = await loginAs(url);

    assert.equal(res.body.tokenType, 'Bearer');
    assert.equal(res.body.expiresIn, 900); // 15 minutes
    assert.equal(typeof accessToken, 'string');
    assert.ok(refreshToken, 'refresh cookie is set');
    assert.equal('refreshToken' in res.body, false, 'refresh token must not be in the body');

    const [cookie] = setCookies(res.raw);
    assert.match(cookie, /^refreshToken=/);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Max-Age=604800/); // 7 days
    assert.match(cookie, /Path=\//);
    assert.doesNotMatch(cookie, /Secure/, 'Secure is off outside production (plain HTTP)');
  });

  it('adds the Secure flag when secureCookies is on', async () => {
    const { url } = await start({ secureCookies: true });
    const { res } = await loginAs(url);
    assert.match(setCookies(res.raw)[0], /Secure/);
  });

  it('returns 401 for a wrong password and for an unknown user, with identical messages', async () => {
    const { url } = await start();
    const wrongPassword = await send(url, 'POST', '/login', { json: { username: 'alice', password: 'nope' } });
    const unknownUser = await send(url, 'POST', '/login', { json: { username: 'nobody', password: 'pw-alice' } });

    for (const res of [wrongPassword, unknownUser]) {
      assert.equal(res.status, 401);
      assert.equal(res.body.error, 'Unauthorized');
      assert.deepEqual(setCookies(res.raw), [], 'no cookie on a failed login');
    }
    assert.equal(wrongPassword.body.message, unknownUser.body.message);
  });

  it('returns 400 for missing or non-string fields', async () => {
    const { url } = await start();
    for (const json of [{}, { username: 'alice' }, { password: 'x' }, { username: 1, password: 2 }, { username: '', password: '' }]) {
      const res = await send(url, 'POST', '/login', { json });
      assert.equal(res.status, 400, JSON.stringify(json));
      assert.ok(res.body.details.length > 0);
    }
  });

  it('returns 400 for malformed JSON, an array body and an empty body', async () => {
    const { url } = await start();
    const bad = (body) =>
      fetch(`${url}/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    assert.equal((await bad('{ "username": ')).status, 400);
    assert.equal((await bad('[]')).status, 400);
    assert.equal((await bad(undefined)).status, 400);
  });

  it('returns 415 when the Content-Type is not JSON', async () => {
    const { url } = await start();
    const res = await fetch(`${url}/login`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'username=alice&password=pw-alice',
    });
    assert.equal(res.status, 415);
  });
});

// ---------------------------------------------------------------------------
// Protected endpoints
// ---------------------------------------------------------------------------

describe('protected endpoints', () => {
  it('allows the requests with a valid access token', async () => {
    const { url } = await start();
    const { accessToken } = await loginAs(url);

    const created = await send(url, 'POST', '/todos', { json: { title: 'secret' }, token: accessToken });
    assert.equal(created.status, 201);
    assert.equal((await send(url, 'GET', '/todos', { token: accessToken })).status, 200);
    assert.equal((await send(url, 'GET', `/todos/${created.body.id}`, { token: accessToken })).status, 200);
    assert.equal(
      (await send(url, 'PUT', `/todos/${created.body.id}`, { json: { state: 'done' }, token: accessToken })).status,
      200
    );
    assert.equal((await send(url, 'DELETE', `/todos/${created.body.id}`, { token: accessToken })).status, 204);
  });

  it('returns 401 with a WWW-Authenticate header when there is no token', async () => {
    const { url } = await start();
    const res = await send(url, 'GET', '/todos');
    assert.equal(res.status, 401);
    assert.equal(res.headers.get('www-authenticate'), 'Bearer');
    assert.equal(res.body.error, 'Unauthorized');
    assert.match(res.headers.get('content-type'), /application\/json/);
  });

  it('returns 401 for a malformed Authorization header', async () => {
    const { url } = await start();
    for (const authorization of ['', 'Bearer', 'Bearer ', 'Basic YWxpY2U6cHc=', 'abc.def.ghi', 'Bearer a b']) {
      const res = await send(url, 'GET', '/todos', { headers: { authorization } });
      assert.equal(res.status, 401, JSON.stringify(authorization));
    }
  });

  it('returns 401 for garbage, tampered and foreign tokens', async () => {
    const { url } = await start();
    const { accessToken } = await loginAs(url);
    const [h, p, s] = accessToken.split('.');
    const forgedPayload = Buffer.from(JSON.stringify({ sub: 'admin', type: 'access', exp: 9999999999 })).toString('base64url');
    const noneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const foreign = createTokenService({ secret: 'some-other-secret-value-1', now: () => START }).createAccessToken('alice');

    for (const token of ['garbage', `${h}.${forgedPayload}.${s}`, `${noneHeader}.${p}.`, foreign]) {
      const res = await send(url, 'GET', '/todos', { token });
      assert.equal(res.status, 401, token.slice(0, 20));
      assert.match(res.headers.get('www-authenticate'), /invalid_token/);
    }
  });

  it('returns 401 when a refresh token is used as an access token', async () => {
    const { url } = await start();
    const { refreshToken } = await loginAs(url);
    assert.equal((await send(url, 'GET', '/todos', { token: refreshToken })).status, 401);
  });

  it('returns 401 once the access token is older than 15 minutes', async () => {
    const { url, clock } = await start();
    const { accessToken } = await loginAs(url);

    clock.t = START + 14 * MINUTE;
    assert.equal((await send(url, 'GET', '/todos', { token: accessToken })).status, 200);

    clock.t = START + 15 * MINUTE;
    const res = await send(url, 'GET', '/todos', { token: accessToken });
    assert.equal(res.status, 401);
    assert.match(res.body.message, /expired/);
    assert.match(res.headers.get('www-authenticate'), /expired/);
  });

  it('checks the token before the method, the body or the id (401 beats 400, 404, 405, 415)', async () => {
    const { url } = await start();
    assert.equal((await send(url, 'POST', '/todos', { json: {} })).status, 401);
    assert.equal((await send(url, 'GET', '/todos/1000')).status, 401);
    assert.equal((await send(url, 'DELETE', '/todos')).status, 401);
    assert.equal((await send(url, 'PUT', '/todos/1', { json: { state: 'nope' } })).status, 401);
  });

  it('keeps the public routes open: index, docs, login, refresh and logout need no access token', async () => {
    const { url } = await start();
    const index = await send(url, 'GET', '/');
    assert.equal(index.status, 200);
    assert.equal(index.body.name, 'Todo API');
    assert.equal(index.body.documentation, '/doc');

    assert.equal((await fetch(`${url}/doc/`)).status, 200);
    assert.equal((await fetch(`${url}/doc/openapi.json`)).status, 200);
    assert.notEqual((await send(url, 'POST', '/refresh')).status, 403);
    assert.equal((await send(url, 'POST', '/logout')).status, 204);
  });

  it('unknown routes outside /todos still answer 404', async () => {
    const { url } = await start();
    assert.equal((await send(url, 'GET', '/unknown')).status, 404);
  });

  it('every operation in the OpenAPI document behaves as documented (public vs. protected)', async () => {
    const { url } = await start();
    for (const [path, item] of Object.entries(spec.paths)) {
      for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
        const operation = item[method];
        if (!operation) continue;
        const concretePath = path.replace('{id}', 'some-id');
        const res = await send(url, method.toUpperCase(), concretePath);
        const documentedPublic = Array.isArray(operation.security) && operation.security.length === 0;
        const label = `${method.toUpperCase()} ${path}`;
        if (documentedPublic) {
          // Public: never asks for a Bearer token (/refresh may still answer 401 about its cookie).
          assert.equal(res.headers.get('www-authenticate'), null, label);
        } else {
          assert.equal(res.status, 401, label);
          assert.equal(res.headers.get('www-authenticate'), 'Bearer', label);
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Refresh
// ---------------------------------------------------------------------------

describe('POST /refresh', () => {
  it('gives a new, working access token and rotates the refresh cookie', async () => {
    const { url, clock } = await start();
    const first = await loginAs(url);

    clock.t = START + 20 * MINUTE; // the first access token has expired
    assert.equal((await send(url, 'GET', '/todos', { token: first.accessToken })).status, 401);

    const res = await send(url, 'POST', '/refresh', { cookie: first.refreshToken });
    assert.equal(res.status, 200);
    assert.equal(res.body.tokenType, 'Bearer');
    assert.equal(res.body.expiresIn, 900);
    assert.notEqual(res.body.accessToken, first.accessToken);

    const newRefresh = cookieValue(res.raw, 'refreshToken');
    assert.ok(newRefresh);
    assert.notEqual(newRefresh, first.refreshToken);
    assert.match(setCookies(res.raw)[0], /HttpOnly/);

    assert.equal((await send(url, 'GET', '/todos', { token: res.body.accessToken })).status, 200);
  });

  it('can be repeated with each new cookie', async () => {
    const { url } = await start();
    let { refreshToken } = await loginAs(url);
    for (let i = 0; i < 3; i++) {
      const res = await send(url, 'POST', '/refresh', { cookie: refreshToken });
      assert.equal(res.status, 200, `refresh ${i + 1}`);
      refreshToken = cookieValue(res.raw, 'refreshToken');
    }
  });

  it('rejects an old refresh token that was already used (rotation)', async () => {
    const { url } = await start();
    const { refreshToken } = await loginAs(url);
    assert.equal((await send(url, 'POST', '/refresh', { cookie: refreshToken })).status, 200);

    const reuse = await send(url, 'POST', '/refresh', { cookie: refreshToken });
    assert.equal(reuse.status, 401);
    assert.match(reuse.body.message, /revoked or already used/);
  });

  it('returns 401 when the cookie is missing', async () => {
    const { url } = await start();
    const res = await send(url, 'POST', '/refresh');
    assert.equal(res.status, 401);
    assert.match(res.body.message, /cookie is missing/);
  });

  it('returns 401 for garbage, an access token and a token signed elsewhere, and clears the cookie', async () => {
    const { url } = await start();
    const { accessToken } = await loginAs(url);
    const foreign = createTokenService({ secret: 'some-other-secret-value-1', now: () => START }).createRefreshToken('alice').token;

    for (const cookie of ['garbage', accessToken, foreign]) {
      const res = await send(url, 'POST', '/refresh', { cookie });
      assert.equal(res.status, 401, cookie.slice(0, 15));
      assert.match(setCookies(res.raw)[0], /Max-Age=0/, 'the useless cookie is cleared');
    }
  });

  it('returns 401 after the refresh token is 7 days old', async () => {
    const { url, clock } = await start();
    const { refreshToken } = await loginAs(url);

    clock.t = START + 7 * DAY - MINUTE;
    const stillOk = await send(url, 'POST', '/refresh', { cookie: refreshToken });
    assert.equal(stillOk.status, 200);

    clock.t = START + 7 * DAY + MINUTE;
    const expired = await send(url, 'POST', '/refresh', { cookie: refreshToken });
    assert.equal(expired.status, 401);
  });

  it('a refresh token inside the Authorization header does not work (cookie only)', async () => {
    const { url } = await start();
    const { refreshToken } = await loginAs(url);
    const res = await send(url, 'POST', '/refresh', { token: refreshToken });
    assert.equal(res.status, 401);
  });
});

// ---------------------------------------------------------------------------
// Logout
// ---------------------------------------------------------------------------

describe('POST /logout', () => {
  it('invalidates the refresh token and clears the cookie', async () => {
    const { url } = await start();
    const { refreshToken } = await loginAs(url);

    const res = await send(url, 'POST', '/logout', { cookie: refreshToken });
    assert.equal(res.status, 204);
    assert.equal(res.body, null);
    const [cleared] = setCookies(res.raw);
    assert.match(cleared, /^refreshToken=;/);
    assert.match(cleared, /Max-Age=0/);
    assert.match(cleared, /HttpOnly/);

    const refresh = await send(url, 'POST', '/refresh', { cookie: refreshToken });
    assert.equal(refresh.status, 401, 'the logged-out token cannot be refreshed any more');
  });

  it('is safe to call without a cookie, with garbage and twice', async () => {
    const { url } = await start();
    const { refreshToken } = await loginAs(url);
    assert.equal((await send(url, 'POST', '/logout')).status, 204);
    assert.equal((await send(url, 'POST', '/logout', { cookie: 'garbage' })).status, 204);
    assert.equal((await send(url, 'POST', '/logout', { cookie: refreshToken })).status, 204);
    assert.equal((await send(url, 'POST', '/logout', { cookie: refreshToken })).status, 204);
  });

  it('only ends that session: another login of the same user keeps working', async () => {
    const { url } = await start();
    const a = await loginAs(url);
    const b = await loginAs(url);
    await send(url, 'POST', '/logout', { cookie: a.refreshToken });
    assert.equal((await send(url, 'POST', '/refresh', { cookie: a.refreshToken })).status, 401);
    assert.equal((await send(url, 'POST', '/refresh', { cookie: b.refreshToken })).status, 200);
  });

  it('the complete flow: login, use, expire, refresh, use, logout, refresh fails', async () => {
    const { url, clock } = await start();
    const { accessToken, refreshToken } = await loginAs(url);
    assert.equal((await send(url, 'GET', '/todos', { token: accessToken })).status, 200);

    clock.t = START + 16 * MINUTE;
    assert.equal((await send(url, 'GET', '/todos', { token: accessToken })).status, 401);

    const refreshed = await send(url, 'POST', '/refresh', { cookie: refreshToken });
    assert.equal(refreshed.status, 200);
    assert.equal((await send(url, 'GET', '/todos', { token: refreshed.body.accessToken })).status, 200);

    const newCookie = cookieValue(refreshed.raw, 'refreshToken');
    assert.equal((await send(url, 'POST', '/logout', { cookie: newCookie })).status, 204);
    assert.equal((await send(url, 'POST', '/refresh', { cookie: newCookie })).status, 401);
  });
});

// ---------------------------------------------------------------------------
// Rate limiting
// ---------------------------------------------------------------------------

describe('rate limiting', () => {
  it('returns 429 with Retry-After once the auth limit is used up', async () => {
    const { url } = await start({ rateLimits: { global: null, auth: { windowMs: 60000, max: 3 } } });
    const wrong = { username: 'alice', password: 'wrong' };

    for (let i = 0; i < 3; i++) {
      assert.equal((await send(url, 'POST', '/login', { json: wrong })).status, 401, `attempt ${i + 1}`);
    }
    const blocked = await send(url, 'POST', '/login', { json: ALICE }); // even the right password is blocked now
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.error, 'Too Many Requests');
    assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
    assert.equal(blocked.headers.get('ratelimit-remaining'), '0');
    assert.match(blocked.headers.get('content-type'), /application\/json/);
  });

  it('applies the auth limit to /refresh too, shared with /login', async () => {
    const { url } = await start({ rateLimits: { global: null, auth: { windowMs: 60000, max: 2 } } });
    await send(url, 'POST', '/login', { json: ALICE });
    await send(url, 'POST', '/refresh');
    assert.equal((await send(url, 'POST', '/refresh')).status, 429);
  });

  it('does not count the todo endpoints against the auth limit', async () => {
    const { url } = await start({ rateLimits: { global: null, auth: { windowMs: 60000, max: 2 } } });
    const { accessToken } = await loginAs(url);
    for (let i = 0; i < 10; i++) {
      assert.equal((await send(url, 'GET', '/todos', { token: accessToken })).status, 200);
    }
  });

  it('returns 429 once the global limit is used up, on any route', async () => {
    const { url } = await start({ rateLimits: { global: { windowMs: 60000, max: 5 }, auth: null } });
    for (let i = 0; i < 5; i++) assert.equal((await send(url, 'GET', '/')).status, 200, `request ${i + 1}`);

    for (const [method, path] of [['GET', '/'], ['GET', '/todos'], ['GET', '/unknown'], ['POST', '/login']]) {
      const res = await send(url, method, path);
      assert.equal(res.status, 429, `${method} ${path}`);
      assert.ok(res.headers.get('retry-after'));
    }
  });

  it('adds RateLimit-* headers to normal responses', async () => {
    const { url } = await start({ rateLimits: { global: { windowMs: 60000, max: 10 }, auth: null } });
    const res = await send(url, 'GET', '/');
    assert.equal(res.headers.get('ratelimit-limit'), '10');
    assert.equal(res.headers.get('ratelimit-remaining'), '9');
    assert.ok(res.headers.get('ratelimit-reset'));
  });

  it('has sensible defaults (100/min overall, 10/min for login) and can be disabled', async () => {
    const { DEFAULT_RATE_LIMITS } = require('../../app');
    assert.deepEqual(DEFAULT_RATE_LIMITS.global, { windowMs: 60000, max: 100 });
    assert.deepEqual(DEFAULT_RATE_LIMITS.auth, { windowMs: 60000, max: 10 });

    const { url } = await start(); // both limiters disabled by the helper
    for (let i = 0; i < 30; i++) assert.equal((await send(url, 'POST', '/login', { json: ALICE })).status, 200);
  });
});
