# Authentication setup

Built on **Better Auth** (`lib/auth/create.ts`). Email + password only, e-mail verification required.

## What users get

- Register in **two steps** (`lib/services/signup.ts`): (1) a display name and an e-mail address, nothing else → a *pending*
  account and an e-mailed link; (2) the **owner of the mailbox** opens the link, chooses a password (≥ 10 chars), confirms
  "I'm 13 or older" and accepts the Terms and Privacy Policy → the account is verified. They create
  the password on that page (typed twice, checked on the server) and are then signed in through Better Auth's ordinary sign-in.
- **No password exists, for anyone, until the mailbox owner chooses one.** A pending account has no credential row at all, so
  nobody can register someone else's address and hold its password (the "pre-account-takeover" attack). Registering the same
  address again never changes the pending account (not even the name); it just e-mails another link.
- **No session exists until the account is completed.** Signing in to a pending account fails exactly like an unknown address.
- Sign in / out, password reset by e-mail (link valid 1 hour, single use; resetting signs out every device), change
  password, see and revoke signed-in devices, delete the account (needs the password).
- Roles `user`, `moderator`, `admin`, held on the `user` row. Only server code changes them.
- Suspension (timed, ≤ 90 days) and permanent bans. Suspending ends every session immediately; a timed suspension
  lapses by itself.

## How it is locked down

| Concern | What the code does |
|---|---|
| Registration | Better Auth's `/sign-up/email` HTTP route is **disabled**, and in production its server-side function refuses every caller. `signUpAction` runs the checks (honeypot, "registration open" switch, 6/hour per IP, 3/hour per address, display-name rules, reCAPTCHA) and creates a **pending** account: a user row with **no credential**, unverified, no age or Terms recorded. The response is identical for a new, pending and already-registered address. |
| Finishing or rejecting | The link opens `/complete-sign-up?token=…`. Rendering it is a **pure read**, so scanners and link previews are harmless. It asks "Did you personally create this account?". **Yes** leads to choosing a password (`completeSignUpAction`); **"I didn't create this account"** deletes the pending account and all its links (`rejectSignUpAction`), and can never touch an account that has a password. The question is a UX safeguard, not the security control: that is the absence of any password until the mailbox owner sets one. |
| Completion tokens | 256-bit random, stored **only as a SHA-256 hash** under `complete-signup:<hash>` in the `verification` table. Single use, 24 hours, 10 attempts per link per hour. Not interchangeable with password-reset tokens. All links for an account die with the first completion or rejection. |
| Older unconfirmed sign-ups | Accounts self-registered **before** this flow hold a password chosen by the registrant, who may not own the mailbox. No link can confirm them any more (`VERIFICATION_LINK_RETIRED`). **Forgot password** is the way in: it proves the mailbox, replaces the password and clears the registrant's 13+/Terms ticks. Manual verification by an admin also removes that password. |
| Account enumeration | Signing up with an existing address looks identical to a new one (the owner gets an e-mail instead). Wrong password and unknown account give the same error. Password-reset requests always answer the same. E-mail is sent in the background, so timing doesn't leak either. |
| Privilege escalation | `role`, `banned`, `banReason`, `banExpires` are `input: false` (clients can't set them). `/update-user` and every `/admin/*` HTTP route of the admin plugin are **disabled**: roles and bans change only through our services, which re-check the actor's role on every call. A member can never grant themselves anything. |
| Sessions | HttpOnly, SameSite=Lax cookies (`Secure` in production), 14-day expiry, **no cookie cache**: bans and role changes apply on the very next request. |
| CSRF | Better Auth's origin check and Fetch-Metadata check are pinned **on** (it skips them when `NODE_ENV=test`, so they're set explicitly). Next.js server actions also verify the request origin. |
| Rate limits | Better Auth's limiter, stored in the database (shared across serverless instances): sign-in 10/min, reset and verification mail 5 per 10 min, etc. Application actions have their own limits (see `ADMIN.md` → Settings). |
| Last admin | An admin can't change their own role or delete their account if they are the only admin. |
| Telemetry | Off. |
| `dash()` / `@better-auth/infra` | Installed **only when `BETTER_AUTH_API_KEY` is set** (pinned `0.4.31`). The plugin registers ~90 `/dash/*` and `/events/*` routes, including `execute-adapter` (read/write any table), `impersonate-user`, `set-password`, `delete-user` and `export-users`, gated only by a JWT from Better Auth's servers, so they bypass our roles and audit log. Therefore an **allowlist** (`lib/auth/infra-surface.ts`) leaves two read-only routes reachable, `GET /dash/validate` (ownership check) and `GET /dash/config` (plugin settings, with the API key scrubbed); the route handler 404s everything else and the same paths are also in Better Auth's `disabledPaths`. `tests/auth/infra-dash.test.ts` enumerates every registered route. Don't widen the allowlist without reviewing what the route returns or changes. |

## Creating the first admin

The very first admin can't be created from inside the app (that would be a back door). Do it once, deliberately:

1. Sign up normally in the app, open the e-mailed link, choose a password (and confirm 13+ / Terms), then sign in.
2. Promote that account from your machine. **Locally, stop `npm run dev` first** (the embedded database is
   single-process; the command refuses with a clear message if another process has it open, then start dev again):

   ```bash
   # Local:
   npm run admin:promote -- you@example.com
   # Production database (needs your explicit decision):
   DATABASE_URL="postgres://…" npm run admin:promote -- you@example.com --confirm <host>
   ```

3. The change is written to the audit log. From then on, admins manage roles in **Admin → Users → the person → Role**.

## E-mail (needs you: an external account)

1. Create a Resend account, and add + verify a **domain you own** (SPF and DKIM DNS records). Resend can't send from
   `*.vercel.app`, and its shared test sender only reaches your own address.
2. Create an API key; set `RESEND_API_KEY` and `EMAIL_FROM` in Vercel.
3. After deploying, sign up with a real address and confirm the message arrives (check spam the first time).

## Changing auth behaviour

All options are in `lib/auth/create.ts` with comments explaining each security decision. The integration tests in
`tests/auth/auth.test.ts` run the real library against a real Postgres engine; run `npm test` after any change.
