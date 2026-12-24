# Bonus features

The assessment's bonus section is open-ended. Courtly implements all five named examples, plus a calendar export and an in-app notification inbox. Nothing in this section requires a separate image storage account.

| Feature              | Where to try it                                       | Implementation                                                                                                                                                      |
| -------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Email notifications  | Dashboard → Notifications → email preference          | Reservation, reschedule, verified payment, approval, completion and cancellation messages for the player and host; durable PostgreSQL outbox and Resend integration |
| Image upload         | Owner → My courts → Add/Edit → Upload court photo     | JPEG/PNG/WebP validation, resize/re-encode, metadata removal, persistent database storage and ownership checks                                                      |
| Downloadable receipt | Paid/refunded booking → Receipt PDF; admin → Payments | PDF generated from a verified payment row, including refund status and sandbox labeling                                                                             |
| Real-time updates    | Open a player and owner browser side by side          | Server-Sent Events refresh availability, listings, bookings, metrics and notifications through TanStack Query                                                       |
| TanStack Query       | All discovery and dashboard screens                   | Cached queries, focused invalidation, notification mutations, loading/error states and reconnect fallback                                                           |
| Calendar export      | Approved/completed booking → Add to calendar          | `.ics` file with a stable event UID, correct UTC conversion from Dhaka, and a one-hour reminder                                                                     |
| Notification inbox   | Every dashboard → Notifications                       | Unread badge, mark-as-read, pagination, email preference and persistent history                                                                                     |

## Run and demonstrate

Run the existing setup and development commands from the project README. Migrations add the bonus tables and triggers automatically; existing bookings, users and payments remain intact. Historical bookings are not backfilled with notifications.

1. Sign in as the owner, create a court, upload a photo and save. Refresh the dashboard; the photo remains available.
2. In a separate browser profile, sign in as a player and reserve that court. Keep the owner Notifications screen and an anonymous court-details page open. The owner's notification and the occupied slot update within a few seconds without refreshing.
3. Mark a notification as read and change the email preference. Refresh to confirm both changes persist.
4. With Stripe sandbox configured, pay for the booking. Download its receipt. Have the owner approve it, then download and import the calendar file.
5. Cancel a paid booking at least 24 hours before its start. Its receipt now records the full refund; the calendar action is no longer available. A downloaded calendar is a snapshot: remove cancelled games from your calendar yourself.

## Enable real email

In the **server environment only**, configure:

```dotenv
RESEND_API_KEY=re_your_sending_key
EMAIL_FROM=Courtly <bookings@your-verified-domain.example>
```

Use a sender domain verified in Resend and an API key with sending access. Restart the API, then use a real recipient account and create a booking. The worker runs every 15 seconds. Demo addresses ending in `.local` are deliberately skipped. When credentials are absent, booking updates remain available in the in-app inbox; the app does not pretend an email was sent. Check the provider's delivery log and the recipient inbox to verify actual delivery. `sent` means the provider accepted the message, not that it reached the inbox.

Notifications and the booking state change are committed together by PostgreSQL triggers. A failed booking transaction cannot leave a phantom notification. Duplicate payment fulfillment does not create another payment notification. Each message has an immutable recipient/body and stable idempotency key. Workers claim jobs with `FOR UPDATE SKIP LOCKED`, release the database transaction before calling Resend, and use a two-minute recovery lease. Failed sends retry up to five attempts with exponential delay. The network timeout is 15 seconds.

Resend retains idempotency keys for 24 hours. Courtly stops uncertain retries after 23 hours and marks the message failed for operator review. It never silently retries an ambiguous old message outside that window. Opting out skips queued messages and future email; an already in-flight request may finish. In-app messages remain available. Failed/queued messages can be inspected in the `notifications` table (`attempts`, `first_attempt_at`, `next_attempt_at`, `provider_id`, `last_error`). Reconcile ambiguous failures in the provider dashboard before any manual retry.

References: [Resend idempotency keys](https://resend.com/changelog/idempotency-keys), [API key permissions](https://resend.com/docs/dashboard/api-keys/permissions).

## Upload limits and storage

Uploads accept raw JPEG, PNG or WebP bytes, with a 5 MB request limit and a 20-megapixel decode limit. Sharp decodes the actual content, rejects unsupported/animated inputs, rotates it, strips metadata, and writes WebP within 1600 × 1200 pixels without enlarging smaller originals. The encoded result must be at most 1 MB. SVG and arbitrary files are rejected even if the caller lies about the content type.

Only owners can upload, at most ten times per minute. Each owner has a 20 MB stored-image allowance. Images are public listing assets; their generated URLs contain no original filenames. Court saves require the uploaded image to belong to that owner. A generated foreign key prevents deleting an image referenced by a court. Unreferenced images older than a day are cleaned on that owner's next upload. `DELETE /api/images/:id` can also remove an owned, unused photo. Referenced images, including photos on historical courts, are retained.

The bytes live in PostgreSQL (PGlite locally), so deployment needs no writable image directory. This keeps the assessment self-contained. A large marketplace should move image bytes to object storage while keeping the same ownership and validation rules. Backups must include the database's image data.

Reference: [Sharp input limits](https://sharp.pixelplumbing.com/api-constructor/).

## Live updates and access control

Booking, court and user triggers increment database revision counters. Each stream checks the applicable counters every two seconds; it does not rely on an in-memory event bus, so webhook/background writes and multiple API processes can signal changes. Streams contain only query-cache names, never booking records, recipient addresses or tokens. Data is fetched again through the usual authorized API endpoints.

Public streams refresh court listings and availability. Private streams additionally refresh the signed-in user's dashboards. A private stream rechecks blocked status, session version and JWT expiry each poll and closes revoked sessions. Clients reconnect automatically; every connection begins with a refresh, recovering changes missed while disconnected. Streams rotate after 25 seconds for proxy compatibility. If streaming is unavailable, queries refresh every 30 seconds and the dashboard displays its reconnect status.

Deploy the API on a continuously running Node service, allow `text/event-stream` through the Next.js `/api` rewrite, and disable proxy buffering for those responses. The API sends `X-Accel-Buffering: no` and `Cache-Control: no-cache, no-transform`. Keep the image request limit at least 5 MB on your proxy. Verify both behaviors on the chosen live host; local tests cannot guarantee a host's proxy configuration. For large traffic, replace per-connection database polling with a shared pub/sub service.

## Documents

Receipts require an existing verified payment row. The player, that court's owner and an administrator can download them; everyone else receives a not-found response. Amounts come from the payment record, not request parameters or the court's current price. Refunded payments show the original amount, full refund and zero net paid. Every PDF is labeled as a Stripe sandbox receipt, not a tax invoice. PDFKit handles PDF generation ([documentation](https://pdfkit.org/docs/getting_started.html)).

Calendar exports use the same ownership checks and require an approved/completed booking. Text is escaped and UTF-8 lines are folded according to iCalendar conventions. The game's start is converted from Asia/Dhaka to UTC so calendar applications display the correct local time. Calendar downloads are files, not a subscribed calendar feed; subsequent changes are visible in Courtly and notifications.

## API additions

| Method | Path                             | Access                                                    |
| ------ | -------------------------------- | --------------------------------------------------------- |
| POST   | `/api/images`                    | Owner; raw JPEG/PNG/WebP body and allowed Origin          |
| GET    | `/api/images/:id`                | Public image                                              |
| DELETE | `/api/images/:id`                | Owner of an unused upload                                 |
| GET    | `/api/notifications?page=1`      | Own history, 20 per page                                  |
| PATCH  | `/api/notifications/:id/read`    | Own notification                                          |
| PATCH  | `/api/notifications/preferences` | Own preference; `{ "email": false }`                      |
| GET    | `/api/events/public`             | Public listing/availability stream                        |
| GET    | `/api/events`                    | Authenticated stream                                      |
| GET    | `/api/bookings/:id/receipt`      | Booking participant or admin; verified payment required   |
| GET    | `/api/bookings/:id/calendar`     | Booking participant or admin; approved/completed required |

All mutations still require the configured Origin. Only the upload endpoint accepts image content types; other mutations continue to require JSON.

## Verification

`npm --prefix server test` covers upload validation and ownership, notification transaction rollback and pagination, payment idempotency, receipt permissions, calendar times/escaping, email retry payloads and preferences, and SSE updates/revocation. Email tests inject a fake provider; they do not send mail. Payment tests use a Stripe test double, not an actual sandbox account.

`npm --prefix client run test:e2e` runs Chromium against a disposable seeded database with payments unconfigured. The bonus scenario uploads a photo through the UI, reloads it, creates a booking from a second browser, observes live owner/anonymous updates within ten seconds, persists read/preferences, and checks mobile layout. Run frontend type checking and a production build as documented in the README.

Real Resend delivery, real Stripe/Google account acceptance and public deployment still require your account configuration. No provider credentials are committed.
