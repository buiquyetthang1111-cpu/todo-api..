'use strict';

const { TooManyRequestsError } = require('./errors');

const defaultKey = (req) => req.ip ?? req.socket?.remoteAddress ?? 'unknown';

/**
 * Fixed-window rate limiter: at most `max` requests per `windowMs` per client
 * (identified by IP address by default). Over the limit the request is passed on
 * as a TooManyRequestsError, which the app turns into a 429 response.
 *
 * Every response carries RateLimit-Limit, RateLimit-Remaining and RateLimit-Reset
 * (seconds); a 429 also carries Retry-After (seconds).
 */
function createRateLimiter({ windowMs, max, now = () => Date.now(), keyFn = defaultKey }) {
  if (!(windowMs > 0) || !(max > 0)) throw new Error('windowMs and max must be positive');

  /** key -> { count, resetAt } */
  const clients = new Map();

  function sweep(t) {
    for (const [key, entry] of clients) {
      if (entry.resetAt <= t) clients.delete(key);
    }
  }

  return function rateLimit(req, res, next) {
    const t = now();
    if (clients.size > 1000) sweep(t); // keep memory bounded

    const key = keyFn(req);
    let entry = clients.get(key);
    if (!entry || entry.resetAt <= t) {
      entry = { count: 0, resetAt: t + windowMs };
      clients.set(key, entry);
    }
    entry.count += 1;

    const resetSeconds = Math.max(1, Math.ceil((entry.resetAt - t) / 1000));
    res.set('RateLimit-Limit', String(max));
    res.set('RateLimit-Remaining', String(Math.max(0, max - entry.count)));
    res.set('RateLimit-Reset', String(resetSeconds));

    if (entry.count > max) {
      res.set('Retry-After', String(resetSeconds));
      return next(
        new TooManyRequestsError(`Too many requests. Try again in ${resetSeconds} seconds.`, resetSeconds)
      );
    }
    return next();
  };
}

module.exports = { createRateLimiter };
