'use strict';

const { UnauthorizedError } = require('./errors');

/**
 * Express middleware: requires "Authorization: Bearer <access token>".
 * On success it sets req.user = { userId }; otherwise it responds 401.
 */
function requireAuth(authService) {
  return (req, res, next) => {
    const match = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '');
    if (!match) {
      throw new UnauthorizedError(
        'Missing or malformed Authorization header. Use: Authorization: Bearer <access token>',
        'Bearer'
      );
    }
    req.user = authService.authenticate(match[1]); // throws UnauthorizedError
    next();
  };
}

module.exports = { requireAuth };
