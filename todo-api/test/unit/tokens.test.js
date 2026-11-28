'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { createTokenService, TokenError } = require('../../src/tokens');

const SECRET = 'unit-test-secret-1234567890';
const START = Date.parse('2026-01-01T00:00:00Z');

function makeService(overrides = {}) {
  const clock = { t: START };
  const service = createTokenService({ secret: SECRET, now: () => clock.t, ...overrides });
  return { service, clock };
}

const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const sign = (data, secret = SECRET) => createHmac('sha256', secret).update(data).digest('base64url');

function assertTokenError(fn, code) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof TokenError);
    assert.equal(err.code, code);
    return true;
  });
}

describe('createTokenService', () => {
  it('requires a secret of at least 16 characters', () => {
    assert.throws(() => createTokenService({}), /secret/);
    assert.throws(() => createTokenService({ secret: 'short' }), /secret/);
    assert.doesNotThrow(() => createTokenService({ secret: SECRET }));
  });

  it('uses 15 minutes for access and 7 days for refresh tokens by default', () => {
    const { service } = makeService();
    assert.equal(service.accessTtlSeconds, 15 * 60);
    assert.equal(service.refreshTtlSeconds, 7 * 24 * 60 * 60);
  });
});

describe('access tokens', () => {
  it('is a three-part JWT with an HS256 header and the expected claims', () => {
    const { service } = makeService();
    const token = service.createAccessToken('alice');
    const [header, payload] = token.split('.');
    assert.equal(token.split('.').length, 3);
    assert.deepEqual(decode(header), { alg: 'HS256', typ: 'JWT' });
    assert.deepEqual(decode(payload), {
      sub: 'alice',
      type: 'access',
      iat: START / 1000,
      exp: START / 1000 + 900,
    });
  });

  it('verifies a fresh token and returns its payload', () => {
    const { service } = makeService();
    const payload = service.verify(service.createAccessToken('alice'), 'access');
    assert.equal(payload.sub, 'alice');
    assert.equal(payload.type, 'access');
  });

  it('is valid just before the expiry and rejected as "expired" at the expiry time', () => {
    const { service, clock } = makeService();
    const token = service.createAccessToken('alice');

    clock.t = START + 15 * 60 * 1000 - 1000;
    assert.doesNotThrow(() => service.verify(token, 'access'));

    clock.t = START + 15 * 60 * 1000;
    assertTokenError(() => service.verify(token, 'access'), 'expired');
  });

  it('respects a custom lifetime', () => {
    const { service, clock } = makeService({ accessTtlSeconds: 5 });
    const token = service.createAccessToken('alice');
    clock.t = START + 6000;
    assertTokenError(() => service.verify(token), 'expired');
  });
});

describe('refresh tokens', () => {
  it('has a jti, type "refresh" and a 7 day expiry', () => {
    const { service } = makeService();
    const { token, jti, expiresAtMs } = service.createRefreshToken('alice');
    const payload = decode(token.split('.')[1]);
    assert.equal(payload.type, 'refresh');
    assert.equal(payload.jti, jti);
    assert.equal(expiresAtMs, START + 7 * 24 * 60 * 60 * 1000);
  });

  it('gets a different jti every time', () => {
    const { service } = makeService();
    assert.notEqual(service.createRefreshToken('a').jti, service.createRefreshToken('a').jti);
  });

  it('expires after 7 days, not before', () => {
    const { service, clock } = makeService();
    const { token } = service.createRefreshToken('alice');
    clock.t = START + 6 * 24 * 60 * 60 * 1000;
    assert.doesNotThrow(() => service.verify(token, 'refresh'));
    clock.t = START + 7 * 24 * 60 * 60 * 1000;
    assertTokenError(() => service.verify(token, 'refresh'), 'expired');
  });
});

describe('token type', () => {
  it('rejects a refresh token where an access token is expected, and the reverse', () => {
    const { service } = makeService();
    const access = service.createAccessToken('alice');
    const { token: refresh } = service.createRefreshToken('alice');
    assertTokenError(() => service.verify(refresh, 'access'), 'invalid');
    assertTokenError(() => service.verify(access, 'refresh'), 'invalid');
  });
});

describe('invalid tokens', () => {
  const { service } = makeService();
  const good = service.createAccessToken('alice');
  const [header, payload, signature] = good.split('.');

  it('rejects non-strings and wrong segment counts', () => {
    for (const value of [undefined, null, 42, {}, '', 'abc', 'a.b', 'a.b.c.d']) {
      assertTokenError(() => service.verify(value), 'invalid');
    }
  });

  it('rejects a token signed with another secret', () => {
    const other = createTokenService({ secret: 'a-completely-different-secret', now: () => START });
    assertTokenError(() => service.verify(other.createAccessToken('alice')), 'invalid');
  });

  it('rejects a payload that was changed after signing', () => {
    const forged = encode({ ...decode(payload), sub: 'admin' });
    assertTokenError(() => service.verify(`${header}.${forged}.${signature}`), 'invalid');
  });

  it('rejects a truncated or altered signature', () => {
    assertTokenError(() => service.verify(`${header}.${payload}.${signature.slice(0, -2)}`), 'invalid');
    assertTokenError(() => service.verify(`${header}.${payload}.`), 'invalid');
  });

  it('rejects the "alg: none" attack', () => {
    const noneHeader = encode({ alg: 'none', typ: 'JWT' });
    assertTokenError(() => service.verify(`${noneHeader}.${payload}.`), 'invalid');
    assertTokenError(() => service.verify(`${noneHeader}.${payload}.${signature}`), 'invalid');
  });

  it('rejects other algorithms even with a matching signature', () => {
    const h = encode({ alg: 'HS512', typ: 'JWT' });
    assertTokenError(() => service.verify(`${h}.${payload}.${sign(`${h}.${payload}`)}`), 'invalid');
  });

  it('rejects a correctly signed token that lacks required claims', () => {
    const h = encode({ alg: 'HS256', typ: 'JWT' });
    for (const claims of [{ type: 'access', exp: START / 1000 + 100 }, { sub: 'a', type: 'access' }, 'text']) {
      const p = encode(claims);
      assertTokenError(() => service.verify(`${h}.${p}.${sign(`${h}.${p}`)}`), 'invalid');
    }
  });

  it('rejects garbage that is not base64 JSON', () => {
    assertTokenError(() => service.verify('###.###.###'), 'invalid');
  });
});
