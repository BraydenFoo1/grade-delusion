# Grade Delusion: design direction and visual specification

Status: **approved and implemented in part** (see "Implementation notes" at the end).
Product truth lives in [`PRODUCT.md`](../PRODUCT.md). This file records the visual decisions.

## 0. Corrections to the discovery report

- The admin area **already has a sidebar** (`admin/layout.tsx`, 14rem left rail with live counts). The redesign refines it; it does not add one.
- Posts are plain text and capped at **500 characters**, so a feed item is a short note, not an article. The feed layout below is built around that.

## 1. Direction: "marked-up school paper", kept modern

The idea is a quiet paper-like surface that a teacher has gone over with a red pen. The pen is a **language for meaning** (approved, needs a look, this one matters), not a theme.

What it is:
- A calm warm-paper canvas, clean ink typography, and generous, even rhythm.
- **Red pen used as an accent for state and emphasis**, sparingly.
- Yellow stays as the recognisable brand colour and the primary-action colour.

What it is not (the owner's constraints):
- It must not look like a worksheet or exam paper: **no ruled-line backgrounds, no margins drawn down the page, no exam-paper headers, no "Name: ____" fields, no lined-paper textures behind content.**
- The serif is not applied across the interface, only to post bodies.
- Red pen is not used as decoration on every screen.

### Pen budget (the rule that keeps it subtle)
- At most **one pen flourish per viewport** on a platform page, two on a marketing page.
- Pen marks never sit on body text or form fields. They live in margins, next to labels, beside state.
- Every pen mark has a job. Allowed uses:

| Use | Mark | Where |
|---|---|---|
| "A human read this" | small hand-drawn tick | once in the community header; and on the user's own "approved" status in My submissions |
| Moderator feedback | margin note in pen colour, handwriting face, with a short underline | rejection reasons in My submissions; removal notices |
| Selected state | a short pen underline under the active filter | feed filters, admin nav (replaces heavy borders) |
| Errors | pen-red text with a small cross, never colour alone | forms |
| Moments of fun | one scribble or circle | 404 page, empty feed, results of the delusion test (existing stamp stays) |

Nothing else gets a pen mark. Marks are inline SVG, a few hundred bytes each, and `aria-hidden`.

## 2. Colour

Existing brand values are kept. New values are the pen and a quieter paper-line neutral. Contrast was computed (WCAG ratio):

| Token | Light | Dark | Notes |
|---|---|---|---|
| `--gd-paper` | `#fffdf5` | `#0f0e14` | page |
| `--gd-surface` | `#ffffff` | `#1a1921` | raised panels, inputs, dialogs only |
| `--gd-sunken` | `#f6f1dd` | `#14131a` | sidebars, table headers |
| `--gd-ink` | `#0b0b0f` | `#f6f3e7` | text (17.3:1 dark) |
| `--gd-muted` | `#55524a` | `#b4b0a4` | 7.7:1 / 8.9:1 |
| `--gd-rule` | `rgb(11 11 15 / .16)` | `rgb(246 243 231 / .16)` | dividers (replaces 2px ink borders) |
| `--gd-sun` | `#ffe11a` | `#ffe11a` | brand yellow; text on it is `#0b0b0f` (15:1) |
| `--gd-pen` | `#c4202c` | `#ff7a7a` | red pen: 5.7:1 on paper, 5.2:1 on sunken, 7.6:1 dark |
| `--gd-hot` | `#ff2d87` | same | marketing accent and fun only, not for text |
| `--gd-volt` | `#2b4dff` | same | marketing accent; links use `#1d3bd6` / `#9db0ff` |
| `--gd-mint` | `#3ef0a6` | same | success fill, with ink text |

- Yellow roles: primary button, wordmark chip, announcement banner, marketing hero and closing section, and the **highlighter** behind the active navigation item. It is not a page background on the platform.
- `--pf-*` and `--ink/--paper` become **aliases** of `--gd-*`, so migration is incremental and nothing breaks mid-way.
- Pink and blue are not used as fills for content on the platform.

## 3. Typography

| Role | Face | Where |
|---|---|---|
| Display | **Anton** (existing) | page titles, wordmark, marketing headlines |
| UI and body | **Space Grotesk** (existing) | interface, forms, tables, comments |
| Post text | **Literata** (new, self-hosted via `next/font/google`) | post bodies in the feed, post detail and the user's own submissions, nothing else |
| Hand | Caveat (existing) | pen margin notes only, platform; marketing keeps its current use |
| Marker | Permanent Marker (existing) | marketing only, unchanged |

### Font choice: Literata
- Designed for sustained screen reading, with an optical-size axis, so short posts look crisp at 18px and longer ones stay comfortable.
- Warm and contemporary, not "old book". Next to Space Grotesk it reads as a deliberate editorial pairing.
- Open Font License; it's available through `next/font/google` (verified in the installed Next.js font data: variable `opsz` and `wght`, normal and italic). Next downloads it at build time and serves it from our own domain, so the CSP and "no external fonts" rule are unchanged. The licence text will be added to `public/licenses/` like the other fonts.
- Alternatives considered: **Source Serif 4** (very safe, slightly more formal) and **Newsreader** (more literary, lighter colour). Literata is my recommendation; Source Serif 4 is the fallback if you prefer a more neutral feel.
- Cost control: load only the roman 400 and 600 weights plus italic 400, `subset: latin`, `display: swap`, and attach the font **only in the platform layout**, so the marketing pages don't download it.
- Coverage note: Literata has no CJK glyphs. Posts containing Chinese, Malay or Tamil script will fall back to the system serif or sans, which is acceptable; I'll set the fallback stack explicitly so line heights don't jump.

### Scale (desktop, rem)
`12 / 14 / 16 / 18 / 22 / 28 / 40 / display clamp`. Post body is 18px (19px on the detail page) at line-height 1.6, measure about 62 to 68 characters. UI text is 15px to 16px. No all-caps tracked labels, and no numbered eyebrows above headings.

## 4. Shape, depth and spacing

- Radius: **4 / 8 / 12px**, nothing above 12 on platform surfaces (the current `rounded-[2rem]` is marketing-only).
- Borders: 1px `--gd-rule` for structure; **2px ink only on the primary action and on inputs when focused**.
- Offset hard shadow: reserved for the primary button and for **one featured element per page**. It disappears from post cards, list items and admin tables.
- Surfaces: lists divided by hairlines instead of a card per item. Cards appear for genuinely separate objects (composer, auth form, dialogs, stat tiles).
- Spacing: 4px base; page sections 32 to 48px apart on the platform.
- Breakpoints: 640 / 960 / 1280 / 1600. Content max widths: reading 40rem, platform shell 80rem (up from 72rem), admin 88rem, marketing sections 80rem.

## 5. Shared components (platform)

- **Header**: same height (64px), 1px bottom rule instead of 2px, wordmark left, nav items with a yellow highlighter under the active item, theme toggle, bell, account menu. Search moves into the header on desktop (opens `/community?q=`, the same GET form).
- **Buttons**: one shape. Primary = yellow with ink border and small offset shadow; secondary = outlined; ghost; danger uses pen red with a text label, never colour alone. 44px minimum height retained.
- **Chips and filters**: text with a pen underline when selected (no pill fill). They remain links and keep `aria-current`.
- **Avatar, badge, time, empty state, pagination, toast**: restyled to tokens; behaviour unchanged.
- **Focus**: 3px outline, offset 2px, `--gd-focus` (volt in light, yellow in dark), never removed.
- **States**: loading skeletons use sunken fill, not shimmer; `prefers-reduced-motion` disables all non-essential motion; empty states state what happened and give one action.

## 6. Page specifications

### 6.1 Homepage `/` (marketing, personality kept)

Today: eleven full-bleed sections, each with 96 to 128px of vertical padding and its own large headline, alternating paper, ink, volt and yellow. It reads as a sequence of separate pitches.

Changes:
- **Structure and copy stay.** Hero, marquee, what-is, levels, feed, generator, test, countdown, Grade Solution note, explore, socials all remain, along with every easter egg and the Student/Parent switcher.
- **Pacing**: section padding drops to about 64 to 88px; headlines drop one step in size; the dark and colour bands are kept but there are fewer back-to-back, so the page has a rhythm rather than a stripe pattern. Order stays the same unless you ask otherwise.
- **Hero** (desktop): two columns, wordmark and tagline left, the existing speech-bubble stack right, fitted to roughly 80vh so the next section is visible. The yellow stays here. The pink blob is simplified.
- **Navbar**: one row, links grouped ("The toys": generator, test; "Read": memes, blog; "Community"), single primary "Join" action. The mobile menu behaviour is unchanged.
- **Community teaser** inside the existing explore area: a plain link block to `/community` with the human-moderated promise. No fake posts or counts. (Showing live posts on the home page would make it dynamic and is **not** proposed.)
- **Pen**: one red tick on "every post is read by a human" and nothing else on this page. The marketing site's marker and stamp styling remain its own personality.
- **Footer and Grade Solution section: not changed** beyond token substitution where colours are already variables.

### 6.2 Community feed `/community` (desktop primary)

Layout at 1280px and above (three zones, one reading column):

```
| left rail 13rem | feed column 40rem        | right rail 17rem   |
| search          | Community  [Write one]   | Write panel        |
| Categories      | ─────────────────────    |  (composer link)   |
|  All            | Author · 6d · Exams      | How it works       |
|  Exams          |   post text, serif       |  ✓ read by a human |
|  Studying …     |   😭 3  💀 1  🧠 0  🔥 2 |  before it appears |
| Sort            |   2 comments    Report   | Community rules    |
|  Newest         | ─────────────────────    | (link, unchanged)  |
|  Most reacted   | next post                |                    |
```

- Posts are **a divided list, not boxed cards**: author line (avatar, name, time, category), post body in Literata 18px, then a quiet action row (reactions, comments, report). Hairline between posts; hover shows a faint sunken background; the whole post links to the detail page except the interactive controls.
- Left rail is sticky. It contains the existing search form, the four categories, and the two sorts. All are the same links and GET parameters as today, with identical URLs and `aria-current`.
- Right rail is sticky and contains the composer entry (link to `/submit`), the one-line explanation of moderation with the pen tick, and a link to the community rules (`/terms#community`, unchanged). No statistics, since none can be fabricated.
- 960 to 1279px: right rail collapses into a strip above the feed. Below 960px: rails disappear; search stays at the top; categories become a horizontally scrolling underline tab bar; the existing bottom tab bar stays.
- Empty and near-empty feed (the real situation today): a single honest empty state in the feed column with one action; rails stay, so the page never looks broken.
- `loading.tsx` gets a skeleton matching the list; pagination keeps its links.

### 6.3 Post detail `/community/[id]`

- Two zones on desktop: reading column (40rem) plus a quieter right rail with the author (link to profile) and "more in <category>" using data the page already loads. If that data is not already fetched I will leave the rail out rather than add queries.
- The post is large: Literata 19px / 1.65, author line above, reactions and report below with the same controls as today.
- Comments below as a **threaded list**: a thin vertical rule marks reply depth (1px, two levels visible on mobile), sans-serif body, small author line, delete and report in an overflow-style row that remains keyboard reachable. Removed comments keep their existing placeholder, in muted text.
- Comment composer pinned at the end of the thread, plain bordered textarea (this is a real input, so it gets the 2px focus border).
- Pen: one margin note at most (for example a removed-by-moderator notice).

### 6.4 Authentication (sign-in, sign-up, forgot, reset, check-email)

Today: a single `max-w-md` card centred on an empty page.

- **Two-column on desktop** (at 960px and above): the form on one side; on the other, a calm brand panel on a yellow field with the wordmark, the tagline "All students only have delusions." and three plain facts that are already true and already on the site ("Read by a human moderator before it appears", "Your e-mail stays private", "13 and over"), all taken from the existing Privacy and Terms copy, not new claims. Single column below 960px, with the brand panel reduced to a slim yellow strip at the top.
- The form is a plain surface with labelled fields, helper text beneath, errors beside the field (pen-red text with a cross icon and `aria-describedby`), and a single primary action.
- **Unchanged behaviour**: same fields and names, same `signUpAction` payload including `captchaToken`, same reCAPTCHA component mount and sizing, same honeypot, consent checkboxes and links, same password show/hide, same redirects and `next` handling. The reCAPTCHA iframe gets a fixed-height container so the layout doesn't shift.
- The temporary-password and first-sign-in consent flows get the same form styling and no logic changes.
- Pen: the tick beside the consent block heading is not used; errors are the only pen use here.

### 6.5 Admin `/admin/*`

Mode is **operate**: clarity, scanability and safety over personality.

- Keep the left rail (14rem), restyled: hairline divider, sunken background, active item with a yellow highlighter bar and `aria-current`; live counts for the review queue and reports shown as plain numerals with a text label for assistive tech.
- Content area up to 88rem. Page header: title, one-line purpose, primary action right.
- **Tables**: dense, 40px rows, sticky header, hairline row dividers, right-aligned numerics, status as text plus a small mark (never colour alone). Row actions are plain buttons; keyboard order matches reading order.
- **Review queue**: two-pane on desktop (list left, selected post and decision panel right) with approve and reject as clearly different buttons separated by space, reject requiring its existing reason input.
- **Dangerous actions** (suspend, role change, delete, create account, verify e-mail, reconciliation): never yellow primary. They use outlined danger buttons that open a confirm dialog naming the target and the effect; the confirm button is never the default focus. Existing server-side checks and audit logging are untouched.
- Overview: the existing chart restyled with tokens and a text alternative; stat tiles are the one place cards are appropriate.
- Pen: pen red for the rejection reason field label and for open-report counts, nothing else.

## 7. Responsive and accessibility rules

- Desktop first, validated at 1600, 1280, 1024, 768 and 390. No horizontal overflow at any of them; text reflows at 200% zoom.
- Touch targets 44px; the mobile bottom tab bar stays, with safe-area padding and no content hidden behind it.
- Contrast figures above are the minimum; dark mode uses the same tokens through `light-dark()`.
- All pen marks are decorative (`aria-hidden`) and every meaning they carry is also in text.
- Reduced motion: no hover tilt or reveal animation; the existing `reveal` content must be visible without JavaScript.
- Existing e2e and axe tests keep passing; accessible names and roles stay stable so they don't need rewriting.

## 8. What stays untouched

Server actions, services, auth, database schema and migrations, CSP and security headers, `robots`/`sitemap`/`noindex` rules, legal wording on `/privacy` and `/terms` (layout and typography only), the marketing footer and the platform footer (token substitution only), Dash and Better Auth configuration, and every easter egg.

## 9. SEO and GEO notes (to carry into implementation)

- Keep one `h1` per page and a clean heading order; the redesign moves visual size, not structure.
- Community, profile, auth and admin pages stay `noindex`. No private content is added to the sitemap.
- `llms.txt` already exists; it will be reviewed for accuracy only (the file lists the home page as "public beta" and the countdown dates), with edits proposed rather than made.
- `lib/site.ts` still has "TODO" placeholders and `SECURITY.md` is GitHub's template. These are noted for you, not changed.

## 10. Decisions for you

1. Literata, or Source Serif 4 as the safer, more formal alternative?
2. Is the proposed auth brand panel (three existing-copy facts on yellow) acceptable, or should auth stay single-column?
3. Should the home page stay fully static (my recommendation), or do you want a live "latest approved posts" strip later (this would make it dynamic)?
4. May the admin review queue become a two-pane layout? It is purely a layout change using the same actions.

## 11. Implementation order once approved

1. Tokens and aliases, Literata font, `platform.css` primitives.
2. Platform shell (header, rails, footer tokens only).
3. Community feed, post detail, composer, comments.
4. Authentication pages.
5. Member pages (dashboard, submissions, notifications, activity, settings).
6. Admin.
7. Marketing home, content pages, legal pages (typography only).
8. Verification: typecheck, unit tests, build, Playwright and axe, viewport screenshots, then a critique pass.

## 12. Implementation notes (what was built, and where it differs from the plan)

Decisions approved: Literata, auth brand panel, static home page, review-queue layout.

Built:
- Tokens: `--gd-*` in `app/(platform)/platform.css`, with `--pf-*` as aliases. Buttons, chips, badges, inputs, notices, tables, skeletons and the pen utilities (`.pf-tick`, `.pf-note`, `.pf-rail-item`) are restyled there, so every platform screen picks up the new look.
- Literata is loaded in `app/(platform)/layout.tsx` only (roman, variable weight, latin subset), licence in `public/licenses/Literata-OFL.txt`. It is used for post bodies (feed, detail, profile, my submissions, review queue) and the composer textarea.
- Shell: 80rem width, 1px header rule, yellow highlighter on the active nav item.
- Community feed: three zones (filter rail, 40rem feed, "how posts get here" rail), posts as a divided list. Post detail and profile lists use the same card-less post.
- Auth: two-column layout with the yellow brand panel (existing Privacy copy only), form logic unchanged.
- Admin: sunken sidebar with yellow active item and pen-red counts; the review queue is a two-column row (post on the left, decision controls on the right).
- Marketing: section padding reduced about 25 to 35%, hero shortened, headline scale lowered, three bounce easings replaced. Content, order and easter eggs unchanged.
- New root `not-found.tsx` (unmatched URLs previously showed the stock black Next.js 404) with one pen-red circle.

Differences from the plan:
- Search stayed in the feed's left rail instead of moving to the header (keeps one GET form and the existing test hooks).
- Below 1280px the right rail sits under the feed rather than above it; below 960px the rails become horizontal scrollers.
- The "read by a human" mark in the feed rail uses the plain ink check icon, so the feed carries a single pen mark (the selected category underline).
- Literata italic is not loaded (posts are plain text).
- The post-detail right rail was not added (it would need extra queries).
- The review queue is a two-column row per post rather than a selectable list and detail pane; it needs no client state and keeps every action as it was.

Not changed: footer content and legal wording (only the footer container width follows the new shell), server actions, services, auth, schema, CSP.
