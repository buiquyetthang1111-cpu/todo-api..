'use strict';

/** Parses a Cookie request header into a plain object. */
function parseCookies(header) {
  const cookies = {};
  if (typeof header !== 'string') return cookies;
  for (const pair of header.split(';')) {
    const index = pair.indexOf('=');
    if (index === -1) continue;
    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();
    if (!name || Object.hasOwn(cookies, name)) continue; // first one wins
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      cookies[name] = value;
    }
  }
  return cookies;
}

/** Builds a Set-Cookie header value. */
function serializeCookie(name, value, { maxAgeSeconds, httpOnly, secure, sameSite, path = '/' } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${path}`];
  if (maxAgeSeconds !== undefined) {
    parts.push(`Max-Age=${Math.floor(maxAgeSeconds)}`);
    if (maxAgeSeconds <= 0) parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  }
  if (httpOnly) parts.push('HttpOnly');
  if (secure) parts.push('Secure');
  if (sameSite) parts.push(`SameSite=${sameSite}`);
  return parts.join('; ');
}

module.exports = { parseCookies, serializeCookie };
