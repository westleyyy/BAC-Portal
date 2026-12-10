const ROLES = {
  AE: 'Account Executive',
  AM: 'Account Manager',
  GM: 'General Manager',
  FIN: 'Finance',
  ADMIN: 'Admin',            // releases budget for Finance-approved requests
  WEBADMIN: 'Web Admin',     // approves new accounts and sets roles; no access to requests
};
module.exports = { ROLES, ROLE_KEYS: Object.keys(ROLES) };
