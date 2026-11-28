'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { hashPassword, verifyPassword } = require('../../src/passwords');
const { createUserStore } = require('../../src/users');
const { parseCookies, serializeCookie } = require('../../src/cookies');

describe('passwords', () => {
  it('never stores the plain password in the hash', () => {
    assert.ok(!hashPassword('secret123').includes('secret123'));
  });

  it('uses a random salt: the same password gives different hashes', () => {
    assert.notEqual(hashPassword('same'), hashPassword('same'));
  });

  it('accepts the right password and rejects wrong ones', () => {
    const stored = hashPassword('correct horse');
    assert.equal(verifyPassword('correct horse', stored), true);
    assert.equal(verifyPassword('correct hors', stored), false);
    assert.equal(verifyPassword('', stored), false);
    assert.equal(verifyPassword('CORRECT HORSE', stored), false);
  });

  it('rejects non-string input and malformed hashes instead of throwing', () => {
    const stored = hashPassword('x');
    assert.equal(verifyPassword(undefined, stored), false);
    assert.equal(verifyPassword(123, stored), false);
    assert.equal(verifyPassword('x', undefined), false);
    assert.equal(verifyPassword('x', 'nocolon'), false);
    assert.equal(verifyPassword('x', ':'), false);
  });
});

describe('user store', () => {
  const store = createUserStore([
    { username: 'alice', password: 'pw-alice' },
    { username: 'bob', password: 'pw-bob' },
  ]);

  it('returns the user id for correct credentials', () => {
    assert.equal(store.verify('alice', 'pw-alice'), 'alice');
    assert.equal(store.verify('bob', 'pw-bob'), 'bob');
  });

  it('returns null for a wrong password, a mixed-up pair or an unknown user', () => {
    assert.equal(store.verify('alice', 'wrong'), null);
    assert.equal(store.verify('alice', 'pw-bob'), null);
    assert.equal(store.verify('nobody', 'pw-alice'), null);
    assert.equal(store.verify('alice', undefined), null);
  });

  it('has the demo account "student" by default', () => {
    assert.equal(createUserStore().verify('student', 'password123'), 'student');
  });
});

describe('parseCookies', () => {
  it('parses a single and multiple cookies', () => {
    assert.deepEqual(parseCookies('a=1'), { a: '1' });
    assert.deepEqual(parseCookies('a=1; b=two;c=3'), { a: '1', b: 'two', c: '3' });
  });

  it('keeps "=" inside values (JWT-like values) and decodes percent-encoding', () => {
    assert.deepEqual(parseCookies('t=abc=def'), { t: 'abc=def' });
    assert.deepEqual(parseCookies('x=a%20b'), { x: 'a b' });
  });

  it('uses the first value when a name appears twice', () => {
    assert.deepEqual(parseCookies('a=1; a=2'), { a: '1' });
  });

  it('returns {} for missing, empty or malformed headers', () => {
    assert.deepEqual(parseCookies(undefined), {});
    assert.deepEqual(parseCookies(''), {});
    assert.deepEqual(parseCookies('novalue; =x'), {});
  });

  it('does not throw on bad percent-encoding', () => {
    assert.deepEqual(parseCookies('x=%E0%A4%A'), { x: '%E0%A4%A' });
  });
});

describe('serializeCookie', () => {
  it('writes name, value and path', () => {
    assert.equal(serializeCookie('a', 'b'), 'a=b; Path=/');
  });

  it('adds the security attributes that were asked for', () => {
    const cookie = serializeCookie('refreshToken', 'tok', {
      maxAgeSeconds: 604800,
      httpOnly: true,
      secure: true,
      sameSite: 'Strict',
    });
    assert.equal(cookie, 'refreshToken=tok; Path=/; Max-Age=604800; HttpOnly; Secure; SameSite=Strict');
  });

  it('omits flags that are off', () => {
    const cookie = serializeCookie('a', 'b', { httpOnly: false, secure: false });
    assert.ok(!cookie.includes('HttpOnly'));
    assert.ok(!cookie.includes('Secure'));
  });

  it('a zero Max-Age also sets an Expires date in the past (clears the cookie)', () => {
    const cookie = serializeCookie('a', '', { maxAgeSeconds: 0 });
    assert.match(cookie, /Max-Age=0/);
    assert.match(cookie, /Expires=Thu, 01 Jan 1970/);
  });

  it('encodes special characters and round-trips through parseCookies', () => {
    const header = serializeCookie('a', 'x y;z').split(';')[0];
    assert.deepEqual(parseCookies(header), { a: 'x y;z' });
  });
});
