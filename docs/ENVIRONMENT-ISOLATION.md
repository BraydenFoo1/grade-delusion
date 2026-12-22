# Keeping Preview and Production apart

A Preview runs unreviewed code. It must never hold Production's database, secrets or address. The code refuses to start
auth or the database when a value is missing (`tests/audit/preview-isolation.test.ts`), but it cannot tell whose
database a connection string belongs to. That separation is made in Vercel and Neon.

## What each environment should have

| Variable | Production | Preview | Development (laptop) |
|---|---|---|---|
| `DATABASE_URL` | Neon `production` branch | Neon `preview` branch, own role and password | unset (embedded database) |
| `BETTER_AUTH_SECRET` | its own random value | a different random value | unset (labelled dev secret) |
| `BETTER_AUTH_URL` | `https://gradedelusion.tech` | **unset** (uses the deployment's own address) | unset |
| `AUTH_TRUSTED_ORIGINS` | as needed | unset | unset |
| `RESEND_API_KEY` | live key | a placeholder that is not a real key. Not unset: auth won't start without a value. Resend refuses every message | unset (mail goes to `.data/outbox`) |
| `EMAIL_FROM` | live sender | any valid sender (required, but nothing is delivered) | unset |
| `RECAPTCHA_SITE_KEY`, `RECAPTCHA_SECRET_KEY` | live pair | unset, which keeps sign-up closed. To test sign-up, a separate pair that allows the Preview address | unset |
| `BETTER_AUTH_API_KEY` | optional | **unset** (test data must not go to Better Auth) | unset |
| `NEXT_PUBLIC_RECAPTCHA_SITE_KEY` | not read by the code: delete it everywhere | | |

## Setting it up

Do these in order. Editing a variable never changes a deployment that already exists.

1. **Neon:** create a `preview` branch with the schema only, so members' data isn't copied. Two things to fix on it straight away:
   - **Its role has Production's password.** Reset the role's password on the `preview` branch before using it anywhere.
   - **Its migration history is empty,** so `npm run db:migrate` would try to create tables that exist, and fail. Copy the rows of
     `drizzle.__drizzle_migrations` first (hash and `created_at` for each file in `drizzle/`). After that, migrate it as usual:
     `DATABASE_URL=… npm run db:migrate -- --confirm <preview host>`.
2. **Vercel → Settings → Environment Variables:** edit each shared secret so only *Production* is ticked, and leave its value alone.
   Then add new Preview values from the table. Don't use `vercel env update` on a shared variable: it changes the value in every
   environment the variable covers.
3. **Vercel → Settings → Deployment Protection:** turn on Vercel Authentication with **Standard Protection** for this project. It
   covers every deployment address except the live domains, including old ones.
4. Redeploy the Preview branch, then run the checks below.
5. Delete old Preview deployments: each one keeps the settings it was built with, including any Production credentials.
6. Rotate Production's database password and `BETTER_AUTH_SECRET` if there is any sign they leaked. A new secret signs everyone out
   and breaks unused reset links. Redeploy Production straight afterwards.

## Checking it

- `vercel env ls` for each environment: no secret appears in one row that covers both Production and Preview.
- In Neon, compare the host in Preview's connection string with Production's. They must differ. Compare hosts only; don't paste
  connection strings anywhere.
- Create a post on the Preview. It must not appear on the live site.
- In a private window, every Preview address asks for a Vercel login: the deployment address **and** the branch address.
- A password reset on the Preview delivers no e-mail, and the function log says Resend rejected the message.
