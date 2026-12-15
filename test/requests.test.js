const test = require('node:test');
const assert = require('node:assert');
const R = require('../lib/requests');
const { sniffImage } = require('../lib/imagetype');

const good = { request_type: 'Budget Request', project_id: '3', approver_id: '7', purpose: 'Booth materials',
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
  assert.strictEqual(R.makeRef('3000', 1), 'JV 3000-01');      // the reference number keeps JB
  assert.strictEqual(R.makeRef('3000', 12), 'JV 3000-12');
  assert.strictEqual(R.refNo({ id: 4, ref_no: 'JB 3000-02' }), 'JB 3000-02');
  assert.strictEqual(R.refNo({ id: 4, ref_no: null }), 'JV-004');
});

test('liquidate: the liquidator submits after release, then Finance confirms', () => {
  const r = (status, extra) => ({ status, approver_id: 7, requester_id: 1, ...extra });
  assert.deepStrictEqual(R.actionsFor({ id: 1, role: 'AE' }, r('RELEASED')), ['submitliq']);                 // no liquidator picked: the requester
  assert.deepStrictEqual(R.actionsFor({ id: 1, role: 'AE' }, r('RELEASED', { liquidator_id: 3 })), []);    // someone else was picked
  assert.deepStrictEqual(R.actionsFor({ id: 3, role: 'LOG' }, r('RELEASED', { liquidator_id: 3 })), ['submitliq']);
  assert.deepStrictEqual(R.actionsFor({ id: 9, role: 'FIN' }, r('RELEASED')), []);                          // Finance waits for the submission
  assert.deepStrictEqual(R.actionsFor({ id: 9, role: 'FIN' }, r('PENDING_LIQ_REVIEW')), ['liquidate', 'sendback']);
  assert.deepStrictEqual(R.actionsFor({ id: 9, role: 'FIN' }, r('PENDING_RELEASE')), []);
  assert.deepStrictEqual(R.actionsFor({ id: 5, role: 'ADMIN' }, r('RELEASED')), []);
  assert.deepStrictEqual(R.actionsFor({ id: 9, role: 'FIN' }, r('LIQUIDATED')), []);
  assert.ok(R.canView({ id: 3, role: 'LOG' }, r('RELEASED', { liquidator_id: 3 })));
});

test('dashboard cards count the right requests', () => {
  const rows = [
    { status: 'PENDING_APPROVAL', actions: [] }, { status: 'PENDING_GM', actions: [] }, { status: 'PENDING_FINANCE', actions: ['approve'] },
    { status: 'PENDING_RELEASE', actions: [] }, { status: 'RELEASED', actions: ['liquidate'] }, { status: 'LIQUIDATED', actions: [] }, { status: 'RETURNED', actions: [] },
  ];
  const n = (k) => R.cardRows(k, rows).rows.length;
  assert.deepStrictEqual([n('pending'), n('amgm'), n('finance'), n('admin')], [4, 2, 1, 1]);
  assert.deepStrictEqual([n('needs'), n('progress'), n('released'), n('budget')], [2, 4, 2, 2]);
  assert.strictEqual(R.cardRows('nope', rows), null);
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
  assert.deepStrictEqual(R.dashboardStats(rows), { needs: 1, inProgress: 1, released: 1, releasedTotal: 3500 });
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

test('pending stages are counted and described in plain words', () => {
  const rows = [{ status: 'PENDING_APPROVAL' }, { status: 'PENDING_APPROVAL' }, { status: 'PENDING_FINANCE' }, { status: 'RELEASED' }, { status: 'RETURNED' }];
  assert.deepStrictEqual(R.stageCounts(rows).map((s) => s.count), [0, 2, 0, 1, 0]);
  const roles = { AM: 'Account Manager', GM: 'General Manager' };
  const r = { status: 'PENDING_APPROVAL', approver_id: 7, approver_name: 'Juan', approver_role: 'AM' };
  assert.strictEqual(R.whereIs(r, roles, 1), 'First-level approval: Juan (Account Manager)');
  assert.strictEqual(R.whereIs({ ...r, approver_id: 1, approver_role: 'GM' }, roles, 1), 'First-level approval: you, as General Manager');
  assert.strictEqual(R.whereIs({ status: 'PENDING_FINANCE' }, roles, 1), 'Finance review');
  assert.strictEqual(R.whereIs({ status: 'PENDING_RELEASE' }, roles, 1), 'Admin to release the budget');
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

test('every Account Manager approval goes through a General Manager, whatever the amount', () => {
  assert.strictEqual(R.GM_ONLY_FROM_LIMIT, false);
  assert.strictEqual(R.afterFirstLevel('AM', 5000000), 'PENDING_GM');
  assert.strictEqual(R.afterFirstLevel('AM', 4999999), 'PENDING_GM');
  assert.strictEqual(R.afterFirstLevel('AM', 100), 'PENDING_GM');
  assert.ok(R.routeText({ approver_role: 'AM', total: 1000 }).includes('General Manager, Finance'));
  assert.strictEqual(R.afterFirstLevel('GM', 9000000), 'PENDING_FINANCE');
  const r = { status: 'PENDING_GM', approver_id: 7, requester_id: 1 };
  assert.deepStrictEqual(R.actionsFor({ id: 4, role: 'GM' }, r), ['approve', 'return']);
  assert.deepStrictEqual(R.actionsFor({ id: 7, role: 'AM' }, r), []);       // the AM already approved
  assert.deepStrictEqual(R.actionsFor({ id: 9, role: 'FIN' }, r), []);      // Finance waits for the GM
  assert.strictEqual(R.whereIs(r, {}, 1), 'General Manager approval');
  assert.ok(R.PENDING.includes('PENDING_GM'));
});

test('a General Manager can open every request; other roles only their own', () => {
  const r = { requester_id: 1, approver_id: 7 };
  assert.ok(R.canView({ id: 4, role: 'GM' }, r));
  assert.ok(!R.canView({ id: 8, role: 'AM' }, r));
});

test('the bell counts what needs the person: approvals, liquidating, releasing, returned requests', () => {
  const r = (status, extra) => ({ status, approver_id: 7, requester_id: 1, ...extra });
  assert.ok(R.needsMyAction({ id: 7, role: 'AM' }, r('PENDING_APPROVAL')));
  assert.ok(!R.needsMyAction({ id: 8, role: 'AM' }, r('PENDING_APPROVAL')));            // chosen approver only
  assert.ok(R.needsMyAction({ id: 4, role: 'GM' }, r('PENDING_GM')));
  assert.ok(R.needsMyAction({ id: 9, role: 'FIN' }, r('PENDING_FINANCE')));
  assert.ok(R.needsMyAction({ id: 9, role: 'FIN' }, r('PENDING_LIQ_REVIEW')));          // confirm the liquidation
  assert.ok(R.needsMyAction({ id: 1, role: 'AE' }, r('RELEASED')));                     // the requester (default liquidator) submits it
  assert.ok(!R.needsMyAction({ id: 9, role: 'FIN' }, r('LIQUIDATED')));                 // done: leaves the bell
  assert.ok(R.needsMyAction({ id: 5, role: 'ADMIN' }, r('PENDING_RELEASE')));
  assert.ok(R.needsMyAction({ id: 1, role: 'AE' }, r('RETURNED')));                     // the requester must edit it
  assert.ok(!R.needsMyAction({ id: 2, role: 'AE' }, r('RETURNED')));                    // someone else's returned request
  assert.ok(!R.needsMyAction({ id: 1, role: 'AE' }, r('PENDING_FINANCE')));             // just waiting: shows as an update, not a task
  assert.strictEqual(R.todoText('RELEASED'), 'Submit the liquidation: amount spent and receipts');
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
  assert.deepStrictEqual(R.actionsFor({ id: 9, role: 'FIN' }, r('PENDING_CONFIRM')), ['confirm']);
  assert.deepStrictEqual(R.actionsFor({ id: 1, role: 'AE' }, r('PENDING_CONFIRM')), []);
  assert.ok(R.needsMyAction({ id: 1, role: 'AE' }, r('PENDING_RETURN')));                      // shows in the requester's bell
  assert.ok(!R.needsMyAction({ id: 1, role: 'AE' }, r('LIQUIDATED')));
});

test('settling requests still count as released and are still open', () => {
  const rows = [{ status: 'PENDING_TOPUP', total: '100.00', actions: [] }, { status: 'PENDING_RETURN', total: '50.00', actions: [] }, { status: 'LIQUIDATED', total: '10.00', actions: [] }];
  assert.deepStrictEqual(R.dashboardStats(rows), { needs: 0, inProgress: 2, released: 3, releasedTotal: 160 });
  assert.strictEqual(R.cardRows('finance', [{ status: 'PENDING_CONFIRM' }]).rows.length, 1);   // the AE's Finance counter
  assert.strictEqual(R.cardRows('admin', [{ status: 'PENDING_TOPUP' }]).rows.length, 1);        // ...and the Admin counter
  assert.strictEqual(R.statusClass('LIQUIDATED'), 'ok');
  assert.strictEqual(R.statusClass('PENDING_RETURN'), 'hot');
});

test('new roles: Logistics and Purchasing follow the AE route, Project Supervisor and Base Leader go to an AE first', () => {
  ['LOG', 'PUR', 'PS', 'BL'].forEach((role) => { assert.ok(R.AE_LIKE_ROLES.includes(role)); assert.ok(R.REQUESTER_ROLES.includes(role)); });
  assert.strictEqual(R.firstStatus('AE'), 'PENDING_APPROVAL');
  assert.strictEqual(R.firstStatus('LOG'), 'PENDING_APPROVAL');
  assert.strictEqual(R.firstStatus('PUR'), 'PENDING_APPROVAL');
  assert.strictEqual(R.firstStatus('PS'), 'PENDING_AE');
  assert.strictEqual(R.firstStatus('BL'), 'PENDING_AE');
  const r = { status: 'PENDING_AE', requester_id: 6, approver_id: 2, ae_reviewer_id: 1 };
  assert.deepStrictEqual(R.actionsFor({ id: 1, role: 'AE' }, r), ['approve', 'return']);
  assert.deepStrictEqual(R.actionsFor({ id: 8, role: 'AE' }, r), []);         // only the AE who was picked
  assert.deepStrictEqual(R.actionsFor({ id: 2, role: 'AM' }, r), []);         // the AM waits for the AE
  assert.ok(R.canView({ id: 1, role: 'AE' }, r));
  assert.ok(R.PENDING.includes('PENDING_AE'));
  assert.strictEqual(R.routeText({ ae_reviewer_id: 1, approver_role: 'AM', total: '60000.00' }), 'Account Executive, Account Manager, General Manager, Finance, Admin');
});

test('₱50,000 limit counts released budgets that are not liquidated yet', () => {
  const rows = [
    { requester_id: 1, status: 'RELEASED', total: '30000.00' },
    { requester_id: 1, status: 'PENDING_LIQ_REVIEW', total: '20000.00' },
    { requester_id: 1, status: 'LIQUIDATED', total: '90000.00' },
    { requester_id: 1, status: 'PENDING_FINANCE', total: '90000.00' },
    { requester_id: 2, status: 'RELEASED', total: '90000.00' },
  ];
  assert.strictEqual(R.outstandingCents(rows, 1), 5000000);
  assert.ok(R.overLimit(5000000));
  assert.ok(!R.overLimit(4999999));
});

test('reimbursement: the Admin pays the difference when spending went over', () => {
  assert.strictEqual(R.settleStatus(-100), 'PENDING_TOPUP');
  assert.deepStrictEqual(R.actionsFor({ id: 5, role: 'ADMIN' }, { status: 'PENDING_TOPUP', requester_id: 1, approver_id: 2 }), ['topup']);
  assert.strictEqual(R.STATUS.PENDING_TOPUP, 'Pending reimbursement');
});
