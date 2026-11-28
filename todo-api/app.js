'use strict';

const express = require('express');
const { createTodoService } = require('./src/todoService');
const { createAuthService } = require('./src/authService');
const { requireAuth } = require('./src/authMiddleware');
const { createRateLimiter } = require('./src/rateLimit');
const { parseCookies, serializeCookie } = require('./src/cookies');
const {
  ValidationError,
  NotFoundError,
  UnauthorizedError,
  TooManyRequestsError,
} = require('./src/errors');
const { toCsv } = require('./src/csv');
const { mountDocs } = require('./src/docs');
const { version } = require('./package.json');

const REFRESH_COOKIE = 'refreshToken';

// Per client (IP address). The auth limit is stricter to slow down password guessing.
const DEFAULT_RATE_LIMITS = {
  global: { windowMs: 60 * 1000, max: 100 }, // 100 requests per minute, everything
  auth: { windowMs: 60 * 1000, max: 10 }, // 10 requests per minute on /login and /refresh
};

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function sendError(res, status, message, details) {
  const titles = {
    400: 'Bad Request',
    401: 'Unauthorized',
    404: 'Not Found',
    405: 'Method Not Allowed',
    406: 'Not Acceptable',
    413: 'Payload Too Large',
    415: 'Unsupported Media Type',
    429: 'Too Many Requests',
    500: 'Internal Server Error',
  };
  const body = { error: titles[status] || 'Error', message };
  if (details && details.length > 0) body.details = details;
  return res.status(status).json(body);
}

/** Rejects requests whose body is present but is not application/json. */
function requireJson(req, res, next) {
  // req.is() returns null when there is no body, false when the type differs.
  if (req.is('application/json') === false) {
    return sendError(res, 415, 'Content-Type must be application/json');
  }
  next();
}

// ---------------------------------------------------------------------------
// App factory. Routes are thin: they translate HTTP <-> service calls.
//
//   service        todo logic (default: fresh in-memory service)
//   auth           authentication logic (default: random secret + demo user)
//   rateLimits     { global, auth } each { windowMs, max }, or null to disable
//   secureCookies  adds the "Secure" flag to the refresh cookie (needs HTTPS)
// ---------------------------------------------------------------------------

function createApp({
  seed = false,
  service = createTodoService(),
  docs = true,
  auth = createAuthService(),
  rateLimits = {},
  secureCookies = process.env.NODE_ENV === 'production',
} = {}) {
  const app = express();
  app.disable('x-powered-by');

  const limits = {
    global: rateLimits.global === undefined ? DEFAULT_RATE_LIMITS.global : rateLimits.global,
    auth: rateLimits.auth === undefined ? DEFAULT_RATE_LIMITS.auth : rateLimits.auth,
  };
  const passThrough = (req, res, next) => next();
  const globalLimiter = limits.global ? createRateLimiter(limits.global) : passThrough;
  const authLimiter = limits.auth ? createRateLimiter(limits.auth) : passThrough;

  if (seed) {
    service.create({
      title: 'Study REST APIs',
      description: 'Read a dissertation by Roy Fielding',
    });
  }

  app.use(globalLimiter); // every request counts, including /doc
  if (docs) mountDocs(app); // Swagger UI at /doc (public)
  app.use(express.json());

  // --- Cookie helpers -------------------------------------------------------
  // HttpOnly: JavaScript in the browser cannot read the refresh token (XSS).
  // SameSite=Strict: the browser never sends it on cross-site requests (CSRF).
  const refreshCookieOptions = { httpOnly: true, sameSite: 'Strict', secure: secureCookies, path: '/' };
  const setRefreshCookie = (res, token, maxAgeSeconds) =>
    res.set('Set-Cookie', serializeCookie(REFRESH_COOKIE, token, { ...refreshCookieOptions, maxAgeSeconds }));
  const clearRefreshCookie = (res) =>
    res.set('Set-Cookie', serializeCookie(REFRESH_COOKIE, '', { ...refreshCookieOptions, maxAgeSeconds: 0 }));
  const readRefreshCookie = (req) => parseCookies(req.headers.cookie)[REFRESH_COOKIE];

  const tokenResponse = (session) => ({
    accessToken: session.accessToken,
    tokenType: 'Bearer',
    expiresIn: session.expiresIn,
  });

  // --- Public routes: index, login, refresh, logout -------------------------

  app.get('/', (req, res) => {
    res.status(200).json({
      name: 'Todo API',
      version,
      documentation: '/doc',
      endpoints: ['POST /login', 'POST /refresh', 'POST /logout', 'GET|POST /todos', 'GET|PUT|PATCH|DELETE /todos/{id}'],
    });
  });

  app.post('/login', authLimiter, requireJson, (req, res) => {
    const session = auth.login(req.body);
    setRefreshCookie(res, session.refreshToken, session.refreshMaxAgeSeconds);
    res.status(200).json(tokenResponse(session));
  });

  app.post('/refresh', authLimiter, (req, res) => {
    const token = readRefreshCookie(req);
    if (!token) throw new UnauthorizedError('Refresh token cookie is missing');
    try {
      const session = auth.refresh(token);
      setRefreshCookie(res, session.refreshToken, session.refreshMaxAgeSeconds);
      res.status(200).json(tokenResponse(session));
    } catch (err) {
      clearRefreshCookie(res); // the cookie is useless, remove it
      throw err;
    }
  });

  app.post('/logout', (req, res) => {
    auth.logout(readRefreshCookie(req));
    clearRefreshCookie(res);
    res.status(204).end();
  });

  // --- Protected routes: everything under /todos needs an access token ------

  app.use('/todos', requireAuth(auth));

  app.post('/todos', requireJson, (req, res) => {
    const todo = service.create(req.body);
    res.set('Location', `/todos/${todo.id}`);
    res.status(201).json(todo);
  });

  // Content negotiation: JSON by default, CSV when the client asks for it.
  // An Accept header that allows neither gets 406 Not Acceptable.
  app.get('/todos', (req, res) => {
    const format = req.accepts(['application/json', 'text/csv']);
    if (!format) {
      return sendError(res, 406, 'Supported representations: application/json, text/csv');
    }

    const todos = service.list(req.query.state); // may throw ValidationError -> 400
    res.set('Vary', 'Accept');
    if (format === 'text/csv') {
      res.set('Content-Type', 'text/csv; charset=utf-8');
      return res.status(200).send(toCsv(todos));
    }
    return res.status(200).json(todos);
  });

  app.get('/todos/:id', (req, res) => {
    res.status(200).json(service.get(req.params.id));
  });

  const updateTodo = (req, res) => {
    res.status(200).json(service.update(req.params.id, req.body));
  };
  app.put('/todos/:id', requireJson, updateTodo);
  app.patch('/todos/:id', requireJson, updateTodo);

  app.delete('/todos/:id', (req, res) => {
    service.remove(req.params.id);
    res.status(204).end();
  });

  // Known paths with an unsupported method -> 405 + Allow header
  const methodNotAllowed = (allowed) => (req, res) => {
    res.set('Allow', allowed);
    if (req.method === 'OPTIONS') return res.status(204).end();
    return sendError(res, 405, `Method ${req.method} not allowed. Allowed: ${allowed}`);
  };
  app.all('/todos', methodNotAllowed('GET, POST, OPTIONS'));
  app.all('/todos/:id', methodNotAllowed('GET, PUT, PATCH, DELETE, OPTIONS'));

  // Unknown route -> 404
  app.use((req, res) => {
    sendError(res, 404, `Route ${req.method} ${req.path} not found`);
  });

  // Central error handler: maps domain errors and body-parser errors to HTTP.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof ValidationError) {
      return sendError(res, 400, err.message, err.details);
    }
    if (err instanceof UnauthorizedError) {
      if (err.wwwAuthenticate) res.set('WWW-Authenticate', err.wwwAuthenticate);
      return sendError(res, 401, err.message);
    }
    if (err instanceof NotFoundError) {
      return sendError(res, 404, err.message);
    }
    if (err instanceof TooManyRequestsError) {
      res.set('Retry-After', String(err.retryAfterSeconds));
      return sendError(res, 429, err.message);
    }
    if (err.type === 'entity.parse.failed') {
      return sendError(res, 400, 'Malformed JSON in request body');
    }
    if (err.type === 'entity.too.large') {
      return sendError(res, 413, 'Request body is too large');
    }
    if (err.status >= 400 && err.status < 500) {
      return sendError(res, err.status, err.message);
    }
    console.error(err);
    return sendError(res, 500, 'Unexpected server error');
  });

  return app;
}

module.exports = { createApp, DEFAULT_RATE_LIMITS, REFRESH_COOKIE };
