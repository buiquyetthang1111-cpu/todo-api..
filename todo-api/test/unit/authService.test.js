'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { createAuthService } = require('../../src/authService');
const { createTokenService } = require('../../src/tokens');
const { createUserStore } = require('../../src/users');
const { ValidationError, UnauthorizedError } = require('../../src/errors');

const START = Date.parse('2026-01-01T00:00:00Z');
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

describe('authService', () => {
  let clock;
  let auth;

  beforeEach(() => {
    clock = { t: START };
    const now = () => clock.t;
    auth = createAuthService({
      now,
      tokens: createTokenService({ secret: 'auth-service-test-secret', now }),
      users: createUserStore([{ username: 'alice', password: 'pw' }]),
    });
  });

  const login = () => auth.login({ username: 'alice', password: 'pw' });

  describe('login', () => {
    it('returns an access token, a refresh token and the lifetimes', () => {
      const session = login();
      assert.equal(typeof session.accessToken, 'string');
      assert.equal(typeof session.refreshToken, 'string');
      assert.notEqual(session.accessToken, session.refreshToken);
      assert.equal(session.expiresIn, 900);
      assert.equal(session.refreshMaxAgeSeconds, 7 * 24 * 60 * 60);
    });

    it('throws UnauthorizedError for a wrong password or unknown user, with the same message', () => {
      const messages = [
        { username: 'alice', password: 'nope' },
        { username: 'nobody', password: 'pw' },
      ].map((body) => {
        try {
          auth.login(body);
        } catch (err) {
          assert.ok(err instanceof UnauthorizedError);
          return err.message;
        }
        assert.fail('login should have failed');
      });
      assert.equal(messages[0], messages[1]);
    });

    it('throws ValidationError for a body that is not an object', () => {
      for (const body of [undefined, null, [], 'text', 5]) {
        assert.throws(() => auth.login(body), ValidationError);
      }
    });

    it('throws ValidationError listing every missing or non-string field', () => {
      assert.throws(
        () => auth.login({}),
        (err) => err instanceof ValidationError && err.details.length === 2
      );
      assert.throws(() => auth.login({ username: 'alice' }), ValidationError);
      assert.throws(() => auth.login({ username: 'alice', password: '' }), ValidationError);
      assert.throws(() => auth.login({ username: 1, password: 'pw' }), ValidationError);
      assert.throws(() => auth.login({ username: 'alice', password: { $ne: '' } }), ValidationError);
    });
  });

  describe('authenticate', () => {
    it('accepts a fresh access token and returns the user id', () => {
      assert.deepEqual(auth.authenticate(login().accessToken), { userId: 'alice' });
    });

    it('rejects an expired access token with a WWW-Authenticate challenge', () => {
      const { accessToken } = login();
      clock.t += 15 * MINUTE;
      assert.throws(
        () => auth.authenticate(accessToken),
        (err) => {
          assert.ok(err instanceof UnauthorizedError);
          assert.match(err.message, /expired/);
          assert.match(err.wwwAuthenticate, /invalid_token/);
          return true;
        }
      );
    });

    it('rejects garbage, undefined and refresh tokens', () => {
      for (const bad of ['garbage', undefined, login().refreshToken]) {
        assert.throws(() => auth.authenticate(bad), UnauthorizedError);
      }
    });
  });

  describe('refresh', () => {
    it('issues a new access token and a new refresh token', () => {
      const first = login();
      clock.t += 20 * MINUTE; // the first access token has expired by now
      const second = auth.refresh(first.refreshToken);

      assert.notEqual(second.accessToken, first.accessToken);
      assert.notEqual(second.refreshToken, first.refreshToken);
      assert.deepEqual(auth.authenticate(second.accessToken), { userId: 'alice' });
    });

    it('rotates: the old refresh token cannot be used a second time', () => {
      const first = login();
      auth.refresh(first.refreshToken);
      assert.throws(() => auth.refresh(first.refreshToken), /revoked or already used/);
    });

    it('the new refresh token keeps working', () => {
      const second = auth.refresh(login().refreshToken);
      assert.doesNotThrow(() => auth.refresh(second.refreshToken));
    });

    it('rejects a refresh token after 7 days', () => {
      const { refreshToken } = login();
      clock.t += 7 * DAY;
      assert.throws(() => auth.refresh(refreshToken), UnauthorizedError);
    });

    it('rejects an access token, garbage and undefined', () => {
      for (const bad of [login().accessToken, 'garbage', undefined, '']) {
        assert.throws(() => auth.refresh(bad), UnauthorizedError);
      }
    });

    it('does not accept a refresh token signed by a different server', () => {
      const other = createAuthService({
        tokens: createTokenService({ secret: 'another-server-secret-xx', now: () => clock.t }),
        users: createUserStore([{ username: 'alice', password: 'pw' }]),
      });
      assert.throws(() => auth.refresh(other.login({ username: 'alice', password: 'pw' }).refreshToken), UnauthorizedError);
    });
  });

  describe('logout', () => {
    it('invalidates the refresh token', () => {
      const { refreshToken } = login();
      auth.logout(refreshToken);
      assert.throws(() => auth.refresh(refreshToken), UnauthorizedError);
    });

    it('only affects the token that was logged out (other sessions survive)', () => {
      const a = login();
      const b = login();
      auth.logout(a.refreshToken);
      assert.throws(() => auth.refresh(a.refreshToken), UnauthorizedError);
      assert.doesNotThrow(() => auth.refresh(b.refreshToken));
    });

    it('never throws, also for missing or invalid tokens and double logout', () => {
      const { refreshToken } = login();
      assert.doesNotThrow(() => auth.logout(undefined));
      assert.doesNotThrow(() => auth.logout('garbage'));
      assert.doesNotThrow(() => auth.logout(refreshToken));
      assert.doesNotThrow(() => auth.logout(refreshToken));
    });
  });
});
