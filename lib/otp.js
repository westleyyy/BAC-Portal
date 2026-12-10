const crypto = require('crypto');

const OTP_TTL_MS = 5 * 60 * 1000;      // a code is valid for 5 minutes
const MAX_ATTEMPTS = 5;                // wrong guesses allowed per code
const RESEND_COOLDOWN_MS = 60 * 1000;  // minimum time between two emails
const MAX_SENDS_PER_HOUR = 5;

const generateOtp = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');

// Only this keyed hash is stored in the database, never the code itself.
const hashOtp = (userId, otp, secret) =>
  crypto.createHmac('sha256', secret).update(`${userId}:${otp}`).digest('hex');

function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function maskEmail(email) {
  const [local, domain] = email.split('@');
  return local.slice(0, 2) + '*'.repeat(Math.max(local.length - 2, 1)) + '@' + domain;
}

module.exports = { OTP_TTL_MS, MAX_ATTEMPTS, RESEND_COOLDOWN_MS, MAX_SENDS_PER_HOUR, generateOtp, hashOtp, safeEqual, maskEmail };
