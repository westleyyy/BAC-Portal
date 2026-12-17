# Brand Ambassadors Request Portal: Gmail Registration, OTP and Login

Repository: https://github.com/westleyyy/BAC-Portal

Node.js + Express + MySQL. Server-rendered pages in the Brand Ambassadors purple/magenta theme.

## What is included
- **Liquidation (Finance):** after the Admin releases a budget, Finance opens View details and enters the liquidated amount (what was actually spent). Balance = released budget minus liquidated amount. Balance 0: done (Liquidated). Negative (overspent): Finance, then the Admin releases the additional amount, then the requester confirms receiving it. Positive (unspent): Finance, then the requester returns the money, then Finance confirms receiving it.
- **Projects (Web Admin):** the Projects page lists each JO No. (the number only, for example 3000), project name and AG No. The Web Admin picks the AG No. for each JO No. (groups 3 to 6); it is not taken from the JO No. Each person gets an AG No. on the Users page. An Account Executive only sees the JO numbers of their group (none until a group is set); an Account Manager or General Manager without a group sees all of them.
- **Reference numbers (JV No.):** JV + the last two digits of the year + a running number for that year, across all requests: JV260001, JV260002 ... and JV270001 for the first request of 2027 (Philippine time). A JV No. never changes once given, even when the request is resubmitted with another JO No. Requests made before this change keep their old JV No. (for example JV 3000-01).
- **New request:** choose the JO No.; the project name fills in before the first-level approver, and every item's account no. is the JO No. Attachments are in the Details tab after Purpose. A Payment Request needs at least one attachment; a Budget Request does not. There is no payment photo any more (old ones still show on their request).
- **Dashboards:** every card (AE: Pending request, AM/GM, Finance, Admin; others: Needs your action, In progress, Released, Budget released) opens a list. Approve, Return, Release budget and Liquidate are only inside View details.
- **Liquidate:** after the Admin releases a budget, Finance can liquidate it from its details page, with optional remarks. Liquidated requests still count as released.
- **Requests page:** a search bar for JO No. and project name that filters as you type (Enter searches everything). Each row ends with View details.
- **AG groups (Web Admin > Users):** the Web Admin sets the AG No. of every Account Executive, Account Manager and General Manager. People only work inside their own group: the first-level approver list shows only Account Managers and General Managers of the same AG No., JO numbers are limited to that AG, and the General Manager's second approval (after an Account Manager) is only for a General Manager of the same AG. Finance and Admin work across all groups. Someone with no AG No. cannot send requests until the Web Admin assigns one.
- **Menu and notifications:** the menu is on the left. The bell updates by itself every few seconds. It counts (1) requests that need your action (approve, release, liquidate, or edit a returned request), which leave the bell as soon as the request moves on, and (2) unread updates such as "approved by ..., now with Finance", released or liquidated. The Notifications page lists both. E-mails are still sent when something needs you.
- **Request workflow:** AE/AM/GM create requests (type, JO No., first-level approver, purpose, expense items with payment photo) -> approver approves (if the first approver is an Account Manager, a General Manager must approve too) -> Finance verifies -> Admin releases the budget. Anyone in the chain can return a request with remarks; the requester edits and resubmits. Every step is logged, and e-mail notices go to the next person.
- **Navigation:** Dashboard | Requests (All requests and My requests, with the "New request" button). The new-request form has three tabs: Details, Attachments (JPG, PNG, WEBP or PDF, 5 MB each, 5 files) and Expense details.
- **Account Executive dashboard:** how many requests are pending (by stage) and where each one is (for example, first-level approval by an Account Manager or General Manager, Finance review, Admin release).
- **Released budgets:** the Admin (all) and each requester (their own) see a "Released budgets" list on the dashboard. View details opens the approval history, expense details table and attachments.
- **General Manager** approves every request an Account Manager approved, and can open all requests. A General Manager may choose themselves as first-level approver and approve their own request (Finance and Admin still review it). An Account Manager cannot.
- **Light / dark mode:** the sun/moon button in the top bar (a floating button on the log in pages). The choice is remembered in the browser; first visit follows the device setting.
- Role-based dashboard: "Needs your action", all requests, totals. AE/AM/GM see their own and assigned requests; Finance and Admin see all.

- Register with full name, username, Gmail, password, confirm password (Gmail only, duplicate-proof)
- 6-digit Gmail OTP: valid 5 minutes, single use, 5 wrong tries lock it, Resend OTP (60 s cooldown, 5 per hour), countdown timer
- Login by Gmail or username; unverified accounts are sent to the OTP page; verified accounts go to the dashboard
- Roles: Account Executive (AE), Account Manager (AM), General Manager (GM), Finance (FIN), Admin (ADMIN, releases budgets), Web Admin (WEBADMIN, approves accounts and sets roles)
- Admin "Users" page: approve new accounts and set roles (new accounts start as Account Executive)
- Security: bcrypt (cost 12), HMAC-hashed OTPs, CSRF tokens, MySQL session store, session reset on login,
  account lockout (5 fails = 10 min), rate limiting, Helmet headers, secrets only in .env

## 1. Install (Windows + VS Code)
1. Install Node.js LTS (nodejs.org) and MySQL (MySQL Installer, or XAMPP).
2. Open this folder in VS Code, then open a terminal (Terminal > New Terminal).
3. Run `npm install`.

## 2. Create the database
Open `schema.sql` in MySQL Workbench (or phpMyAdmin > SQL), run it. It creates the database `ba_portal` and the `users` table.

## 3. Configure .env
Copy `.env.example` to `.env` and fill it in:
- `SESSION_SECRET`: run `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` and paste the result
- `DB_USER` / `DB_PASSWORD`: your MySQL login
- `GMAIL_ADDRESS` / `GMAIL_APP_PASSWORD`: see the next section

## 4. Gmail App Password
1. Sign in to the Gmail account that will SEND the codes (a dedicated company Gmail is best).
2. Open myaccount.google.com/security and turn on 2-Step Verification.
3. Open myaccount.google.com/apppasswords, name it "BA Portal", click Create.
4. Copy the 16-character password (spaces do not matter) into `GMAIL_APP_PASSWORD`.
Use the App Password, never the normal Gmail password. Free Gmail sends up to about 500 emails per day.
App Passwords may not be offered on some work or school accounts.

## 5. Create the first Admin, then run
    npm run create-admin
    npm start
Open http://localhost:3000. Log in as the Admin, open Users, and give people their roles.
For testing without real email, add `OTP_DEV_CONSOLE=1` to `.env`: the code prints in the terminal. Remove it afterwards.

## Tests
    npm test      (validators and OTP logic)

## Deploying online (Railway, Render, DigitalOcean)
- Put every `.env` value in the host's environment variables (never in Git).
- Also set `COOKIE_SECURE=1` and `TRUST_PROXY=1`. The site must be served over HTTPS.
- Use the host's MySQL database and run `schema.sql` on it.
- Keep `REQUIRE_ADMIN_APPROVAL=1` so only people the Web Admin approves can log in.

## Updating an existing install
1. Run `npm install` (adds `multer` for photo uploads).
2. Run `npm run migrate` once. It adds every new table and column (projects, notifications, AG No., reference numbers, Liquidated status, and the older ones) and is safe to run again. Existing requests with a JO number get a JB reference.
3. Optional in `.env`: `APP_URL` (links in e-mails) and `UPLOAD_DIR`.

### December 2026 update: approvals, liquidation and reimbursement
Run **one** of these once on the existing database (both are safe to run again, and only add things):
- `npm run migrate`, or
- the SQL file `migrations/2026-12-approvals-liquidation.sql` in MySQL Workbench / the Railway MySQL console.

It adds the Logistics, Purchasing, Project Supervisor and Base Leader roles, the AE review and liquidation statuses, the reviewing AE and liquidator columns, the `liquidation_receipts` and `jo_history` tables, and renames JB/BR reference numbers to JV. Existing requests get their requester as liquidator. See `CHANGES-approvals-liquidation.md` for what changed.

### December 2026 update: requester liquidation, Budget Balance, activity date and aging
Run `npm run migrate` once (or `migrations/2026-12-requester-liquidation.sql`). The requester now submits the amount spent, the AM approves it, Finance confirms it. Each JO has a Total Budget Amount and Budget Balance. Requests have an Activity date, and released requests with no amount are Closed after 30 days by an hourly check inside the app (keep it running under pm2). See `CHANGES-requester-liquidation.md` for the PowerShell steps and details.

## Forgot password
Log in page > "Forgot password?" > enter Gmail or username > a 6-digit code is e-mailed (valid 5 minutes, 5 tries, one use) > choose a new password. The page answers the same way whether or not the account exists, frozen or unverified accounts get no code, and the owner gets a "password changed" notice by e-mail.

## Web Admin vs Admin
- **Web Admin** approves new accounts and sets roles (Users page). Cannot see or act on requests.
- **Freeze / Delete:** on the Users page the Web Admin can freeze an account (cannot log in, signed out at once, reversible) or delete one that has no request history. Accounts with requests can only be frozen, so the audit trail stays intact. You cannot freeze or delete yourself.
- **Admin** releases the budget for Finance-approved requests. Cannot open the Users page.
- Existing install: run `npm run migrate` once (see below). On a new install `npm run create-admin` creates the first Web Admin.

## Payment photos
Saved in the `uploads/` folder (never in Git, never public). They are served only to people who may view that request.
On Railway/Render/DigitalOcean the disk is wiped on each deploy: attach a persistent volume and set `UPLOAD_DIR` to it.

## Security notes
- Roles and approval are re-checked from the database on every request, so a role change or removed account takes effect at once.
- Approvals use atomic status updates, so a double click or two people acting together cannot skip a step.
- Photos are checked by file content (JPG/PNG/WEBP, 5 MB max) and stored under random names.
