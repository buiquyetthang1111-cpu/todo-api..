'use strict';

const { hashPassword, verifyPassword } = require('./passwords');

// Demo account for the course assignment. A real system would keep users in a
// database and let people register; passwords are never stored in plain text.
const DEFAULT_USERS = [{ username: 'student', password: 'password123' }];

function createUserStore(users = DEFAULT_USERS) {
  const hashes = new Map(users.map((u) => [u.username, hashPassword(u.password)]));
  // Used for unknown usernames so that "no such user" and "wrong password"
  // take about the same time (prevents user enumeration by timing).
  const dummyHash = hashPassword('not-a-real-password');

  return {
    /** Returns the user id (the username) if the credentials are right, else null. */
    verify(username, password) {
      const stored = hashes.get(username);
      const ok = verifyPassword(password, stored ?? dummyHash);
      return stored && ok ? username : null;
    },
  };
}

module.exports = { createUserStore, DEFAULT_USERS };
