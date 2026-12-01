# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Singapore students, roughly 13 and older, from PSLE through O-Level, N-Level and A-Level (including students in Singapore's secondary and junior-college system). They arrive on laptops and phones, often during breaks, commutes or procrastination. Parents are a secondary audience (the home page has a Student/Parent switcher). Moderators and admins are a small trusted group who use the same site to review and manage content.

## Product Purpose

Grade Delusion is a student community and entertainment brand. The public site holds memes, a delusion generator, a deliberately unscientific delusion test and an exam countdown. The community lets signed-in students post short text "delusions" (up to 500 characters), react, comment and report. A human moderator approves every post before it is public. Success means students enjoy returning, post and react, and moderators can keep the space safe without friction.

## Positioning

A student internet community with Singapore school humour as its native language (PSLE, TYS, prelims, tuition, cher), where every post is read by a human before it appears. Neighbouring social networks cannot truthfully claim both the local school culture and pre-moderation.

## Operating Context

- Desktop and laptop browsers are the primary surface; phones and tablets must work fully.
- Two surfaces share one brand: the marketing site (loud, playful) and the platform (community, account, admin), which is where people read, write and review.
- Posts are plain text only. Some members are minors, so community pages stay out of search results by design.
- Admins and moderators work in the same app: a review queue, reports, users, an audit log, reconciliation and platform settings.
- Release state: the read-only beta has ended; registration and participation are switched by admin settings stored in the database, not by release gates.

## Capabilities and Constraints

- Existing features (all must keep working): sign-up with reCAPTCHA, sign-in/out, password reset, email verification, first-sign-in consent (age, terms, privacy), admin-created accounts with temporary passwords, posts, comments, reactions, reports, notifications, profiles, settings, light and dark themes, moderation, user management, audit log, reconciliation, platform settings.
- Do not change server actions, auth contracts, the database schema, legal wording, security headers or the CSP without explicit approval.
- The CSP allows scripts and frames only from the site and Google reCAPTCHA. No third-party analytics, fonts or scripts.
- Fonts must be self-hosted (via `next/font`).
- Private and admin routes stay `noindex`. Community pages stay `noindex` unless the owner decides otherwise.
- Draft beta legal wording is intentionally not shown (`legal.betaWordingApproved` is false). Legal text is not to be edited.
- Undecided: whether community pages should ever be indexable; the placeholders in `lib/site.ts` (site URL and Grade Solution details) and the template text in the root `SECURITY.md`.

## Brand Commitments

- Name: Grade Delusion™. Tagline: "All students only have delusions." Supporting line: "100% confidence. 0% evidence."
- Yellow is the recognisable brand colour and stays; the wordmark and the Anton display face stay.
- The marketing site keeps its existing playful personality.
- Handles: Instagram @gradedelusion, YouTube @gradesolutionsg.
- Grade Solution is the parent brand and is referenced only where it already is. Do not introduce more Grade Solution branding, and do not make the site feel like a tuition centre or school portal.
- Direction approved by the owner: a modern interface with a "marked-up school paper" idea carried by subtle red-pen details. It must not look like an actual worksheet or exam paper.

## Evidence on Hand

- Real copy and content: `lib/content.ts`, `lib/beta/content.ts`, `lib/delusions.ts`, the content pages and the blog articles.
- Licensed fonts already in use are listed in `public/licenses/`.
- No testimonials, usage statistics or user-activity figures exist or may be invented. The live community currently has very few posts, so designs must hold up when the feed is nearly empty.

## Product Principles

1. The reader comes first. Short posts get a comfortable reading experience with density that comes from content, not from boxes around everything.
2. Humour is a feature, not decoration. Personality lives in copy, the wordmark, the toys and a few precise details, not in ornament on every surface.
3. Trust is part of the brand. Pre-moderation, consent and privacy are visible and plainly stated, and nothing in the redesign weakens them.
4. Safe operation beats cleverness in staff tools. Destructive actions are deliberate, reversible where possible and clearly labelled.
5. One coherent product. Marketing and platform feel like the same place, with different amounts of volume.

## Accessibility & Inclusion

Target WCAG 2.2 AA: visible focus, keyboard operation, 4.5:1 text contrast in light and dark, 44px touch targets, reduced-motion support, and meaning never carried by colour alone. Many users are minors using shared or school devices, so the site must work without JavaScript-only content where practical and stay readable at 200% zoom.
