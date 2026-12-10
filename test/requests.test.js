const test = require('node:test');
const assert = require('node:assert');
const R = require('../lib/requests');
const { sniffImage } = require('../lib/imagetype');

const good = { request_type: 'Budget Request', jo_no: 'JO-2201', approver_id: '7', purpose: 'Booth materials',
  category: 'Materials & Supplies', particular: 'Banner', qty: '2', unit_cost: '1,250.50', acc_no: '', acc_name: '', designation: '', photo_keep: '' };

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
    acc_no: ['', ''], acc_name: ['', ''], designation: ['', ''], photo_keep: ['', ''] });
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

test('photo_keep only accepts our own file names', () => {
  const p = R.parseRequestForm({ ...good, photo_keep: '../../etc/passwd' });
  assert.strictEqual(p.rows[0].photo_keep, '');
  const name = 'a'.repeat(32) + '.png';
  assert.strictEqual(R.parseRequestForm({ ...good, photo_keep: name }).rows[0].photo_keep, name);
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
  assert.strictEqual(R.refNo(4), 'BR-004');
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
  assert.deepStrictEqual(R.stageCounts(rows).map((s) => s.count), [2, 0, 1, 0]);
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

test('an Account Manager approval also goes through a General Manager', () => {
  assert.strictEqual(R.afterFirstLevel('AM'), 'PENDING_GM');
  assert.strictEqual(R.afterFirstLevel('GM'), 'PENDING_FINANCE');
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
