'use strict';

const { randomBytes } = require('node:crypto');
const { createTokenService } = require('./tokens');
const { createUserStore } = require('./users');
const { ValidationError, UnauthorizedError } = require('./errors');

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Authentication logic, independent of Express.
 *
 * Access tokens are stateless (short-lived, 15 min by default).
 * Refresh tokens are long-lived (7 days) and ALSO tracked on the server by their
 * `jti`, so they can be revoked: logout deletes the entry, and every refresh
 * replaces the old token with a new one (rotation), so a token works only once.
 */
function createAuthService({
  now = () => Date.now(),
  tokens = createTokenService({ secret: randomBytes(32).toString('hex'), now }),
  users = createUserStore(),
} = {}) {
  /** jti -> { userId, expiresAtMs } of refresh tokens that are still valid */
  const refreshTokens = new Map();

  function purgeExpired() {
    const t = now();
    for (const [jti, entry] of refreshTokens) {
      if (entry.expiresAtMs <= t) refreshTokens.delete(jti);
    }
  }

  function startSession(userId) {
    purgeExpired();
    const refresh = tokens.createRefreshToken(userId);
    refreshTokens.set(refresh.jti, { userId, expiresAtMs: refresh.expiresAtMs });
    return {
      accessToken: tokens.createAccessToken(userId),
      expiresIn: tokens.accessTtlSeconds,
      refreshToken: refresh.token,
      refreshMaxAgeSeconds: tokens.refreshTtlSeconds,
    };
  }

  function verifyRefreshToken(token) {
    try {
      return tokens.verify(token, 'refresh');
    } catch {
      throw new UnauthorizedError('Invalid or expired refresh token');
    }
  }

  return {
    login(body) {
      if (!isPlainObject(body)) {
        throw new ValidationError('Validation failed', ['Request body must be a JSON object']);
      }
      const errors = [];
      if (typeof body.username !== 'string' || body.username === '') {
        errors.push('username must be a non-empty string');
      }
      if (typeof body.password !== 'string' || body.password === '') {
        errors.push('password must be a non-empty string');
      }
      if (errors.length > 0) throw new ValidationError('Validation failed', errors);

      const userId = users.verify(body.username, body.password);
      if (!userId) throw new UnauthorizedError('Invalid username or password');
      return startSession(userId);
    },

    /** Exchanges a valid refresh token for a new access token AND a new refresh token. */
    refresh(refreshToken) {
      const payload = verifyRefreshToken(refreshToken);
      const entry = refreshTokens.get(payload.jti);
      if (!entry || entry.userId !== payload.sub) {
        throw new UnauthorizedError('Refresh token has been revoked or already used');
      }
      refreshTokens.delete(payload.jti); // rotation: the old token is now useless
      return startSession(payload.sub);
    },

    /** Invalidates the refresh token. Never throws: logging out twice is fine. */
    logout(refreshToken) {
      try {
        const payload = tokens.verify(refreshToken, 'refresh');
        refreshTokens.delete(payload.jti);
      } catch {
        // Missing, expired or invalid token: nothing to revoke.
      }
    },

    /** Checks an access token; returns { userId } or throws UnauthorizedError. */
    authenticate(accessToken) {
      try {
        const payload = tokens.verify(accessToken, 'access');
        return { userId: payload.sub };
      } catch (err) {
        const expired = err.code === 'expired';
        throw new UnauthorizedError(
          expired ? 'Access token has expired' : 'Invalid access token',
          `Bearer error="invalid_token", error_description="${
            expired ? 'The access token expired' : 'The access token is invalid'
          }"`
        );
      }
    },
  };
}

module.exports = { createAuthService };
