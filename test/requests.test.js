const test = require('node:test');
const assert = require('node:assert');
const R = require('../lib/requests');
const { sniffImage } = require('../lib/imagetype');

const good = { request_type: 'Budget Request', project_id: '3', approver_id: '7', activity_date: '2026-12-20', purpose: 'Booth materials',
  category: 'Materials & Supplies', particular: 'Banner', qty: '2', unit_cost: '1,250.50', acc_name: '', designation: '' };

test('toCents handles pesos and rejects junk', () => {
  assert.strictEqual(R.toCents('1,250.50'), 125050);
  assert.strictEqual(R.toCents('0.29'), 29);
  assert.strictEqual(R.toCents('5'), 500);
  assert.strictEqual(R.toCents('-5'), null);
  assert.strictEqual(R.toCents('1e5'), null);
  assert.strictEqual(R.toCents('1.234'), null);
});

test('valid form computes totals on the server', () => {
  const p = R.parseRequestForm(good);
  assert.deepStrictEqual(p.errors, []);
  assert.strictEqual(p.totalCents, 250100);
  assert.strictEqual(p.items.length, 1);
});

test('several items arrive as arrays', () => {
  const p = R.parseRequestForm({ ...good, category: ['Materials & Supplies', 'Travel & Accommodations'], particular: ['A', 'B'], qty: ['1', '3'], unit_cost: ['10', '2.50'],
    acc_name: ['', ''], designation: ['', ''] });
  assert.deepStrictEqual(p.errors, []);
  assert.strictEqual(p.totalCents, 1750);
});

test('bad input is reported per item', () => {
  const p = R.parseRequestForm({ ...good, request_type: 'Gift', approver_id: 'x', purpose: ' ', category: 'Pets', qty: '0', unit_cost: '0' });
  assert.ok(p.errors.length >= 6);
  assert.ok(p.errors.some((e) => e.startsWith('Item 1:')));
});

test('amounts that would overflow the database are refused', () => {
  const p = R.parseRequestForm({ ...good, qty: '999999', unit_cost: '9999999.99' });
  assert.ok(p.errors.some((e) => /too large/.test(e)));
});

test('a JO No. must be chosen', () => {
  const p = R.parseRequestForm({ ...good, project_id: '' });
  assert.ok(p.errors.includes('Choose a JO No.'));
  assert.strictEqual(R.parseRequestForm(good).projectId, 3);
});

test('JO numbers, AG groups and reference numbers', () => {
  assert.strictEqual(R.normalizeJo('3000'), '3000');
  assert.strictEqual(R.normalizeJo('jb3000'), '3000');          // a leading JB is dropped
  assert.strictEqual(R.normalizeJo(' JB-4100 '), '4100');
  assert.strictEqual(R.normalizeJo('JO 3000'), null);
  assert.strictEqual(R.normalizeJo(''), null);
  assert.strictEqual(R.makeRef('2026', 1), 'JV260001');      // year + running number for that year
  assert.strictEqual(R.makeRef('2026', 12), 'JV260012');
  assert.strictEqual(R.makeRef('2027', 1), 'JV270001');
  assert.strictEqual(R.refYear(new Date('2026-12-31T16:30:00Z')), '2027');    // 00:30 on 1 Jan in Manila
  assert.strictEqual(R.refNo({ id: 4, ref_no: 'JB 3000-02' }), 'JB 3000-02');
  assert.strictEqual(R.refNo({ id: 4, ref_no: null }), 'JV-004');
});

test('workflow actions follow the roles', () => {
  const r = (status) => ({ status, approver_id: 7, requester_id: 1 });
  assert.deepStrictEqual(R.actionsFor({ id: 7, role: 'AM' }, r('PENDING_APPROVAL')), ['approve', 'return']);
  assert.deepStrictEqual(R.actionsFor({ id: 8, role: 'AM' }, r('PENDING_APPROVAL')), []);     // not the chosen approver
  assert.deepStrictEqual(R.actionsFor({ id: 1, role: 'AE' }, r('PENDING_APPROVAL')), []);     // requester cannot approve
  assert.deepStrictEqual(R.actionsFor({ id: 9, role: 'FIN' }, r('PENDING_FINANCE')), ['approve', 'return']);
  assert.deepStrictEqual(R.actionsFor({ id: 9, role: 'FIN' }, r('PENDING_APPROVAL')), []);
  assert.deepStrictEqual(R.actionsFor({ id: 5, role: 'ADMIN' }, r('PENDING_RELEASE')), ['release']);
  assert.deepStrictEqual(R.actionsFor({ id: 5, role: 'ADMIN' }, r('PENDING_FINANCE')), []);
  assert.deepStrictEqual(R.actionsFor({ id: 5, role: 'ADMIN' }, r('RELEASED')), []);
});

test('who can see a request', () => {
  const r = { requester_id: 1, approver_id: 7 };
  assert.ok(R.canView({ id: 1, role: 'AE' }, r));
  assert.ok(R.canView({ id: 7, role: 'AM' }, r));
  assert.ok(R.canView({ id: 9, role: 'FIN' }, r));
  assert.ok(R.canView({ id: 5, role: 'ADMIN' }, r));
  assert.ok(!R.canView({ id: 2, role: 'AE' }, r));
});

test('dashboard stats and reference numbers', () => {
  const rows = [{ status: 'RELEASED', total: '3500.00', actions: [] }, { status: 'PENDING_FINANCE', total: '10', actions: ['approve'] }, { status: 'RETURNED', total: '5', actions: [] }];
  assert.deepStrictEqual(R.dashboardStats(rows), { needs: 1, inProgress: 2, released: 1, releasedTotal: 3500 });   // a Released request still waits for its amount
  assert.strictEqual(R.refNo(4), 'JV-004');
  assert.strictEqual(R.dashboardStats([{ status: 'LIQUIDATED', total: '10', actions: [] }]).released, 1);
});

test('image type is read from the file, not the name', () => {
  assert.strictEqual(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), 'jpg');
  assert.strictEqual(sniffImage(Buffer.from('89504e470d0a1a0a00000000', 'hex')), 'png');
  assert.strictEqual(sniffImage(Buffer.from('RIFF\0\0\0\0WEBP', 'latin1')), 'webp');
  assert.strictEqual(sniffImage(Buffer.from('<?php echo 1; ?>')), null);
});

test('reset codes and verification codes are separate', () => {
  const otp = require('../lib/otp');
  assert.notStrictEqual(otp.hashOtp(5, '123456', 's'), otp.hashOtp('reset:5', '123456', 's'));
});

test('a General Manager can approve their own request, an Account Manager cannot', () => {
  const own = (status) => ({ status, approver_id: 4, requester_id: 4 });
  assert.deepStrictEqual(R.actionsFor({ id: 4, role: 'GM' }, own('PENDING_APPROVAL')), ['approve', 'return']);
  assert.deepStrictEqual(R.actionsFor({ id: 4, role: 'AM' }, own('PENDING_APPROVAL')), []);
  // Finance still has to review a self-approved request
  assert.deepStrictEqual(R.actionsFor({ id: 4, role: 'GM' }, own('PENDING_FINANCE')), []);
});

test('PDF attachments are recognised and file names are validated', () => {
  assert.strictEqual(sniffImage(Buffer.from('%PDF-1.7\n1 0 obj')), 'pdf');
  assert.ok(R.FILE_NAME_RE.test('a'.repeat(32) + '.pdf'));
  assert.ok(!R.PHOTO_NAME_RE.test('a'.repeat(32) + '.pdf'));       // an expense photo can never be a PDF
  assert.ok(!R.FILE_NAME_RE.test('../' + 'a'.repeat(32) + '.pdf'));
  assert.strictEqual(R.fmtSize(500), '1 KB');
  assert.strictEqual(R.fmtSize(2 * 1048576), '2.0 MB');
});

test('request types and categories follow the finance list', () => {
  assert.deepStrictEqual(R.TYPES, ['Budget Request', 'Payment Request']);
  assert.strictEqual(R.CATEGORIES.length, 8);
  assert.ok(R.CATEGORIES.includes('Allowances & Miscellaneous') && R.CATEGORIES.includes('Equipments'));
  assert.ok(R.parseRequestForm({ ...good, request_type: 'Cash Advance' }).errors.length > 0);     // old types are refused
  assert.deepStrictEqual(R.parseRequestForm({ ...good, category: 'Freight & Warehousing' }).errors, []);
});

test('a General Manager can open every request; other roles only their own', () => {
  const r = { requester_id: 1, approver_id: 7 };
  assert.ok(R.canView({ id: 4, role: 'GM' }, r));
  assert.ok(!R.canView({ id: 8, role: 'AM' }, r));
});

test('AG groups: the second approval is only for a General Manager of the requester\'s group', () => {
  const r = { status: 'PENDING_GM', approver_id: 7, requester_id: 1, requester_ag: 3 };
  assert.deepStrictEqual(R.actionsFor({ id: 4, role: 'GM', ag: 3 }, r), ['approve', 'return']);
  assert.deepStrictEqual(R.actionsFor({ id: 5, role: 'GM', ag: 4 }, r), []);          // another group
  assert.deepStrictEqual(R.actionsFor({ id: 6, role: 'GM', ag: null }, r), []);       // no group assigned
  assert.ok(R.needsMyAction({ id: 4, role: 'GM', ag: 3 }, r));
  assert.ok(!R.needsMyAction({ id: 5, role: 'GM', ag: 4 }, r));
  // an old request from someone with no group stays open to any General Manager
  assert.deepStrictEqual(R.actionsFor({ id: 5, role: 'GM', ag: 4 }, { ...r, requester_ag: null }), ['approve', 'return']);
  assert.ok(R.inGroup({ ag: 3 }, 3) && !R.inGroup({ ag: 3 }, 4) && R.inGroup({ ag: 3 }, null));
});

test('liquidation: the balance decides what happens next', () => {
  assert.strictEqual(R.settleStatus(0), 'LIQUIDATED');            // nothing left: done
  assert.strictEqual(R.settleStatus(-5000), 'PENDING_TOPUP');     // overspent: Finance -> Admin -> Requester
  assert.strictEqual(R.settleStatus(5000), 'PENDING_RETURN');     // unspent: Finance -> Requester -> Finance
});

test('liquidation: who acts in each settling step', () => {
  const r = (status) => ({ status, approver_id: 7, requester_id: 1 });
  assert.deepStrictEqual(R.actionsFor({ id: 5, role: 'ADMIN' }, r('PENDING_TOPUP')), ['topup']);
  assert.deepStrictEqual(R.actionsFor({ id: 9, role: 'FIN' }, r('PENDING_TOPUP')), []);
  assert.deepStrictEqual(R.actionsFor({ id: 1, role: 'AE' }, r('PENDING_RECEIPT')), ['receive']);
  assert.deepStrictEqual(R.actionsFor({ id: 2, role: 'AE' }, r('PENDING_RECEIPT')), []);        // only the requester
  assert.deepStrictEqual(R.actionsFor({ id: 1, role: 'AE' }, r('PENDING_RETURN')), ['giveback']);
  assert.deepStrictEqual(R.actionsFor({ id: 5, role: 'ADMIN' }, r('PENDING_CONFIRM')), ['confirm']);      // under: the Admin confirms the returned money
  assert.deepStrictEqual(R.actionsFor({ id: 9, role: 'FIN' }, r('PENDING_CONFIRM')), []);
  assert.deepStrictEqual(R.actionsFor({ id: 1, role: 'AE' }, r('PENDING_CONFIRM')), []);
  assert.ok(R.needsMyAction({ id: 1, role: 'AE' }, r('PENDING_RETURN')));                      // shows in the requester's bell
  assert.ok(!R.needsMyAction({ id: 1, role: 'AE' }, r('LIQUIDATED')));
});

test('settling requests still count as released and are still open', () => {
  const rows = [{ status: 'PENDING_TOPUP', total: '100.00', actions: [] }, { status: 'PENDING_RETURN', total: '50.00', actions: [] }, { status: 'LIQUIDATED', total: '10.00', actions: [] }];
  assert.deepStrictEqual(R.dashboardStats(rows), { needs: 0, inProgress: 2, released: 3, releasedTotal: 160 });
  assert.strictEqual(R.cardRows('admin', [{ status: 'PENDING_CONFIRM' }]).rows.length, 1);     // the AE's Admin counter (returned money)
  assert.strictEqual(R.cardRows('admin', [{ status: 'PENDING_TOPUP' }]).rows.length, 1);        // ...and the Admin counter
  assert.strictEqual(R.statusClass('LIQUIDATED'), 'ok');
  assert.strictEqual(R.statusClass('PENDING_RETURN'), 'hot');
});

test('reimbursement: the Admin pays the difference when spending went over', () => {
  assert.strictEqual(R.settleStatus(-100), 'PENDING_TOPUP');
  assert.deepStrictEqual(R.actionsFor({ id: 5, role: 'ADMIN' }, { status: 'PENDING_TOPUP', requester_id: 1, approver_id: 2 }), ['topup']);
  assert.strictEqual(R.STATUS.PENDING_TOPUP, 'Pending reimbursement');
});

test('roles and approval route: AE types pick an AM; AM -> GM; GM -> Finance', () => {
  ['AE', 'LOG', 'PUR', 'PS', 'BL'].forEach((role) => {
    assert.ok(R.AE_LIKE_ROLES.includes(role) && R.REQUESTER_ROLES.includes(role));
    assert.strictEqual(R.firstStatus(role), 'PENDING_APPROVAL');          // same as an AE: no AE review step any more
  });
  assert.strictEqual(R.firstStatus('AM'), 'PENDING_GM');
  assert.strictEqual(R.firstStatus('GM'), 'PENDING_FINANCE');
  assert.strictEqual(R.afterFirstLevel('AM'), 'PENDING_GM');
  assert.strictEqual(R.afterFirstLevel('GM'), 'PENDING_FINANCE');
  assert.strictEqual(R.routeText({ requester_id: 1, approver_id: 7, approver_role: 'AM', requester_role: 'PS' }), 'Account Manager, General Manager, Finance, Admin');
  assert.strictEqual(R.routeText({ requester_id: 2, approver_id: null, requester_role: 'AM' }), 'General Manager, Finance, Admin');
  assert.strictEqual(R.routeText({ requester_id: 3, approver_id: null, requester_role: 'GM' }), 'Finance, Admin');
  // An AM's own request: any GM of the same AG approves it, never the AM
  const am = { status: 'PENDING_GM', requester_id: 2, approver_id: null, requester_role: 'AM', requester_ag: 3 };
  assert.deepStrictEqual(R.actionsFor({ id: 4, role: 'GM', ag: 3 }, am), ['approve', 'return']);
  assert.deepStrictEqual(R.actionsFor({ id: 5, role: 'GM', ag: 4 }, am), []);
  assert.deepStrictEqual(R.actionsFor({ id: 2, role: 'AM', ag: 3 }, am), []);
  // A GM's own request waits for Finance
  assert.deepStrictEqual(R.actionsFor({ id: 9, role: 'FIN' }, { status: 'PENDING_FINANCE', requester_id: 3, approver_id: null, requester_role: 'GM' }), ['approve', 'return']);
  assert.ok(!R.STATUS.PENDING_AE && !R.PENDING.includes('PENDING_AE'));
});

test('a first-level approver is required for AE types only, and the activity date always', () => {
  assert.deepStrictEqual(R.parseRequestForm(good).errors, []);
  assert.strictEqual(R.parseRequestForm(good).activityDate, '2026-12-20');
  assert.ok(R.parseRequestForm({ ...good, approver_id: '' }).errors.includes('Select a first-level approver.'));
  const mgr = R.parseRequestForm({ ...good, approver_id: '' }, { needsApprover: false });
  assert.deepStrictEqual(mgr.errors, []);
  assert.strictEqual(mgr.approverId, null);
  assert.ok(R.parseRequestForm({ ...good, activity_date: '' }).errors.includes('Enter the activity date.'));
  assert.ok(R.parseRequestForm({ ...good, activity_date: '2026-02-30' }).errors.includes('Enter the activity date.'));
  assert.strictEqual(R.parseDate('2025-01-05'), '2025-01-05');          // past dates are fine
  assert.strictEqual(R.parseDate('05/01/2025'), null);
});

test('liquidation by the requester: submit, AM approves (may edit), Finance confirms', () => {
  const ae = { requester_id: 1, approver_id: 7, approver_role: 'AM', requester_role: 'AE', requester_ag: 3 };
  assert.deepStrictEqual(R.actionsFor({ id: 1, role: 'AE' }, { ...ae, status: 'RELEASED' }), ['submitliq']);
  assert.deepStrictEqual(R.actionsFor({ id: 9, role: 'FIN' }, { ...ae, status: 'RELEASED' }), []);       // Finance no longer enters the amount
  assert.strictEqual(R.afterAmountSubmit(ae), 'PENDING_AMOUNT_REVIEW');
  assert.deepStrictEqual(R.actionsFor({ id: 7, role: 'AM' }, { ...ae, status: 'PENDING_AMOUNT_REVIEW' }), ['amountok', 'amountback']);
  assert.deepStrictEqual(R.actionsFor({ id: 8, role: 'AM' }, { ...ae, status: 'PENDING_AMOUNT_REVIEW' }), []);   // only the request's AM
  assert.deepStrictEqual(R.actionsFor({ id: 4, role: 'GM', ag: 3 }, { ...ae, status: 'PENDING_AMOUNT_REVIEW' }), []);
  assert.deepStrictEqual(R.actionsFor({ id: 9, role: 'FIN' }, { ...ae, status: 'PENDING_LIQ_REVIEW' }), ['liquidate', 'sendback']);
  // AM requester: a GM of the same AG approves the amount
  const am = { requester_id: 2, approver_id: null, requester_role: 'AM', requester_ag: 3, status: 'PENDING_AMOUNT_REVIEW' };
  assert.strictEqual(R.amountRoute(am), 'gm');
  assert.deepStrictEqual(R.actionsFor({ id: 4, role: 'GM', ag: 3 }, am), ['amountok', 'amountback']);
  assert.deepStrictEqual(R.actionsFor({ id: 5, role: 'GM', ag: 5 }, am), []);
  // GM requester: straight to Finance
  const gm = { requester_id: 3, approver_id: null, requester_role: 'GM', requester_ag: 3 };
  assert.strictEqual(R.afterAmountSubmit(gm), 'PENDING_LIQ_REVIEW');
  assert.deepStrictEqual(R.actionsFor({ id: 4, role: 'GM', ag: 3 }, { ...gm, status: 'PENDING_AMOUNT_REVIEW' }), []);
  // equal / over / under
  assert.strictEqual(R.settleStatus(0), 'LIQUIDATED');
  assert.strictEqual(R.settleStatus(-100), 'PENDING_TOPUP');
  assert.strictEqual(R.settleStatus(100), 'PENDING_RETURN');
});

test('the bell shows whoever has to act, the requester included', () => {
  const r = (status) => ({ status, requester_id: 1, approver_id: 7, approver_role: 'AM', requester_role: 'AE', requester_ag: 3 });
  assert.ok(R.needsMyAction({ id: 1, role: 'AE' }, r('RELEASED')));                      // waiting to submit an amount
  assert.ok(R.needsMyAction({ id: 7, role: 'AM' }, r('PENDING_AMOUNT_REVIEW')));
  assert.ok(R.needsMyAction({ id: 9, role: 'FIN' }, r('PENDING_LIQ_REVIEW')));
  assert.ok(R.needsMyAction({ id: 5, role: 'ADMIN' }, r('PENDING_TOPUP')));
  assert.ok(R.needsMyAction({ id: 1, role: 'AE' }, r('PENDING_RECEIPT')));
  assert.ok(R.needsMyAction({ id: 1, role: 'AE' }, r('PENDING_RETURN')));
  assert.ok(R.needsMyAction({ id: 5, role: 'ADMIN' }, r('PENDING_CONFIRM')));
  assert.ok(!R.needsMyAction({ id: 9, role: 'FIN' }, r('PENDING_CONFIRM')));
  assert.ok(!R.needsMyAction({ id: 1, role: 'AE' }, r('CLOSED')));
  assert.ok(!R.needsMyAction({ id: 9, role: 'FIN' }, r('CLOSED')));
  assert.strictEqual(R.todoText('RELEASED'), 'Submit the amount spent and the liquidation topsheet');
  assert.strictEqual(R.todoText('PENDING_AMOUNT_REVIEW'), 'Check and approve the amount spent');
});

test('AE dashboard counters include the new steps', () => {
  const rows = ['PENDING_APPROVAL', 'PENDING_GM', 'PENDING_AMOUNT_REVIEW', 'PENDING_FINANCE', 'PENDING_LIQ_REVIEW', 'PENDING_RELEASE', 'PENDING_TOPUP', 'RELEASED', 'PENDING_RETURN', 'LIQUIDATED', 'CLOSED', 'RETURNED']
    .map((status) => ({ status, actions: [] }));
  const n = (k) => R.cardRows(k, rows).rows.length;
  assert.deepStrictEqual([n('pending'), n('amgm'), n('finance'), n('admin'), n('you')], [9, 3, 2, 2, 3]);
  assert.strictEqual(R.cardRows('admin', [{ status: 'PENDING_CONFIRM' }]).rows.length, 1);
  assert.strictEqual(R.cardRows('nope', rows), null);
  assert.deepStrictEqual(R.stageCounts([{ status: 'PENDING_APPROVAL' }, { status: 'PENDING_FINANCE' }]).map((s) => s.count), [1, 0, 1, 0]);
});

test('₱50,000 limit counts released budgets whose amount is not yet confirmed; closed ones do not count', () => {
  const rows = [
    { requester_id: 1, status: 'RELEASED', total: '20000.00' },
    { requester_id: 1, status: 'PENDING_AMOUNT_REVIEW', total: '10000.00' },
    { requester_id: 1, status: 'PENDING_LIQ_REVIEW', total: '20000.00' },
    { requester_id: 1, status: 'CLOSED', total: '90000.00' },
    { requester_id: 1, status: 'LIQUIDATED', total: '90000.00' },
    { requester_id: 2, status: 'RELEASED', total: '90000.00' },
  ];
  assert.strictEqual(R.outstandingCents(rows, 1), 5000000);
  assert.ok(R.overLimit(5000000) && !R.overLimit(4999999));
  assert.ok(R.DONE.includes('CLOSED') && !R.OPEN.includes('CLOSED'));
});

test('aging: 30 days from the later of release and activity date, warning from day 15, stops once an amount is submitted', () => {
  const from = Date.UTC(2026, 11, 1, 2, 0, 0);
  const r = { status: 'RELEASED', aging_from: new Date(from) };
  const day = 24 * 60 * 60 * 1000;
  assert.deepStrictEqual([R.agingOf(r, from).day, R.agingOf(r, from).daysLeft, R.agingOf(r, from).warned], [1, 30, false]);
  assert.strictEqual(R.agingOf(r, from + 14 * day + 1).warned, false);
  assert.strictEqual(R.agingOf(r, from + 15 * day).warned, true);
  assert.strictEqual(R.agingOf(r, from + 29.5 * day).daysLeft, 1);
  assert.strictEqual(R.agingOf(r, from + 30 * day).daysLeft, 0);
  assert.strictEqual(R.agingOf({ ...r, liq_submitted_at: new Date(from) }, from), null);   // amount submitted (even if sent back later)
  assert.strictEqual(R.agingOf({ ...r, status: 'PENDING_AMOUNT_REVIEW' }, from), null);
  assert.strictEqual(R.whereIs({ status: 'CLOSED' }, {}, 1), 'Closed: no amount was submitted within 30 days');
  assert.deepStrictEqual(R.actionsFor({ id: 1, role: 'AE' }, { status: 'CLOSED', requester_id: 1 }), []);   // read-only for everyone
  assert.deepStrictEqual(R.actionsFor({ id: 5, role: 'ADMIN' }, { status: 'CLOSED', requester_id: 1 }), []);
});

test('Budget Balance: released amounts come off at release, then the approved amount replaces them', () => {
  assert.strictEqual(R.budgetUsed({ status: 'PENDING_FINANCE', total: '5000.00' }), 0);                 // not released yet
  assert.strictEqual(R.budgetUsed({ status: 'RELEASED', total: '5000.00' }), 5000);                     // released: full amount
  assert.strictEqual(R.budgetUsed({ status: 'PENDING_LIQ_REVIEW', total: '5000.00', liq_approved_amount: '4000.00' }), 4000);   // under adds back
  assert.strictEqual(R.budgetUsed({ status: 'PENDING_TOPUP', total: '5000.00', liq_approved_amount: '6000.00' }), 6000);        // over takes more
  assert.strictEqual(R.budgetUsed({ status: 'CLOSED', total: '5000.00' }), 5000);                       // closed: the released money stays used

  assert.strictEqual(R.budgetBalance('20000.00', '15000.00'), 5000);
  assert.strictEqual(R.budgetBalance('20000.00', 0), 20000);
  assert.strictEqual(R.budgetBalance('1000.00', '1500.50'), -500.5);     // only shown, never blocks
  assert.strictEqual(R.budgetBalance(null, '15000.00'), null);          // not set yet
});

test('progress bar follows each route', () => {
  const ae = { requester_id: 1, approver_id: 7, approver_role: 'AM', requester_role: 'AE' };
  assert.deepStrictEqual(R.progressOf({ ...ae, status: 'PENDING_APPROVAL' }), { steps: ['AM', 'GM', 'Finance', 'Release', 'Amount', 'Amount review', 'Finance check'], now: 0 });
  assert.strictEqual(R.progressOf({ ...ae, status: 'PENDING_AMOUNT_REVIEW' }).now, 5);
  assert.deepStrictEqual(R.progressOf({ requester_id: 3, approver_id: null, requester_role: 'GM', status: 'RELEASED' }).steps, ['Finance', 'Release', 'Amount', 'Finance check']);
  assert.deepStrictEqual(R.progressOf({ ...ae, status: 'CLOSED' }), { steps: ['AM', 'GM', 'Finance', 'Release', 'Closed'], now: 4 });
  assert.strictEqual(R.statusClass('CLOSED'), 'no closed');
  assert.strictEqual(R.STATUS.CLOSED, 'Closed');
});

test('JO No. accepts hyphens between numbers', () => {
  assert.strictEqual(R.normalizeJo('2026-3001'), '2026-3001');
  assert.strictEqual(R.normalizeJo(' 2026-3001-2 '), '2026-3001-2');
  assert.strictEqual(R.normalizeJo('JB 2026-3001'), '2026-3001');
  assert.strictEqual(R.normalizeJo('2026--3001'), null);
  assert.strictEqual(R.normalizeJo('2026-'), null);
  assert.strictEqual(R.normalizeJo('20A6-3001'), null);
  assert.strictEqual(R.refNo({ id: 9, ref_no: 'JV 2026-3001-01' }), 'JV 2026-3001-01');   // older JV Nos. are kept as they are
});

test('liquidation days count Philippine calendar days from request to Finance confirmation', () => {
  assert.strictEqual(R.liquidationDays('2026-12-10T01:00:00Z', '2026-12-15T02:00:00Z'), 5);     // Dec 10 -> Dec 15
  assert.strictEqual(R.liquidationDays('2026-12-09T17:00:00Z', '2026-12-15T02:00:00Z'), 5);     // 1 AM Dec 10 in Manila
  assert.strictEqual(R.liquidationDays('2026-12-10T01:00:00Z', '2026-12-10T09:00:00Z'), 0);
  assert.strictEqual(R.average([5, 6]), 5.5);
  assert.strictEqual(R.average([]), null);
});

test('Web Admin: steps a request can be moved back to follow its own route', () => {
  const ae = { requester_id: 1, requester_role: 'AE', approver_id: 2, approver_role: 'AM' };
  assert.deepStrictEqual(R.flowSteps(ae).slice(0, 7), ['PENDING_APPROVAL', 'PENDING_GM', 'PENDING_FINANCE', 'PENDING_RELEASE', 'RELEASED', 'PENDING_AMOUNT_REVIEW', 'PENDING_LIQ_REVIEW']);
  assert.deepStrictEqual(R.earlierSteps({ ...ae, status: 'PENDING_FINANCE' }), ['PENDING_APPROVAL', 'PENDING_GM']);
  assert.deepStrictEqual(R.earlierSteps({ ...ae, status: 'PENDING_APPROVAL' }), []);          // first step: nothing earlier
  assert.deepStrictEqual(R.earlierSteps({ ...ae, status: 'RETURNED' }), []);                  // with the requester
  assert.deepStrictEqual(R.earlierSteps({ ...ae, status: 'CLOSED' }), []);                    // read-only
  const gm = { requester_id: 1, requester_role: 'GM', approver_id: null };                    // GM: straight to Finance, no amount review
  assert.deepStrictEqual(R.earlierSteps({ ...gm, status: 'PENDING_LIQ_REVIEW' }), ['PENDING_FINANCE', 'PENDING_RELEASE', 'RELEASED']);
  const am = { requester_id: 1, requester_role: 'AM', approver_id: null };                    // AM: any GM approves first
  assert.deepStrictEqual(R.earlierSteps({ ...am, status: 'PENDING_FINANCE' }), ['PENDING_GM']);
  // Settling: over-spend goes through the reimbursement, under-spend through the returned money.
  assert.ok(R.earlierSteps({ ...ae, status: 'PENDING_RECEIPT', balance: -100 }).includes('PENDING_TOPUP'));
  assert.ok(R.earlierSteps({ ...ae, status: 'PENDING_CONFIRM', balance: 100 }).includes('PENDING_RETURN'));
  assert.ok(R.earlierSteps({ ...ae, status: 'LIQUIDATED', balance: 0 }).includes('PENDING_LIQ_REVIEW'));
});

test('Web Admin: moving back clears what was done after that step', () => {
  const has = (to, col) => R.clearForStep(to).some((c) => c.startsWith(col + ' '));
  assert.ok(has('PENDING_FINANCE', 'aging_from') && has('PENDING_FINANCE', 'liq_submitted_amount') && has('PENDING_FINANCE', 'balance'));
  assert.ok(!has('RELEASED', 'liq_submitted_amount') && has('RELEASED', 'liq_approved_amount'));   // the requester's amount stays to correct
  assert.ok(!has('PENDING_LIQ_REVIEW', 'liq_approved_amount') && has('PENDING_LIQ_REVIEW', 'liquidated_amount'));
  assert.deepStrictEqual(R.clearForStep('PENDING_TOPUP'), []);                                         // settling steps keep the amounts
});
