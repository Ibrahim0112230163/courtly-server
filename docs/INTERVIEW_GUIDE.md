# Courtly: interview-এর আগে বোঝার গাইড

এই গাইড মুখস্থ করার জন্য নয়। প্রতিটি অংশের code খুলে request কীভাবে চলছে, নিজের ভাষায় বোঝানোর প্রস্তুতি নাও।

## ১. Project কী সমস্যা সমাধান করে?

খেলার মাঠ বা কোর্ট বুক করতে ফোন করা, সময় জেনে নেওয়া, payment করা ও confirmation পাওয়ার কাজগুলো এক জায়গায় আনে। Player বুক করেন, Owner নিজের court ও booking পরিচালনা করেন, Admin users ও payments দেখেন।

## ২. একটি request কীভাবে যায়?

```text
Browser component
  → fetch('/api/courts')
  → Next.js rewrite
  → Express route
  → parameterized SQL
  → PostgreSQL
  → JSON response
  → TanStack Query cache
  → React UI
```

`client/src/lib/api.ts` common fetch function। `client/next.config.ts` request API server-এ পাঠায়। `server/src/app.js` middleware ও routes যুক্ত করে। `server/src/db.js` connection ও transactions সামলায়।

## ৩. JWT থাকলেই কি সব করা যায়?

না। Authentication বলে **কে request করছে**। Authorization বলে **সে এই কাজ করতে পারবে কি না**।

`authenticate` JWT যাচাই করে, database থেকে user পড়ে, blocked status এবং session version পরীক্ষা করে। `allow('owner')` owner ছাড়া অন্য role আটকে দেয়। এরপর query-তে `owner_id = currentUser.id` দিয়ে ownership যাচাই হয়। Frontend-এর button লুকানো security নয়; server-ই সিদ্ধান্ত নেয়।

Token `HttpOnly` cookie-তে থাকে, তাই JavaScript সরাসরি পড়তে পারে না। কিন্তু browser cookie নিজে পাঠায়; সেই কারণে state-changing request-এর `Origin` ও JSON content type যাচাই করি। Password bcrypt দিয়ে hash হয়; plaintext password database-এ রাখি না।

## ৪. দুইজন একই slot একসঙ্গে বুক করলে কী হয়?

শুধু “আগে query করে দেখি slot খালি কি না” যথেষ্ট নয়। দুইটি request একই সময় খালি দেখতে পারে। Database-এর partial unique index `(court_id, play_date, hour)`-এ একটিমাত্র active booking রাখতে দেয়। এক request সফল হয়, অন্যটি conflict পায়। Cancelled booking index-এর বাইরে, তাই slot আবার বুক করা যায়।

`server/src/schema.sql`-এ index দেখাও। `server/test/api.test.js`-এ simultaneous reservation test চালাও।

## ৫. Transaction কেন?

Booking cancel হলে booking status ও payment record দুটোই সামঞ্জস্যপূর্ণ থাকতে হবে। Transaction সফল হলে সব database change commit হয়; কোনো error হলে rollback হয়। `FOR UPDATE` একই booking নিয়ে দুইটি পরিবর্তন একসঙ্গে হওয়ার সময় row lock দেয়।

Stripe database transaction-এর অংশ নয়। তাই payment/refund requests-এ idempotency key লাগে: retry হলেও একই business action দ্বিতীয়বার তৈরি হবে না। Checkout attempt-এর timestamp আগে persist করি; external payment তৈরি হওয়ার পর process crash করলে slot ভুল করে available হয় না। এই version-এ খুব বিরল unresolved attempt operator-কে reconcile করতে হয়। Production-এ queue/outbox দিয়ে recovery আরও ভালো করা যায়।

## ৬. Success page দেখালেই কি payment হয়েছে?

না। URL browser থেকে বদলানো যায়, আর payment-এর পর user tab বন্ধও করতে পারেন। Stripe-এর signed webhook অথবা server থেকে retrieved session যাচাই করে payment confirm হয়। Amount, currency, session ID ও booking metadata মেলে কি না দেখা হয়। Duplicate webhook এলেও একটিমাত্র payment row তৈরি হয়।

## ৭. Google login কীভাবে কাজ করে?

Google button একটি ID token দেয়। Frontend সেটা Express-এ পাঠায়। Google-এর official library দিয়ে token যাচাই করা হয়। Client ID অন্য app-এর token ব্যবহার ঠেকায়। Google `sub` account identity হিসেবে ব্যবহৃত হয়। এরপর আমাদের server নিজের JWT session দেয়—Google token-কে application session হিসেবে ব্যবহার করি না।

## ৮. Search/filter client-এ করিনি কেন?

সব court browser-এ পাঠালে data বড় হলে ধীর হবে। Server query-তে search, filters, sort, limit ও offset প্রয়োগ করে। SQL parameters input-কে query structure থেকে আলাদা রাখে। Sort column parameter করা যায় না বলে whitelist থেকে fixed SQL নির্বাচন করি।

## ৯. Money ও time

Money integer cents: `$24` database-এ `2400`। Floating-point rounding এড়ানো যায়। সব court Dhaka timezone-এ। Browser যে দেশে আছে তার timezone দিয়ে booking সময় নির্ধারিত হয় না। Booking price server নির্ধারণ করে; request-এ পাঠানো price বিশ্বাস করা হয় না।

## ১০. Delete কেন soft delete?

Court বা booking সরালেও payment history ও references হারানো উচিত নয়। `deleted_at` বসিয়ে public listing বা personal history থেকে লুকাই। Cancelled booking player মুছতে পারেন, কিন্তু admin-এর payment record থাকে। Active booking থাকলে court delete বন্ধ।

## ১১. গুরুত্বপূর্ণ file map

| File                                       | দায়িত্ব                                            |
| ------------------------------------------ | ------------------------------------------------- |
| `server/src/index.js`                      | Start, migration, demo seed, reconciliation timer |
| `server/src/config.js`                     | Environment ও production checks                   |
| `server/src/db.js`                         | PostgreSQL/PGlite adapter ও transactions          |
| `server/src/schema.sql`                    | Tables, relations, constraints, indexes           |
| `server/src/auth.js`                       | Register/login, Google, JWT, roles                |
| `server/src/courts.js`                     | Court CRUD ও listing queries                      |
| `server/src/bookings.js`                   | Ownership ও booking lifecycle                     |
| `server/src/payments.js`                   | Stripe checkout, webhook, expiry, refund          |
| `server/src/dashboard.js`                  | Stats, admin users ও payments                     |
| `client/src/components/providers.tsx`      | Auth state ও query cache                          |
| `client/src/components/court-explorer.tsx` | URL-driven search/filter/pagination               |
| `client/src/components/court-detail.tsx`   | Availability, reserve ও checkout                  |
| `client/src/components/dashboard.tsx`      | Role guard, menus, stats ও actions                |
| `client/src/components/court-editor.tsx`   | Court create/update form                          |
| `client/src/components/booking-list.tsx`   | History, reschedule, cancel ও remove              |

## ১২. Interview-এ ছোট demo

1. Player login করে court search ও booking দেখাও।
2. অন্য player দিয়ে একই slot বুক করার conflict দেখাও।
3. Configured Stripe sandbox-এ payment করে Owner দিয়ে approve করো।
4. Admin দিয়ে user block করে আগের session কাজ না করার বিষয়টি দেখাও।
5. API tests চালাও ও unique index explain করো।

সৎভাবে limitations বলো: Google/Stripe credentials ছাড়া integration end-to-end চালানো হয়নি; local API tests payment gateway double ব্যবহার করে। Real-money marketplace, payout, email verification, password reset ও automated crash recovery এই scope-এ নেই। নিজের test চালিয়ে verified হওয়ার পরেই readiness দাবি করো।
