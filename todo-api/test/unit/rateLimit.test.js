'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createRateLimiter } = require('../../src/rateLimit');
const { TooManyRequestsError } = require('../../src/errors');

/** Runs the middleware once for a fake client and reports what happened. */
function hit(limiter, ip = '1.1.1.1') {
  const headers = {};
  const res = { set: (k, v) => ((headers[k] = v), res) };
  let error;
  let passed = false;
  limiter({ ip }, res, (err) => {
    if (err) error = err;
    else passed = true;
  });
  return { headers, error, passed };
}

describe('createRateLimiter', () => {
  it('validates its settings', () => {
    assert.throws(() => createRateLimiter({ windowMs: 0, max: 5 }));
    assert.throws(() => createRateLimiter({ windowMs: 1000, max: 0 }));
    assert.throws(() => createRateLimiter({}));
  });

  it('lets requests through up to the limit, then blocks with TooManyRequestsError', () => {
    const limiter = createRateLimiter({ windowMs: 60000, max: 3 });
    for (let i = 0; i < 3; i++) assert.equal(hit(limiter).passed, true, `request ${i + 1}`);

    const blocked = hit(limiter);
    assert.equal(blocked.passed, false);
    assert.ok(blocked.error instanceof TooManyRequestsError);
    assert.match(blocked.error.message, /Too many requests/);
  });

  it('counts clients separately by key', () => {
    const limiter = createRateLimiter({ windowMs: 60000, max: 1 });
    assert.equal(hit(limiter, 'A').passed, true);
    assert.equal(hit(limiter, 'A').passed, false);
    assert.equal(hit(limiter, 'B').passed, true);
  });

  it('starts a new window once the time is up', () => {
    const clock = { t: 1_000_000 };
    const limiter = createRateLimiter({ windowMs: 60000, max: 2, now: () => clock.t });
    hit(limiter);
    hit(limiter);
    assert.equal(hit(limiter).passed, false);

    clock.t += 59_999;
    assert.equal(hit(limiter).passed, false, 'still the same window');

    clock.t += 1;
    assert.equal(hit(limiter).passed, true, 'new window');
  });

  it('sends RateLimit-* headers that count down, and Retry-After when blocked', () => {
    const clock = { t: 0 };
    const limiter = createRateLimiter({ windowMs: 60000, max: 2, now: () => clock.t });

    const first = hit(limiter);
    assert.equal(first.headers['RateLimit-Limit'], '2');
    assert.equal(first.headers['RateLimit-Remaining'], '1');
    assert.equal(first.headers['RateLimit-Reset'], '60');
    assert.equal('Retry-After' in first.headers, false);

    assert.equal(hit(limiter).headers['RateLimit-Remaining'], '0');

    clock.t = 10_000;
    const blocked = hit(limiter);
    assert.equal(blocked.headers['RateLimit-Remaining'], '0');
    assert.equal(blocked.headers['Retry-After'], '50');
    assert.equal(blocked.error.retryAfterSeconds, 50);
  });

  it('uses a custom key function', () => {
    const limiter = createRateLimiter({ windowMs: 1000, max: 1, keyFn: (req) => req.user });
    const run = (user) => {
      let passed = false;
      limiter({ user }, { set: () => {} }, (err) => (passed = !err));
      return passed;
    };
    assert.equal(run('u1'), true);
    assert.equal(run('u1'), false);
    assert.equal(run('u2'), true);
  });

  it('forgets expired clients so memory stays bounded', () => {
    const clock = { t: 0 };
    const limiter = createRateLimiter({ windowMs: 1000, max: 1, now: () => clock.t });
    for (let i = 0; i < 1100; i++) hit(limiter, `ip-${i}`);
    clock.t = 5000; // everything has expired, the next call sweeps
    assert.equal(hit(limiter, 'ip-0').passed, true);
  });
});
