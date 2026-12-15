# Approvals, liquidation and reimbursement update (December 2026)

Built on the editable-JO project with the JV update (5 files) applied on top.

## Upgrading an existing database
1. Back up the database.
2. Run `npm run migrate` **or** `migrations/2026-12-approvals-liquidation.sql` once. Both are safe to run again.
3. Deploy the new code. Nothing else needs changing in `.env`.

What the upgrade adds: roles `LOG`, `PUR`, `PS`, `BL`; statuses `PENDING_AE` and `PENDING_LIQ_REVIEW`; request columns `ae_reviewer_id`, `liquidator_id`, `liq_submitted_amount`, `liq_submitted_at`; tables `liquidation_receipts` and `jo_history` (the JV update used `jo_history` but nothing created it). JB/BR reference numbers become JV. Existing requests get their requester as liquidator.

## The 7 features
1. **₱50,000 limits.**
   - An AE-type requester (AE, Logistics, Purchasing, Project Supervisor, Base Leader) whose own requests add up to ₱50,000 or more **released but not liquidated** (Released, or liquidation submitted but not yet confirmed by Finance) can't open or submit a new request. The dashboard and Liquidation tab show the running total.
   - A single request of ₱50,000 or more needs a General Manager's approval: when an Account Manager approves it, it goes to a GM before Finance. Under ₱50,000, an AM's approval goes straight to Finance. To go back to "every AM approval goes to a GM", set `GM_ONLY_FROM_LIMIT = false` in `lib/requests.js`.
2. **New roles.** Logistics, Purchasing, Project Supervisor and Base Leader get the same screens as an AE (dashboard, requests, liquidation, reports). The Web Admin sets them and their AG No. on the Users page.
3. **Approval routes.**
   - AE, Logistics, Purchasing: first-level approver (AM or GM) → GM if ₱50,000+ and the first approver was an AM → Finance → Admin releases.
   - Project Supervisor, Base Leader: they pick a **reviewing AE** and a first-level approver on the form. AE → AM or GM → GM if ₱50,000+ after an AM → Finance → Admin.
4. **AE dashboard: Pending approvals.** Lists the Project Supervisor / Base Leader requests sent to that AE, with Approve and Return (with remarks) right on the dashboard. They also show in the bell.
5. **Assigned liquidator.** The request form has a Liquidator field (defaults to the requester). After release, that person submits the amount spent plus receipts (JPG/PNG/WEBP/PDF). Finance checks the receipts and confirms (and can correct the amount), or sends it back with remarks.
6. **Reimbursement.** When the confirmed amount is more than the released budget, the Admin gets a **Reimburse ₱X** button (on the request and in the Liquidation tab). The requester then confirms receiving it. Unspent money still goes back to Finance as before.
7. **Menu and Liquidation tab.** The menu is Dashboard, Requests, Liquidation, Reports, Notifications. Liquidation lists budgets waiting for liquidation, balances being settled, reimbursements to pay (Admin), and completed ones. **Reports** is new: totals by status, by project and by requester, a date filter, and a CSV download.

## Choices made (easy to change)
- GM approval comes **before** Finance for ₱50,000+ requests, same place as today.
- The ₱50,000 outstanding limit applies to the AE-type roles only, not to AM or GM requests.
- Only someone of the requester's own AG group with a requester role (AE, Logistics, Purchasing, Project Supervisor, Base Leader, AM, GM) can be picked as liquidator.
- The unspent balance is still returned and confirmed by the **requester**, not the liquidator.
- Requests already **Released** when you upgrade now wait for the requester to submit the liquidation and receipts; Finance no longer liquidates them directly.

## Files changed
`lib/roles.js`, `lib/requests.js`, `lib/inbox.js`, `routes/requests.js`, `routes/admin.js`, `middleware/security.js`, `views/partials/topbar.ejs`, `views/dashboard.ejs`, `views/request-form.ejs`, `views/request-detail.ejs`, `views/admin-users.ejs`, `public/css/style.css`, `schema.sql`, `scripts/migrate-webadmin.js`, `test/requests.test.js`, `README.md`.
New: `views/liquidation.ejs`, `views/reports.ejs`, `migrations/2026-12-approvals-liquidation.sql`, this file.

## Tested
- 35 unit tests pass (`npm test`).
- The migration ran twice on a copy of the old schema with data, and on a fresh `schema.sql` (MariaDB 10.11 locally; it uses only MySQL 8-compatible SQL).
- An end-to-end run of the app covered every feature above for all roles. Every page loaded for every role without errors.
