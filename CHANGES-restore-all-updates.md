# Restore of all updates (15 December 2026)

This project combines, in one folder:
- the AG groups build (`ba-portal-latest-ag-groups.zip`),
- the approvals and liquidation build with its 7 features (see `CHANGES-approvals-liquidation.md`),
- the UI update, the login update and the features update.

## What each update adds here
**UI update**: progress bar on each request (now also shows AE review, GM for ₱50,000+, and Settlement), whole table rows open the request, tables stack on phones, outlined View details buttons, the "Needs your action" card is highlighted, Save on the Projects page lights up only after a change (`public/js/ui.js`, `views/partials/progress.ejs`).

**Login update**: new two-panel login page, Caps Lock warning, no double submit (`views/login.ejs`, `public/js/login.js`, login styles).

**Features update** (all six are in, checked one by one):
1. **Liquidation reminders**: once a released budget is `LIQUIDATION_DAYS` days (default 7) without liquidation, the requester gets a daily bell reminder, and so does the assigned liquidator when that is someone else. Overdue ones are listed on the Reports page.
2. **Excel export**: Reports > Download CSV (opens in Excel), filtered by date, JO No., AG No. and status. Finance, Admin and GM see every request; other roles see their own.
3. **JO No. change history**: every JO No. rename records who and when; the list is at the bottom of Admin > Projects.
4. **Spending per project**: Reports shows Released, Liquidated, Waiting for liquidation and Unspent for each JO No.
5. **Duplicate warning**: a request shows "Possible duplicate" to approvers, Finance and Admin when another request has the same JO No. and amount within 30 days.
6. **Automatic backups**: while the portal runs it backs up the database and the uploads folder once a day into a `backups` folder beside `ba-portal` (keeps the newest 14). `npm run backup` makes one right away. On Windows it finds mysqldump in XAMPP, WAMP, MySQL or MariaDB folders; otherwise set `MYSQLDUMP` in `.env`. `BACKUP_DAILY=0` turns the daily backup off.

## Merge choices
- **GM approves every request**: an Account Manager's approval always goes to a General Manager before Finance, whatever the amount (`GM_ONLY_FROM_LIMIT = false` in `lib/requests.js`; set it to `true` to send AM approvals under ₱50,000 straight to Finance). The ₱50,000 outstanding limit for AE-type requesters is unchanged.
- The features update had its own Reports page for Finance, Admin and GM only. The approvals build already has a Reports page, so the export filters, overdue list and Spending per project table were moved into that one page instead of having two pages at `/reports`.
- Everything else in the features update (liquidated amount, balance, top-up and return steps, editable JO numbers, JO No. history) was already in the approvals build, which is newer, so the approvals versions were kept.

## Database
No new tables or columns beyond the approvals update. `npm run migrate` brings an older database up to date and can be run again safely.

## Tested
- 35 unit tests pass (`npm test`).
- `npm run migrate` ran twice on a database from the AG groups build and on one from the features update, both with data.
- Every page was opened as AE, AM, GM, Finance, Admin, Web Admin, Project Supervisor and Logistics, with requests in every stage: no errors.
