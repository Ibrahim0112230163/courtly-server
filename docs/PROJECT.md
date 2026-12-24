# Courtly — less planning, more playing

A full-stack court booking application built for the Web Instructor Trainee hiring assessment. Players discover local sports facilities, reserve an hourly slot, pay through Stripe sandbox, and receive approval from the court owner. The administrator manages the community and can inspect all bookings and payments.

## Project status

The workspace contains independently runnable `client/` and `server/` applications, published as separate public repositories for the assessment. Their existing Git histories are preserved; the combined repository is also retained for development. The frontend and backend keep their own dependency locks. Google and Stripe integrations require account credentials and live sandbox verification before submission.

| Deliverable       | Location / status                                                         |
| ----------------- | ------------------------------------------------------------------------- |
| Frontend          | `client/` — Next.js App Router, React, TypeScript                         |
| Backend           | `server/` — Node.js, Express, PostgreSQL                                  |
| Local website     | http://localhost:3000                                                     |
| Local API         | http://localhost:4000/api/health                                          |
| Client repository | [courtly-client](https://github.com/Ibrahim0112230163/courtly-client) |
| Server repository | [courtly-server](https://github.com/Ibrahim0112230163/courtly-server) |
| Live frontend     | Pending deployment                                                        |
| Live API          | Pending deployment                                                        |
| Google sign-in    | Implemented; OAuth Client ID required                                     |
| Online payment    | Implemented; Stripe test key and webhook secret required                  |

## Run it locally

Install Node.js 22 or newer (Node 24 was used here). From this directory:

```powershell
npm.cmd install
npm.cmd run setup
npm.cmd run dev
```

On macOS/Linux, use `npm` in place of `npm.cmd`. Windows commands use `npm.cmd` because PowerShell execution policy can block `npm.ps1`.

The frontend runs at **http://localhost:3000**. The API runs at port 4000. No Docker or database installation is needed for the local demo: the server runs **PGlite, an embedded PostgreSQL engine**, persisted under `server/data/courtly`. Production requires a PostgreSQL connection in `DATABASE_URL`; it never falls back to a file database.

The server seeds nine fictional example venues and three demo accounts when the development database is empty. Venue photos illustrate the app and are not claims about real businesses. Bookings and payments are not fabricated: dashboard counts and totals are computed from actual database rows.

To set up a stable local session secret, copy `server/.env.example` to `server/.env`, generate a random value, and replace `JWT_SECRET`:

```powershell
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

Without `.env`, development generates a temporary secret at startup, so restarting the API signs everyone out. Keep secrets out of Git.

## Demo logins

| Role   | Email                | Local password  |
| ------ | -------------------- | --------------- |
| Player | player@courtly.local | CourtlyDemo123! |
| Owner  | owner@courtly.local  | CourtlyDemo123! |
| Admin  | admin@courtly.local  | CourtlyDemo123! |

The local login page can fill these credentials for you. Production requires a unique `DEMO_PASSWORD` for explicit seeding. Share deployed assessment credentials directly with the reviewer; do not publish production secrets in a public repository.

## Roles and permissions

| Capability                     | Player                | Owner                  | Admin              |
| ------------------------------ | --------------------- | ---------------------- | ------------------ |
| Browse/search/filter courts    | Yes                   | Yes                    | Yes                |
| Book and pay                   | Own bookings          | No                     | No                 |
| Reschedule before checkout     | Own pending bookings  | No                     | No                 |
| Cancel                         | Own eligible bookings | Bookings at own courts | Any active booking |
| Create/edit/delete courts      | No                    | Own courts             | No                 |
| Approve and complete           | No                    | Bookings at own courts | No                 |
| View booking history and stats | Own                   | Own courts             | All                |
| View all payments/users        | No                    | No                     | Yes                |
| Change roles and block users   | No                    | No                     | Yes                |

Registration always creates a **Player**. An administrator grants the Owner role after reviewing a venue. Users cannot assign themselves an elevated role. Every private API verifies the JWT, fetches the current user from the database, and checks blocked status and session version. Role checks and ownership checks are enforced by Express, independently of the UI.

## Features

- Responsive landing page, sports categories, court details, booking form, and role-specific dashboards.
- Server-side listing search, sport/neighborhood/indoor filters, whitelisted sorting, and pagination.
- Full court CRUD, with ownership checks and deletion blocked while bookings remain active.
- Full booking CRUD: create/read, reschedule before a checkout attempt, cancel, and remove cancelled bookings from personal history.
- Email/password authentication, server-verified Google ID tokens, JWT sessions, intended-page redirects, and session revocation.
- Stripe hosted Checkout in **test mode only**, signed webhooks, server-side success-page verification, idempotent fulfillment, and refunds on eligible cancellations.
- Database-backed statistics, user management, payment history, loading states, empty states, errors, and TanStack Query cache invalidation.
- Automated API integration tests and Chromium browser tests.
- Bundled fonts and seed photographs, so the local UI does not require external image or font requests.

## Bonus features

All examples from the optional bonus section are implemented: booking email notifications with a durable retry queue, owner photo uploads, downloadable PDF receipts, live updates, and TanStack Query. Additional features include a persistent notification inbox, unread counts and preferences, and calendar downloads with a reminder for approved games.

Open **Dashboard → Notifications**, **Owner → My courts → Add/Edit**, or the **Receipt PDF / Add to calendar** actions on eligible bookings. Email delivery needs `RESEND_API_KEY` and `EMAIL_FROM`; without them, in-app notifications still work. See [the bonus walkthrough and setup guide](BONUS.md) for implementation details, limits, tests and provider acceptance steps.

[View the mobile notification inbox](screenshots/bonus-notifications-mobile.png).

## Screenshots

| Home — desktop                                                     | Court explorer                                                 |
| ------------------------------------------------------------------ | -------------------------------------------------------------- |
| ![Courtly home page on desktop](screenshots/home-desktop.png) | ![Courtly court explorer](screenshots/court-explorer.png) |

| Court details                                                                 | Admin dashboard                                                  |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| ![Courtly court details and availability](screenshots/court-details.png) | ![Courtly admin dashboard](screenshots/admin-dashboard.png) |

See the [system architecture](ARCHITECTURE.md) for component, data, booking lifecycle, and payment flow diagrams.

## Booking and payment rules

```text
pending --verified payment--> paid --owner--> approved --owner after session ends--> completed
   |                           |                |
   +-- cancellation ----------+----------------+--> cancelled
```

- Each booking is exactly one hour. All venues use **Asia/Dhaka (UTC+06:00)**.
- Book at least one hour ahead and less than 90 days ahead, within the court's opening hours.
- A PostgreSQL partial unique index on `(court_id, play_date, hour)` applies to non-cancelled bookings. Even simultaneous requests cannot double-book a slot.
- The server calculates the amount from the court's stored price. Prices are integer cents; the sandbox currency is USD. Existing bookings preserve their original price when an owner edits a court.
- An initial unpaid reservation lasts 35 minutes. Starting checkout creates a roughly 31-minute Stripe session. The reservation is retained until payment or expiry is verified; a local clock alone cannot release a slot associated with a payment attempt.
- Paid bookings require owner approval. The player can cancel with a full refund at least 24 hours before play. An owner or admin can cancel an active booking; paid cancellations require a successful refund first.
- Refunds and checkout creation use Stripe idempotency keys. A unique payment row prevents duplicate webhook fulfillment.
- Cancellation is the status transition; removal is a soft delete of a cancelled booking from the player's history. Payment records remain available to admins.
- If a process fails between Stripe creating a session and the database saving its ID, the durable attempt marker prevents premature release. Retry Pay promptly with the same stable parameters. An unresolved attempt stays held and needs operator reconciliation; a production queue/outbox would automate this recovery.

## Token storage and one design decision

The JWT lives in an **HttpOnly, SameSite=Lax cookie**, with `Secure` enabled in production and an eight-hour expiry. It is never returned to client JavaScript or saved in localStorage. This limits token exposure to client scripts. A `session_version` in the database revokes existing tokens on logout, role changes, and blocking.

**Decision: route browser API calls through a same-origin Next.js rewrite.** The browser calls `/api/*`; Next forwards to the separately deployed Express server. The session cookie remains attached to the frontend origin, avoiding fragile cross-site cookie behavior. Express requires the configured `Origin` for cookie-authenticated mutations and JSON content except for the validated image-upload endpoint. Stripe webhooks use separate signature verification. Google uses its JavaScript credential callback through this same protected API, not a form-post callback.

**Tradeoff:** requests make an extra hop through Next.js. The API and frontend remain independently deployable, while local and deployed browser behavior stay consistent.

## Verification

```powershell
npm.cmd --prefix server test
npm.cmd --prefix client run typecheck
npm.cmd --prefix client run build
```

Stop any local servers on ports 3000 and 4000, then run:

```powershell
cd client
npm.cmd exec playwright install chromium
npm.cmd run test:e2e
```

API tests use a fresh embedded PostgreSQL database and a deterministic Stripe test double. They exercise HTTP authentication, access control, SQL constraints, concurrent reservation requests, payment states, official Stripe webhook signature verification, refunds, and revocation. They **do not prove a real Stripe or Google account connection**. The server CI also runs this suite against a dedicated PostgreSQL service.

Browser tests use the local demo accounts and exercise discovery, pagination, mobile layout, login redirects, booking changes, owner CRUD, and admin navigation. Playwright starts both services automatically, with a fresh in-memory database and external payments disabled. Existing local servers are never reused. Screenshots and traces go under `client/test-results/`.

See [account and credential setup](ACCOUNT_SETUP.md) for the Google, Stripe and hosting steps that require your accounts.

## Before submission

1. Connect Google and Stripe sandbox, then test a real Google login and complete a real sandbox checkout/refund. Configure Resend and verify a real booking notification email using the bonus guide.
2. Deploy PostgreSQL, Express, and Next.js. Follow [DEPLOYMENT.md](DEPLOYMENT.md).
3. Verify the GitHub repository includes the app, docs, and screenshots but no local `.env` files or database data.
4. Add deployment URLs and reviewer credentials only where appropriate; never commit secrets.
5. Reload each private dashboard on the live site and verify its session.
6. Study [INTERVIEW_GUIDE.md](INTERVIEW_GUIDE.md), then walk through the source yourself. You should be able to explain every file you submit.

## Scope and limitations

This is a hiring assessment, not a finished marketplace: no host payouts, real-money payments, verified venue addresses, email verification, password reset, multi-city timezones, or asynchronous payment methods. Only Stripe card sandbox payments are supported. Bookings are capped at 500 returned rows per dashboard request; a larger deployment should paginate dashboards too. Distributed reconciliation and multiple-process migration coordination would need more infrastructure. Embedded PostgreSQL is for local work; managed PostgreSQL is required for deployment.

See the [API README](server/README.md), [frontend README](client/README.md), [deployment guide](DEPLOYMENT.md), and [Bangla interview guide](INTERVIEW_GUIDE.md).
