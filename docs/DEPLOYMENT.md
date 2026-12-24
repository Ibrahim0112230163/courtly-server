# Deploying Courtly

## What the project needs from you

| Item                                                | Where it goes                         | Why                                                         |
| --------------------------------------------------- | ------------------------------------- | ----------------------------------------------------------- |
| Access to the Courtly GitHub repository             | Remote `origin` at the workspace root | Publishes the frontend, backend, and documentation together |
| PostgreSQL connection string  | Server `DATABASE_URL`                 | Persistent hosted data                                      |
| Hosting access for one Node API and one Next.js app | Hosting dashboards                    | Publish both services                                       |
| Google Web OAuth Client ID                          | Server `GOOGLE_CLIENT_ID`             | Google sign-in; the ID itself is public                     |
| Stripe sandbox secret key (`sk_test_…`)             | Server `STRIPE_SECRET_KEY`            | Create and verify Checkout sessions                         |
| Stripe endpoint signing secret (`whsec_…`)          | Server `STRIPE_WEBHOOK_SECRET`        | Authenticate payment events                                 |
| Final frontend URL                                  | Server `FRONTEND_URL`                 | Cookie mutation origin and checkout return URLs             |
| Final API URL                                       | Client `API_URL`                      | Next.js `/api` rewrite                                      |

Set private values directly in your hosting secret settings or ignored local `.env`. Never put secret keys in `NEXT_PUBLIC_*` variables or Git commits. The Google JavaScript credential flow does not need a Google client secret. Stripe hosted checkout does not need a frontend publishable key.

## Publish the client and server repositories

The assessment asks for public client and server repositories with meaningful history. The workspace contains separate Git histories in `client/` and `server/`; preserve them when publishing. The combined workspace repository is an additional development copy.

Clone the two submitted repositories into sibling directories named `client` and `server` to run the browser tests. Each repository has its own package lock and CI checks.

Before committing, review `git status` and the staged diff. Never force-add local `.env`, database files, or provider credentials. Commit each actual feature or fix with a meaningful message; do not fabricate historical commits or squash the submission into one initial commit.

## Deployment order

1. Publish the client and API repositories.
2. Create the Render API and PostgreSQL database from `server/render.yaml` (standalone API repo: `render.yaml`). For the combined repository, use the root `render.yaml`, which sets `rootDir: server`.
3. Use the API's actual origin as Vercel `API_URL` before deploying the client. In the combined repository set Vercel Root Directory to `client`; in the standalone client repository use its root.
4. Set the API's `FRONTEND_URL` to the frontend's actual origin. Add the Google and Stripe credentials, then redeploy.
5. Explicitly seed the deployed demo accounts and run the live acceptance checks below.

The blueprint selects free assessment plans explicitly. Free API instances sleep and pause background workers; free databases expire. Check that the database lifetime covers the assessment. Use an approved always-running plan for reliable background processing. See [Render's documented limits](https://render.com/docs/free).

Account actions and credential instructions are in [ACCOUNT_SETUP.md](ACCOUNT_SETUP.md).

## PostgreSQL and Express

Use a managed PostgreSQL database reachable from the API host. Render blueprints are included for both the combined and standalone API repositories. Review the selected plan and expiry date before provisioning.

Server build command: `npm ci --omit=dev`

Server start command: `npm start`

Health check: `/api/health`

Required environment:

```dotenv
NODE_ENV=production
DATABASE_URL=postgresql://USER:PASSWORD@HOST:5432/courtly?sslmode=require
JWT_SECRET=YOUR_RANDOM_SECRET_OF_AT_LEAST_32_CHARACTERS
FRONTEND_URL=https://YOUR_FRONTEND_HOST
GOOGLE_CLIENT_ID=YOUR_CLIENT_ID.apps.googleusercontent.com
STRIPE_SECRET_KEY=sk_test_YOUR_KEY
STRIPE_WEBHOOK_SECRET=whsec_YOUR_ENDPOINT_SECRET
```

Use the database provider's TLS connection string. The app never disables certificate verification. The API host supplies `PORT`. It must be a continuously running Node service: the reservation reconciliation interval is not intended for short-lived serverless functions. `trust proxy` is set to one hop; check your host's proxy topology before changing it.

For local development, leave `DATABASE_URL` empty to use the persistent embedded PostgreSQL database. For deployment, set `DATABASE_URL` to your hosted PostgreSQL connection string. Express connects directly using `pg` and applies the schema at startup; no separate database-platform SDK or authentication service is needed.

At startup, the server applies the idempotent schema. For a demo deployment, run a single API instance initially. Create example courts/accounts deliberately using `npm run seed` with a unique `DEMO_PASSWORD` configured in the server environment. Production does not seed automatically. Remove `DEMO_PASSWORD` after seeding. Record the admin login for the reviewer privately.

## Next.js

Import the client repository into a Next.js-capable host such as Vercel, or run it as a Node web service.

- Install: `npm ci`
- Build: `npm run build`
- Start on a Node service: `npm start`
- Set `API_URL=https://YOUR_API_HOST` **before building**. Do not append `/api`.
- Set the server's `FRONTEND_URL` to the exact final frontend origin, with no trailing slash.
- Redeploy after changing the API rewrite destination.

Use HTTPS. The browser calls `/api` on the frontend domain; the rewrite forwards the response including `Set-Cookie`. Do not call the API host directly from browser components. Private routes are real Next.js pages, so direct navigation and refresh work; the client session guard waits for `/api/auth/me` before redirecting.

## Google login

1. In Google Cloud, configure the OAuth consent screen and create an OAuth client of type **Web application**.
2. Add `http://localhost:3000` and your final frontend origin under authorized JavaScript origins.
3. If the consent configuration is in testing mode, add the intended testers.
4. Set the client ID as `GOOGLE_CLIENT_ID` on Express. Restart it; the frontend reads the public ID from `/api/config`.
5. Sign in from the frontend and verify the account lands in `/dashboard/player`.

The server uses Google's official library to verify audience, issuer, expiry, signature, and verified email, then identifies the account by Google's `sub`. An existing password account with the same email is not automatically linked; sign in using the password for that account.

Reference: [Google server-side ID token verification](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token).

## Stripe sandbox

1. Use an account that gives you Stripe test/sandbox access. Do not enter live keys: the app rejects them.
2. Put the sandbox secret key in `STRIPE_SECRET_KEY` on the API.
3. Add a webhook endpoint at `https://YOUR_API_HOST/api/payments/webhook` for `checkout.session.completed` and `checkout.session.expired`.
4. Put **that endpoint's** signing secret in `STRIPE_WEBHOOK_SECRET` and restart the API.
5. For local testing, use the Stripe CLI:

```text
stripe listen --forward-to http://localhost:4000/api/payments/webhook
```

Use the CLI's printed signing secret in local `.env`; it differs from the deployed endpoint secret. Keep the CLI running and restart Express after setting environment values.

6. Reserve a future slot and use Stripe's documented sandbox card, such as `4242 4242 4242 4242`, with a future expiry and any valid CVC.
7. Verify that payment becomes `paid` in the database and admin payment screen. Log in as Owner to approve. Cancel an eligible paid booking and confirm the refund in both Stripe and Courtly.
8. Test a declined card and abandoned checkout. Neither should produce a paid booking. Verify that the webhook delivers even when the success page is not opened.

References: [Stripe hosted Checkout fulfillment](https://docs.stripe.com/checkout/fulfillment), [Stripe testing](https://docs.stripe.com/testing).

Payment totals come from the booking record, not the browser. Webhook fulfillment checks the session ID, booking metadata, paid state, mode, sandbox flag, amount, and currency. A process failure with an uncertain checkout outcome holds the slot rather than releasing it. Retry Pay promptly; if the attempt stays unresolved, an operator must find its Stripe session by the `bookingId` metadata and reconcile it. This intentionally favors avoiding double booking over automatic recovery.

## Live acceptance check

For bonus features, configure server-only `RESEND_API_KEY` and `EMAIL_FROM` using a verified sender, then follow [the bonus acceptance walkthrough](BONUS.md). Keep the API continuously running for the outbox worker. Allow 5 MB image bodies and unbuffered `text/event-stream` responses through your frontend proxy. Uploads persist in PostgreSQL; no external image bucket is required. Verify live updates from two browser profiles, download a paid receipt and approved calendar event, and check a real notification in the provider delivery log and recipient inbox.

- Open both health and frontend URLs.
- Register with email/password and verify each role's dashboard and direct reload.
- Test Google sign-in with a new Google email.
- Change a user's role; confirm the previous session stops working.
- Block a user; verify both login and existing private requests are denied.
- Create, edit, and delete a court as its owner. Try the same actions as another owner.
- Search, filter, sort, and paginate courts.
- Race two players for the same slot; only one should succeed.
- Complete sandbox payment, owner approval, cancellation/refund, and expired checkout.
- Check mobile and tablet layouts and database statistics.
- Add the final frontend/API/repository URLs to the READMEs before submission.
