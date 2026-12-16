const test = require('node:test');
const assert = require('node:assert');
const v = require('../lib/validators');
const otp = require('../lib/otp');
const { invalidateUserSessions } = require('../lib/session-invalidation');

test('gmail validation', () => {
  assert.ok(v.isValidGmail('juan.cruz@gmail.com'));
  assert.ok(!v.isValidGmail('juan@yahoo.com'));
  assert.ok(!v.isValidGmail('ju@gmail.com'));
  assert.ok(!v.isValidGmail('juan..cruz@gmail.com'));
  assert.ok(!v.isValidGmail('juan cruz@gmail.com'));
});
test('canonical gmail blocks dot and plus duplicates', () => {
  assert.strictEqual(v.canonicalGmail('J.uan.Cruz+promo@gmail.com'.toLowerCase()), 'juancruz@gmail.com');
  assert.strictEqual(v.canonicalGmail('juancruz@gmail.com'), 'juancruz@gmail.com');
});
test('password rules', () => {
  assert.ok(v.passwordProblem('short1'));
  assert.ok(v.passwordProblem('onlyletters'));
  assert.ok(v.passwordProblem('12345678'));
  assert.strictEqual(v.passwordProblem('Passw0rd!'), null);
});
test('registration validation collects errors', () => {
  const ok = { fullName: 'Juan Cruz', username: 'juan_c', email: 'juancruz@gmail.com', password: 'Passw0rd!', confirm: 'Passw0rd!' };
  assert.deepStrictEqual(v.validateRegistration(ok), []);
  assert.ok(v.validateRegistration({ ...ok, confirm: 'x' }).length === 1);
  assert.ok(v.validateRegistration({ ...ok, username: 'a b' }).length === 1);
});
test('otp is 6 digits and random', () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) { const c = otp.generateOtp(); assert.match(c, /^\d{6}$/); seen.add(c); }
  assert.ok(seen.size > 150);
});
test('otp hash is keyed, user-bound and comparable', () => {
  const h = otp.hashOtp(1, '123456', 'secret');
  assert.strictEqual(h.length, 64);
  assert.ok(otp.safeEqual(h, otp.hashOtp(1, '123456', 'secret')));
  assert.ok(!otp.safeEqual(h, otp.hashOtp(2, '123456', 'secret')));
  assert.ok(!otp.safeEqual(h, otp.hashOtp(1, '123457', 'secret')));
  assert.ok(!otp.safeEqual(h, otp.hashOtp(1, '123456', 'other')));
});
test('otp settings and masking', () => {
  assert.strictEqual(otp.OTP_TTL_MS, 300000);
  assert.strictEqual(otp.maskEmail('juancruz@gmail.com'), 'ju******@gmail.com');
});
test('session invalidation can preserve the current session', async () => {
  let query;
  const db = { query: async (...args) => { query = args; } };
  await invalidateUserSessions(12, 'current-session', db);
  assert.match(query[0], /JSON_EXTRACT\(data, '\$\.userId'\)/);
  assert.match(query[0], /session_id <> \?/);
  assert.deepStrictEqual(query[1], ['12', 'current-session']);
});
test('session invalidation can remove every session for a user', async () => {
  let query;
  const db = { query: async (...args) => { query = args; } };
  await invalidateUserSessions(12, null, db);
  assert.doesNotMatch(query[0], /session_id <> \?/);
  assert.deepStrictEqual(query[1], ['12']);
});
