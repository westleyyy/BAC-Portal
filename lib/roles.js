const ROLES = {
  AE: 'Account Executive',
  LOG: 'Logistics',            // same screens and approval route as an Account Executive
  PUR: 'Purchasing',           // same screens and approval route as an Account Executive
  PS: 'Project Supervisor',    // same screens as an Account Executive; requests are reviewed by an AE first
  BL: 'Base Leader',           // same screens as an Account Executive; requests are reviewed by an AE first
  AM: 'Account Manager',
  GM: 'General Manager',
  FIN: 'Finance',
  ADMIN: 'Admin',            // releases budget for Finance-approved requests and pays reimbursements
  WEBADMIN: 'Web Admin',     // approves new accounts and sets roles; no access to requests
};
module.exports = { ROLES, ROLE_KEYS: Object.keys(ROLES) };
