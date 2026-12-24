# Stripe sandbox acceptance check

Verified locally on **24 December 2026** against the configured Stripe sandbox, using the running Courtly frontend, Express API, and persistent local PostgreSQL database.

| Check | Result |
| --- | --- |
| Saved secret key authenticates with Stripe | Passed; sandbox mode confirmed |
| Player browses a court, reserves a slot, and opens hosted Checkout | Passed |
| Official `4242` test card completes payment | Passed; USD 24.00 integration amount |
| Real signed `checkout.session.completed` webhook confirms booking | Passed; endpoint returned HTTP 200 |
| Confirmation works independently of the success-page verification call | Passed; browser verification request was blocked during this check |
| Player history shows the paid booking | Passed |
| Court owner approves the paid booking | Passed |
| Admin dashboard shows the verified payment | Passed |
| Eligible player cancellation requests a refund | Passed; app shows cancelled/refunded and Stripe reports a successful full refund |
| Stripe's declined test card stays unpaid | Passed; reservation remained pending/unpaid |
| Abandoned Checkout stays unpaid | Passed; returning through the cancel URL showed the cancellation notice |
| Cancelling unpaid test reservations closes their Checkout sessions | Passed; Stripe reports expired sessions |

The paid test booking was refunded. The declined and abandoned test reservations were cancelled. Their history remains available for inspection. No real-money payments were made.

## Run locally

Save a sandbox `STRIPE_SECRET_KEY` in the ignored server `.env` file. Install the [official Stripe CLI](https://docs.stripe.com/cli/install), then run:

```powershell
npm.cmd run stripe:listen
```

This command is available from both the combined workspace root and the server root. It saves the listener's signing secret automatically without logging it. Keep the listener running and start/restart the app in another terminal. In the combined workspace:

```powershell
npm.cmd run dev
```

For this Windows workspace, the CLI executable was installed under `server/node_modules/.bin/stripe.exe`. It is ignored by Git and is not included in a fresh clone. On another computer, install the CLI on PATH or set `STRIPE_CLI_PATH` to its executable.

## Remaining deployment check

These results verify localhost only. After deployment, register a **snapshot** webhook destination on the same sandbox for `https://YOUR_API_HOST/api/payments/webhook`, subscribing to `checkout.session.completed` and `checkout.session.expired`. Set that endpoint's signing secret on the hosted API and repeat the checkout/refund flow through the live frontend. The deployed destination uses its own signing secret, not the local CLI secret.
