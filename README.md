# Courtly API

Express + PostgreSQL backend for Courtly, a sports court booking app built for the Web Instructor Trainee hiring assessment.

**Source repository:** [courtly-server](https://github.com/Ibrahim0112230163/courtly-server). **Frontend repository:** [courtly-client](https://github.com/Ibrahim0112230163/courtly-client). **Live API:** [courtly-api-jnr7.onrender.com](https://courtly-api-jnr7.onrender.com/api/health). **Live frontend:** [courtly-hazel.vercel.app](https://courtly-hazel.vercel.app).

Express and PostgreSQL 17 run on Render. Hosted Stripe webhook confirmation, owner approval, payment history, and a full sandbox refund passed on 24 December 2026. See [deployment status](docs/DEPLOYMENT_STATUS.md). The free database expires on 23 January 2027.

## Run

```sh
npm install
# Optional: copy .env.example to .env and configure a stable JWT_SECRET.
npm run dev
```

Use Node.js 22+. The API runs on port 4000. `GET /api/health` tests the database connection. Development uses a file-backed PGlite PostgreSQL engine when `DATABASE_URL` is absent and seeds example courts/accounts. Production requires `DATABASE_URL`, `JWT_SECRET`, and `FRONTEND_URL`; configure Google and Stripe separately. See [.env.example](.env.example).

The assessment requires PostgreSQL or MongoDB, not a particular database hosting platform. This app uses PostgreSQL directly through `pg`, with Express handling password login, Google sign-in verification, and JWT sessions. Leave `DATABASE_URL` empty for local development; set a hosted PostgreSQL connection string for production.

Local demo credentials:

| Role   | Email                | Password        |
| ------ | -------------------- | --------------- |
| Player | player@courtly.local | CourtlyDemo123! |
| Owner  | owner@courtly.local  | CourtlyDemo123! |
| Admin  | admin@courtly.local  | CourtlyDemo123! |

The hosted assessment accounts have been explicitly seeded with these role emails and a deployment-specific password supplied separately to the reviewer. The local passwords above do not work on the hosted site. The temporary seed password was removed from the host environment after setup; normal production startup does not seed accounts.

## Roles and features

Players reserve, reschedule, pay for and cancel their own bookings. Owners create/manage their courts and approve/complete their court bookings. Admins view users, all bookings and all payments, change roles, and block accounts. Every role has database-backed statistics. Registrations create Players; only Admins promote users.

Courts support full CRUD and server-side search, filters, sort, and pagination. Bookings support create/read, pre-checkout rescheduling, cancellation, and soft deletion after cancellation. Input is validated with Zod; SQL is parameterized. Database constraints prevent overlapping hourly slots. Prices use integer USD cents and venue times use Asia/Dhaka.

## API map

| Method      | Route                                                             | Access                                                               |
| ----------- | ----------------------------------------------------------------- | -------------------------------------------------------------------- |
| GET         | `/api/health`, `/api/config`                                      | Public                                                               |
| POST        | `/api/auth/register`, `/api/auth/login`, `/api/auth/google`       | Public; Origin check and rate limit                                  |
| GET         | `/api/auth/me`                                                    | Signed-in user                                                       |
| POST        | `/api/auth/logout`                                                | Signed-in user                                                       |
| GET         | `/api/courts`                                                     | Public; `search`, `sport`, `area`, `indoor`, `sort`, `page`, `limit` |
| GET         | `/api/courts/:id`, `/api/courts/:id/availability?date=YYYY-MM-DD` | Public                                                               |
| GET         | `/api/courts/mine`                                                | Owner                                                                |
| POST        | `/api/courts`                                                     | Owner                                                                |
| PUT, DELETE | `/api/courts/:id`                                                 | Owning owner                                                         |
| GET         | `/api/bookings`                                                   | Current user's role-scoped records                                   |
| POST        | `/api/bookings`                                                   | Player                                                               |
| PUT, DELETE | `/api/bookings/:id`                                               | Owning player, subject to lifecycle rules                            |
| PATCH       | `/api/bookings/:id/status`                                        | Authorized participant; role-specific transitions                    |
| POST        | `/api/bookings/:id/checkout`                                      | Owning player                                                        |
| POST        | `/api/bookings/verify-payment`                                    | Owning player                                                        |
| POST        | `/api/payments/webhook`                                           | Valid Stripe signature                                               |
| GET         | `/api/dashboard/stats`                                            | Current user's role-scoped statistics                                |
| GET         | `/api/dashboard/users`, `/api/dashboard/payments`                 | Admin                                                                |
| PATCH       | `/api/dashboard/users/:id`                                        | Admin; cannot modify own permissions                                 |

Example mutation body for booking: `{ "court_id": "UUID", "play_date": "2027-01-10", "hour": 16, "notes": "Bringing a racket" }`. Choose a date within the next 90 days. Send JSON and the exact configured `Origin`; the browser does this automatically through the frontend proxy. Never send or trust a client-calculated price.

## Authentication design

JWTs are in HttpOnly, SameSite=Lax cookies; Secure is enabled in production. The frontend's same-origin `/api` proxy forwards requests to this API, so cookies do not depend on cross-site browser settings. Express checks mutation Origin and JSON content type. Each private request verifies the token and current database user. Blocking, role changes, and logout increment the session version and revoke old tokens.

Role middleware answers “may this role do this?”; ownership predicates answer “does this record belong to this user?”. Both are necessary. Passwords use bcrypt; Google credentials are verified with the official Google library. No secrets appear in API responses.

## Payment design

For local sandbox payments, install the [Stripe CLI](https://docs.stripe.com/cli/install), set `STRIPE_SECRET_KEY` in `.env`, and run `npm run stripe:listen` from this directory. The helper authenticates with that test key, saves the local webhook signing secret to `.env`, and forwards Checkout events to the local API without printing secrets. Keep it running, then start or restart the API in another terminal. You can also set `STRIPE_CLI_PATH` to an installed CLI executable. Deployment uses its own registered HTTPS webhook and signing secret.

Real local sandbox checkout, signed webhook confirmation, role dashboards, approval, refund, declined-card, and abandoned-checkout checks passed on 24 December 2026. See the [acceptance report](docs/STRIPE_VERIFICATION.md) for the results and remaining deployment check.

Only Stripe card test payments are supported. Creation uses stored court prices. A signed webhook or server retrieval confirms amount, currency, sandbox mode, booking metadata and paid status before recording payment. Idempotency and unique payment rows handle retries. Cancellation expires open sessions or refunds paid sessions before releasing the slot. Attempt markers retain uncertain reservations for reconciliation rather than risking double booking.

`pending → paid → approved → completed`; eligible cancellation leads to `cancelled`. Owners alone approve and complete. Completion is allowed only after the game ends. Players can cancel paid games at least 24 hours before play. Read [the full project guide](docs/PROJECT.md) for rules, scope, tradeoffs and known limitations.

## Bonus features

The API supports persistent validated photo uploads, scoped notification history and email preferences, a durable Resend outbox, authenticated/public SSE updates, PDF payment receipts and calendar downloads. See [bonus setup, API routes and verification](docs/BONUS.md). Add `RESEND_API_KEY` and `EMAIL_FROM` to enable email delivery; no image storage account is needed. Uploads are the sole exception to the JSON content-type requirement and retain the same Origin and authentication checks.

## Verification and deployment

`npm test` runs integration tests with PostgreSQL and a controlled Stripe test double. Set `TEST_DATABASE_URL` to a dedicated empty test database to exercise the pg adapter. CI provisions PostgreSQL for this suite. It does not validate a real Google/Stripe account connection.

Build on a continuously running Node host with `npm ci --omit=dev`; start with `npm start`. `render.yaml` is an optional deployment blueprint. Read [deployment instructions](docs/DEPLOYMENT.md) before provisioning resources or configuring webhook endpoints.

Learn the implementation using [the Bangla interview guide](docs/INTERVIEW_GUIDE.md).

See [account and credential setup](docs/ACCOUNT_SETUP.md) to enable Google login, Stripe sandbox and live hosting.
