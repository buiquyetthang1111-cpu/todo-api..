'use strict';

const { createHmac, timingSafeEqual, randomUUID } = require('node:crypto');

/**
 * Minimal JWT (RFC 7519) implementation using HS256, built on node:crypto.
 *
 * Token layout:  base64url(header) . base64url(payload) . base64url(HMAC-SHA256)
 * Claims:        sub (user id), type ("access" | "refresh"), iat, exp (seconds),
 *                jti (refresh tokens only, used for revocation)
 */

class TokenError extends Error {
  /** @param {'invalid'|'expired'} code */
  constructor(code, message) {
    super(message);
    this.name = 'TokenError';
    this.code = code;
  }
}

const base64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

function createTokenService({
  secret,
  accessTtlSeconds = 15 * 60, // 15 minutes
  refreshTtlSeconds = 7 * 24 * 60 * 60, // 7 days
  now = () => Date.now(),
} = {}) {
  if (typeof secret !== 'string' || secret.length < 16) {
    throw new Error('JWT secret must be a string of at least 16 characters');
  }

  const nowSeconds = () => Math.floor(now() / 1000);
  const signature = (data) => createHmac('sha256', secret).update(data).digest('base64url');

  function issue(type, subject, ttlSeconds, extraClaims = {}) {
    const iat = nowSeconds();
    const payload = { sub: subject, type, iat, exp: iat + ttlSeconds, ...extraClaims };
    const unsigned = `${base64url({ alg: 'HS256', typ: 'JWT' })}.${base64url(payload)}`;
    return { token: `${unsigned}.${signature(unsigned)}`, payload };
  }

  /**
   * Verifies signature, algorithm, expiry and (optionally) token type.
   * Returns the payload or throws TokenError('invalid' | 'expired').
   */
  function verify(token, expectedType) {
    const invalid = (why) => new TokenError('invalid', `Invalid token: ${why}`);

    if (typeof token !== 'string') throw invalid('not a string');
    const parts = token.split('.');
    if (parts.length !== 3) throw invalid('wrong number of segments');
    const [headerPart, payloadPart, signaturePart] = parts;

    let header;
    try {
      header = JSON.parse(Buffer.from(headerPart, 'base64url').toString('utf8'));
    } catch {
      throw invalid('malformed header');
    }
    // Only HS256 is accepted: this rejects "alg": "none" and algorithm switching.
    if (!header || header.alg !== 'HS256') throw invalid('unsupported algorithm');

    const expected = Buffer.from(signature(`${headerPart}.${payloadPart}`));
    const actual = Buffer.from(signaturePart);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      throw invalid('bad signature');
    }

    let payload;
    try {
      payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
    } catch {
      throw invalid('malformed payload');
    }
    if (
      payload === null ||
      typeof payload !== 'object' ||
      typeof payload.sub !== 'string' ||
      typeof payload.exp !== 'number'
    ) {
      throw invalid('missing claims');
    }

    if (payload.exp <= nowSeconds()) throw new TokenError('expired', 'Token has expired');
    if (expectedType !== undefined && payload.type !== expectedType) {
      throw invalid(`expected a ${expectedType} token`);
    }
    return payload;
  }

  return {
    accessTtlSeconds,
    refreshTtlSeconds,
    verify,
    createAccessToken: (subject) => issue('access', subject, accessTtlSeconds).token,
    createRefreshToken: (subject) => {
      const { token, payload } = issue('refresh', subject, refreshTtlSeconds, { jti: randomUUID() });
      return { token, jti: payload.jti, expiresAtMs: payload.exp * 1000 };
    },
  };
}

module.exports = { createTokenService, TokenError };
