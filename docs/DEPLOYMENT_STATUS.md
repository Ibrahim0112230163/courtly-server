# Courtly assessment submission

**Remaining mandatory check:** authorize the live frontend origin in Google Cloud and complete Google sign-in on the live site. Deployed email/password and Stripe flows are verified.

**Topic and roles:** Courtly is a sports court booking platform with Player, Court Owner, and Admin roles.

| Required item | Link or detail |
| --- | --- |
| Live client | https://courtly-hazel.vercel.app |
| Live server | https://courtly-api-jnr7.onrender.com |
| Server health | https://courtly-api-jnr7.onrender.com/api/health |
| Client repository | https://github.com/Ibrahim0112230163/courtly-client |
| Server repository | https://github.com/Ibrahim0112230163/courtly-server |
| Player test login | player@courtly.local |
| Owner test login | owner@courtly.local |
| Admin test login | admin@courtly.local |

All three deployed logins were tested with the deployment-specific password. Send the password from the separate reviewer access note with this submission; the local demo password does not apply. Infrastructure credentials are not included here.

## Live checks passed on 24 December 2026

- Public frontend, public API health endpoint, and frontend API proxy.
- Player, Owner, and Admin email/password login and intended-page redirects.
- Direct private-dashboard reloads and layouts at widths of 390, 768, and 1440 pixels.
- Secure, HttpOnly session cookies, database statistics, search, and pagination.
- Hosted Stripe sandbox Checkout, signed webhook confirmation independent of the success page, player history, owner approval, and admin payment history.
- Eligible cancellation and a successful full refund verified with Stripe.
- Both submission repositories are public and retain their separate histories.

## Google login

Local Google sign-in was confirmed by the user. The live Google check reports an unauthorized-origin error. Add https://courtly-hazel.vercel.app to the configured Google Web client's Authorized JavaScript origins, save, and complete Google sign-in at the live login page before submission.

## Hosting lifetime

The free Render PostgreSQL instance currently expires on **23 January 2027**. Keep it available through the assessment/interview. The free API may need time to wake after inactivity.
