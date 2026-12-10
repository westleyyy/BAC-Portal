// Pure helpers (no dependencies) so they can be unit-tested.
const GMAIL_RE = /^[a-z0-9][a-z0-9._+-]{4,63}@gmail\.com$/;
const USERNAME_RE = /^[A-Za-z0-9_.]{3,30}$/;

const normalizeEmail = (s) => String(s || '').trim().toLowerCase();
const isValidGmail = (email) => GMAIL_RE.test(email) && !email.includes('..');
// Gmail ignores dots and +tags: j.doe+x@gmail.com and jdoe@gmail.com are the same inbox.
const canonicalGmail = (email) => email.split('@')[0].split('+')[0].replace(/\./g, '') + '@gmail.com';
const isValidUsername = (u) => USERNAME_RE.test(u);

function passwordProblem(pw) {
  if (pw.length < 8 || pw.length > 72) return 'Password must be 8-72 characters.';
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return 'Password must include a letter and a number.';
  return null;
}

function validateRegistration({ fullName, username, email, password, confirm }) {
  const errors = [];
  if (fullName.length < 2 || fullName.length > 80) errors.push('Enter your full name (2 to 80 characters).');
  if (!isValidUsername(username)) errors.push('Username must be 3-30 characters: letters, numbers, dot or underscore.');
  if (!isValidGmail(email)) errors.push('Enter a valid Gmail address (example@gmail.com).');
  const pw = passwordProblem(password);
  if (pw) errors.push(pw);
  if (password !== confirm) errors.push('Passwords do not match.');
  return errors;
}

module.exports = { normalizeEmail, isValidGmail, canonicalGmail, isValidUsername, passwordProblem, validateRegistration };
