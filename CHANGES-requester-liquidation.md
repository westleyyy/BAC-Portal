# Requester liquidation, Budget Balance and aging (December 2026)

## v3 update (15 December)
- **Salary reduction count.** For each requester, this is the number of their requests that were Closed because no amount spent was submitted within 30 days. It shows as a warning on the requester's dashboard, and the Liquidation days tab lists it per requester with the released amount of those requests. No peso deduction is worked out.
- **New tab: Liquidation days** (menu, for every requester, Finance and Admin). Table: Ref No. | Request Date | Activity Date | Liquidated date (Finance) | Day of liquidation. The days are Philippine calendar days from the request date to the day Finance confirmed the amount spent (Dec 10 → Dec 15 = 5 days), with the average. Requesters see their own. Finance, Admin and GMs see everyone plus a By requester summary (liquidated count, average days, salary reduction count). A GM can switch to Mine.
- **JO No. accepts hyphens**, for example `2026-3001` (numbers joined by single hyphens, 30 characters max). Its JV Nos. read `JV 2026-3001-01`.
- No database change: the migration is the same as v1.

## v2 follow-up (Olsen's changes, 15 December)
- **Over and under both go to the Admin.** Over: the Admin releases the reimbursement, then the requester confirms receiving it. Under: the requester returns the unspent money to the **Admin**, and the Admin confirms receiving it. Finance no longer handles returned money. Requests already waiting for a confirmation of returned money move to the Admin.
- **Budget Balance = Total Budget Amount − what each request uses.** A request uses its full amount from the moment the budget is **released**. Once the amount spent is approved, that amount replaces it: an under-spend adds back and an over-spend takes more. A Closed request keeps its released amount. The Projects column is now **Used**.
- **JV Nos. are fixed.** A JV No. identifies the request and never changes, even when the Web Admin renames its JO No. (the requests move to the new JO No.). A new request never reuses a JV No. that already exists.
- **First-level approver:** AE, Logistics, Purchasing, Project Supervisor and Base Leader again choose an **Account Manager or General Manager** of their AG. After an AM the request goes to a GM. After a GM it goes straight to Finance, and that GM also approves the amount spent.
- **Web Admin:** the help text on the Projects and Users pages is removed. Projects works like Requests: a search bar (JO No. or project name, filters as you type), the list, and a **+ JO No.** button that opens its own **JO No.** page for adding one.
- No database change beyond v1: `npm run migrate` (or the SQL file) is the same.

Built on `ba-portal-complete-v2` (all earlier updates). Olsen's 19 answers: all recommended options.

## Upgrade an existing install (Windows PowerShell)
Run these in the `ba-portal` folder. Stop the app first.

```powershell
# 1. Back up the database and uploads (creates a folder beside ba-portal)
npm run backup

# 2. Copy the new files over the old ones (keep your .env and uploads folder), then:
npm install

# 3. Update the database (safe to run again)
npm run migrate

# 4. Start the app again (it must keep running for the hourly aging check)
pm2 restart ba-portal      # or the name you gave it; first time: pm2 start server.js --name ba-portal
pm2 save
```

No pm2 on that PC? Run `npm install -g pm2` once, or start it with `npm start` and leave the window open.
Prefer SQL? Instead of step 3, run `migrations/2026-12-requester-liquidation.sql` in MySQL Workbench / phpMyAdmin (after `2026-12-approvals-liquidation.sql`, which an install of the approvals update already has).
Nothing new is needed in `.env`. `LIQUIDATION_DAYS` is no longer used.

## What changed
1. **Roles and route.** Logistics, Purchasing, Project Supervisor and Base Leader work exactly like an AE (their names are kept). The AE review step and the AE "Pending approvals" list are gone. A requester picks an Account Manager or General Manager of their AG (v2). Route: AM → GM (same AG) → Finance → Admin releases, or GM → Finance → Admin. An AM's own request goes to any GM of the same AG, then Finance, then Admin. A GM's request goes straight to Finance.
2. **Liquidation by the requester** (replaces the assigned liquidator and Finance entering the amount):
   1. After release the requester enters the amount spent, attaches receipts and presses **Submit amount**.
   2. The request's AM checks it, can edit the amount, and approves it, or returns it with remarks. For an AM requester a GM of the same AG does this. A GM requester skips it.
   3. Finance confirms (no editing) or returns it to the AM (to the requester for a GM). The amount is compared with the released budget: **Equal** = Liquidated. **Over** = Admin releases the reimbursement, then the requester confirms receiving it. **Under** = the requester returns the unspent money, then Finance confirms receiving it.
3. **Web Admin › Projects.** Each JO has a **Total Budget Amount** (optional, after the AG No.). The list shows Liquidated and **Budget Balance = Total Budget Amount − liquidated amounts**. A request's amount counts once the AM approves it, as the AM edited it (the GM for an AM requester, Finance for a GM requester). If Finance returns the amount, it stops counting until it is approved again. Nothing is blocked; a negative balance just shows in pink. A JO with no total shows "Not set". Editing the JO No. still renames reference numbers (`JV 3000-01` → `JV 3001-01`), and a JO No. in use can't be reused.
4. **Activity date and aging.** The form has a required **Activity date** below the first-level approver (any date, editable on resubmit). A released request with no amount submitted is aged 30 days from the release, or from the activity date if that is later. On day 15 the requester gets a warning in the bell and by e-mail (once). On day 30 it becomes **Closed**: visible, read-only, cannot be reopened, JO budget untouched. Finance is told (bell and e-mail) to settle the money outside the portal. Once an amount was submitted the request never closes, even if it is returned for corrections. The check runs inside the app every hour (`lib/aging.js`). The old 7-day reminder is removed. Reports shows the requests from day 15 on with days left.
5. **Live clock.** Philippine date and time under the logo, updating every second.
6. **Everywhere else.** New status chips (Released: amount to submit, Amount for AM/GM review, Amount for Finance confirmation, Closed...). The progress bar shows each route's steps. The bell counts whoever has to act, including the requester waiting to submit an amount. The AE dashboard has a fifth counter, **Waiting for you**, and the AM/GM and Finance counters include the amount steps. The ₱50,000 limit stays: it counts Released requests and amounts still being reviewed; Closed ones don't count. The Liquidation tab is split into Waiting for the amount spent (with aging), Amount being reviewed, Balance being settled, Completed and Closed. The CSV adds Amount submitted, Amount approved and Activity date.

## What the migration does to existing data
- Adds statuses `PENDING_AMOUNT_REVIEW` and `CLOSED`, and removes `PENDING_AE`. Requests waiting for an AE review move to their AM, with a line in their history.
- `approver_id` and `request_history.actor_id` may be empty (AM/GM requests; "System" closes).
- New columns: `requests.activity_date`, `liq_approved_amount`, `liq_approved_at`, `aging_from`, `aging_warned`, and `projects.total_budget`. Existing requests have no activity date ("-").
- Every request's liquidator becomes its requester.
- Liquidated and settling requests count in the Budget Balance at their final amount. Amounts waiting for Finance count as if the AM approved them; Finance can still confirm them or return them to the AM.
- Requests already **Released** get a fresh 30 days from the upgrade day.

## Files
Changed: `lib/requests.js`, `lib/inbox.js`, `routes/requests.js`, `routes/admin.js`, `server.js`, `schema.sql`, `scripts/migrate-webadmin.js`, `views/request-form.ejs`, `views/request-detail.ejs`, `views/dashboard.ejs`, `views/liquidation.ejs`, `views/reports.ejs`, `views/admin-projects.ejs`, `views/admin-users.ejs`, `views/partials/topbar.ejs`, `views/partials/progress.ejs`, `public/js/liquidate.js`, `public/css/style.css`, `test/requests.test.js`, `.env.example`, `README.md`.
New: `lib/aging.js`, `public/js/clock.js`, `migrations/2026-12-requester-liquidation.sql`, this file. Removed: `lib/reminders.js`.

## Tested
- 37 unit tests pass (`npm test`).
- `npm run migrate` ran twice on a database from complete-v2 with requests in every old status, and the SQL files ran twice on a second copy. Both copies ended up identical, with the same columns as a fresh `schema.sql` (MariaDB 10.11).
- An end-to-end run on the real app covered every route: PS/AE → AM → GM → Finance → Admin, AM → GM, GM → Finance, a GM of another AG refused, Submit amount, AM edit and return, Finance return to the AM, the equal / over / under outcomes, Budget Balance with JO rename and duplicate refusal, the day-15 warning sent once, the day-30 close, a returned amount never closing, and migrated requests continuing. Every page loaded for every role with the clock.
