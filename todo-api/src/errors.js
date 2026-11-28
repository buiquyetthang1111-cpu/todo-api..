'use strict';

/** Thrown when client input is invalid. The HTTP layer maps it to 400. */
class ValidationError extends Error {
  constructor(message, details = []) {
    super(message);
    this.name = 'ValidationError';
    this.details = details;
  }
}

/** Thrown when a todo does not exist. The HTTP layer maps it to 404. */
class NotFoundError extends Error {
  constructor(message) {
    super(message);
    this.name = 'NotFoundError';
  }
}

/**
 * Thrown when credentials or tokens are missing/invalid. Mapped to 401.
 * `wwwAuthenticate` (optional) becomes the WWW-Authenticate response header.
 */
class UnauthorizedError extends Error {
  constructor(message, wwwAuthenticate) {
    super(message);
    this.name = 'UnauthorizedError';
    this.wwwAuthenticate = wwwAuthenticate;
  }
}

/** Thrown by the rate limiter. Mapped to 429 with a Retry-After header. */
class TooManyRequestsError extends Error {
  constructor(message, retryAfterSeconds) {
    super(message);
    this.name = 'TooManyRequestsError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

module.exports = { ValidationError, NotFoundError, UnauthorizedError, TooManyRequestsError };
