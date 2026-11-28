'use strict';

const { randomBytes } = require('node:crypto');
const { createApp } = require('./app');
const { createAuthService } = require('./src/authService');
const { createTokenService } = require('./src/tokens');
const { createUserStore } = require('./src/users');

const PORT = process.env.PORT || 3000;
const isProduction = process.env.NODE_ENV === 'production';

// The secret that signs the tokens. Set JWT_SECRET so tokens survive restarts.
let secret = process.env.JWT_SECRET;
if (!secret) {
  if (isProduction) {
    console.error('JWT_SECRET must be set in production');
    process.exit(1);
  }
  secret = randomBytes(32).toString('hex');
  console.warn('JWT_SECRET is not set: using a random secret. Tokens stop working when the server restarts.');
}

// Demo account (override with DEMO_USERNAME / DEMO_PASSWORD).
const username = process.env.DEMO_USERNAME || 'student';
const password = process.env.DEMO_PASSWORD || 'password123';

const auth = createAuthService({
  tokens: createTokenService({ secret }),
  users: createUserStore([{ username, password }]),
});

createApp({ seed: true, auth }).listen(PORT, () => {
  console.log(`Todo API listening on http://localhost:${PORT}`);
  console.log(`API documentation:   http://localhost:${PORT}/doc`);
  console.log(`Demo login:          username "${username}"`);
});
