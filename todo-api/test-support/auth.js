'use strict';

const assert = require('node:assert/strict');

/** Logs in as the demo user and returns the access token. */
async function loginToken(baseUrl, { username = 'student', password = 'password123' } = {}) {
  const res = await fetch(`${baseUrl}/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200, 'test helper: login failed');
  return (await res.json()).accessToken;
}

/** All Set-Cookie header values of a fetch Response. */
function setCookies(res) {
  if (typeof res.headers.getSetCookie === 'function') return res.headers.getSetCookie();
  const single = res.headers.get('set-cookie');
  return single ? [single] : [];
}

/** Extracts the value of one cookie from a response, or undefined. */
function cookieValue(res, name) {
  for (const header of setCookies(res)) {
    const [pair] = header.split(';');
    const index = pair.indexOf('=');
    if (pair.slice(0, index) === name) return decodeURIComponent(pair.slice(index + 1));
  }
  return undefined;
}

module.exports = { loginToken, setCookies, cookieValue };
