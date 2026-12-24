# Accounts and credentials needed to finish the assessment

The application code does not need another authentication service. Google supplies an identity token, Express verifies it, and Express issues the application's JWT. Stripe supplies the sandbox checkout and payment events.

## 1. Connect hosting

- Vercel CLI access has been verified for this workspace.
- Connect your Render account in ChatGPT to let the assistant create the API and PostgreSQL database. Alternatively, create a Render Blueprint from the API repository using its `render.yaml`.
- The blueprint explicitly selects free plans. Review the plan shown by Render before creating resources. Free API instances sleep when idle, so email and reservation workers pause. Free databases expire; verify the expiry date covers the review/interview. An always-running deployment needs a suitable plan approved by you.
- Optional email credentials are not required to create the deployment. Add `RESEND_API_KEY` and `EMAIL_FROM` later if you want bonus email delivery.

Reference: [Render free-instance limits](https://render.com/docs/free).

## 2. Create Google login credentials

1. Open [Google Cloud Console](https://console.cloud.google.com/) with your own Google account. Create or select a project.
2. In **Google Auth Platform**, configure the app branding, audience, and contact email. If the app is in testing mode, add your test Google accounts to its audience.
3. In **Clients**, create an OAuth client with application type **Web application**.
4. Add `http://localhost:3000` and the final HTTPS frontend origin to **Authorized JavaScript origins**. Use origins only, without page paths. Add the final domain once Vercel provides it.
5. Copy the client ID ending in `.apps.googleusercontent.com` to `GOOGLE_CLIENT_ID` in `server/.env` and the API host's environment settings. This credential flow does not require a Google client secret or redirect URI.
6. Restart/redeploy the API. Sign in using a Google account whose email has not already been registered with a password in Courtly. Confirm it lands on the Player dashboard and remains signed in after refresh.

Reference: [Google Identity setup](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid).

## 3. Create Stripe sandbox credentials

1. Sign in to your [Stripe Dashboard](https://dashboard.stripe.com/) and create/select a sandbox. You need an account with sandbox access; no live key is needed.
2. In the sandbox's API keys, copy the secret key beginning `sk_test_` to `STRIPE_SECRET_KEY` in `server/.env` and the API host's environment settings. Never put it in the frontend or a Git commit.
3. After the API is deployed, add a webhook/event destination for `https://YOUR_API_HOST/api/payments/webhook`. Select `checkout.session.completed` and `checkout.session.expired`.
4. Copy that destination's signing secret beginning `whsec_` to the API host's `STRIPE_WEBHOOK_SECRET`. Restart/redeploy the API.
5. For local development, install the official Stripe CLI and run `npm run stripe:listen` from the server repository after saving `STRIPE_SECRET_KEY` in `.env`. The helper uses that test key, saves the local signing secret in `.env`, and redacts secrets from its output. Keep it running, then start/restart the API in another terminal. The local signing secret differs from the hosted endpoint's secret.
6. Sign in as Player, reserve a slot more than 24 hours away, and complete checkout with test card `4242 4242 4242 4242`, a future expiry and any valid CVC. Confirm the booking is paid, the admin sees the payment, and the owner can approve it.
7. Cancel the eligible paid booking and verify the refund in Stripe and the app. Also test a declined card and abandoned checkout; neither should become paid.

References: [Stripe sandbox keys](https://docs.stripe.com/keys), [Stripe testing](https://docs.stripe.com/testing), [Stripe webhook setup](https://docs.stripe.com/webhooks).

## 4. Finish the deployment

1. Deploy PostgreSQL and Express, then check `/api/health`.
2. Set the frontend's `API_URL` to the API origin, without `/api`, before building on Vercel.
3. Set Express `FRONTEND_URL` to the final frontend origin. Set production `JWT_SECRET` to a generated secret (the Render blueprint does this automatically).
4. Set a unique `DEMO_PASSWORD` on the API host and run `npm run seed` once against the deployed database. On a host without a shell, run the seed locally with the hosted database connection in a temporary, ignored environment file. Do not seed an unrelated database. Remove `DEMO_PASSWORD` from the host afterward.
5. Provide the reviewer with the deployed demo admin email `admin@courtly.local` and its chosen demo password. Local demo credentials do not prove the hosted account exists.
6. Fill in the actual live URLs and reviewer-access instructions in all three READMEs. Keep private infrastructure secrets out of the documentation.
7. Verify Google login, payment, all three dashboards, and direct private-route reload on the actual live domain. Local passing tests are not a substitute for these checks.

When the credentials are ready, save them in the ignored local `.env` or provider secret settings and tell the assistant. Do not paste secret keys into chat. Connecting Render and completing the account steps above lets the remaining deployment and verification continue.
