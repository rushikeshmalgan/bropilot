# Content-Security-Policy

Every response carries two policies (`lib/security-headers.ts`, added in
`next.config.ts`):

- **Enforced** (`Content-Security-Policy`): only directives that can't stop
  the app loading anything: `frame-ancestors 'none'` (nobody may put the app in
  a frame), `base-uri 'self'` and `object-src 'none'`. It can't break Clerk,
  Stripe, Sentry, Vercel Analytics or the screen viewer, because it says
  nothing about scripts, styles, images, connections or frames the app itself
  opens.
- **Report-only** (`Content-Security-Policy-Report-Only`): the full policy
  below. Browsers log what it *would* block (console messages starting with
  `[Report Only]`) and block nothing. It stays report-only until it has been
  checked in a browser while signed in, on every screen (see "Promoting it").

## Every host the app loads from

Checked on 2026-11-25 against each vendor's own CSP documentation, and in a
real browser on the sign-in and sign-up pages.

| Who | Why | Directive | Hosts |
| --- | --- | --------- | ----- |
| The app | Its pages, scripts, styles, fonts (`next/font` self-hosts them), bot faces, API routes, Vercel Analytics and Speed Insights (served from the app's own domain under `/_vercel/...`) | all | `'self'` |
| Next.js | Small inline scripts in every page | script-src | `'unsafe-inline'` (until a per-request nonce is added; `'unsafe-eval'` only in development) |
| Clerk | Its browser code and API (the "Frontend API", read from the publishable key: `<name>.clerk.accounts.dev` in development, `clerk.<your domain>` in production) | script-src, connect-src, form-action | `https://<Frontend API host>` |
| Clerk | Bot protection on sign-in and sign-up (seen in the browser probing ports 443, 8443, 18443, 2082 and 992) | script-src, frame-src; connect-src on any port | `https://*.protect.clerk.com`; `https://*.protect.clerk.com:*` |
| Clerk | Cloudflare challenge | script-src, frame-src | `https://challenges.cloudflare.com` |
| Clerk | Avatars | img-src (and connect-src, per Clerk's own default policy) | `https://img.clerk.com` |
| Clerk | Telemetry | connect-src | `https://clerk-telemetry.com`, `https://*.clerk-telemetry.com` |
| Clerk | Its runtime styles | style-src | `'unsafe-inline'` |
| Clerk | Web workers | worker-src | `'self'`, `blob:` |
| Stripe (through Clerk Billing's checkout) | Stripe.js and its card fields | script-src, frame-src | `https://js.stripe.com`, `https://*.js.stripe.com` |
| Stripe | Its API | connect-src | `https://api.stripe.com` |
| Stripe | 3-D Secure and redirect-based payment steps | frame-src | `https://hooks.stripe.com` |
| Stripe | Card brand images | img-src | `https://*.stripe.com` |
| Stripe / Clerk | Address autocomplete in checkout | script-src, connect-src | `https://maps.googleapis.com` |
| Trigger.dev | Live updates while a reply is written | connect-src | `https://api.trigger.dev`, `wss://api.trigger.dev` |
| Sentry | Browser error reports (only with a DSN) | connect-src | `https://<the DSN's host>`, for example `https://o123.ingest.us.sentry.io` |
| Daytona | The bot's screen viewer: each address is `<port>-<token>.daytonaproxy01.eu` (checked against the real service on 2026-11-25; the token is in the host name, so the viewer is framed with `referrerPolicy="no-referrer"`) | frame-src | `https://*.daytonaproxy01.eu` |
| Vercel | The toolbar on **preview** deployments only | script-src, frame-src, connect-src | `https://vercel.live` (and its websocket); production doesn't load it |

Sources: Clerk, https://clerk.com/docs/security/clerk-csp; Stripe,
https://docs.stripe.com/security/guide#content-security-policy; Vercel
Analytics and Speed Insights, https://vercel.com/docs/analytics/package and
https://vercel.com/docs/speed-insights (same-origin routes, so `'self'`);
Sentry, the DSN's own host (Sentry's docs give no wildcard).

## Permissions-Policy (enforced)

`camera=(), microphone=(), geolocation=(), usb=(), interest-cohort=()` turn
those features off for the app and every frame in it. `payment` is the
exception: `payment=(self "https://js.stripe.com")`. Apple Pay and Google Pay in
Clerk Billing's checkout use the browser's payment API from inside Stripe's
frames; the earlier `payment=()` would have turned those buttons off without
any error (card payments would still have worked).

## What is not covered, on purpose

- No `https:` (or `*`) source for scripts, connections or frames. A scheme-wide
  source would let any site's script run or any page be framed. (The earlier
  `frame-src https:` for the screen viewer is replaced by its real host.)
- No inline event handlers or `eval` in production.
- Nothing from a content network: the app bundles its own fonts and icons.

## Promoting it to enforced

1. Deploy, sign in on the live domain, and keep the browser console open.
2. Use every screen: home, a chat (send a message and watch a reply arrive),
   bot settings (Memory and Sandbox tabs), the screen panel (start the
   desktop), the pricing page and the checkout up to the card form (Stripe
   test mode), sign out and in again.
3. Every `[Report Only] Refused to ...` message names a host. If it is one the
   app needs, add it to the right directive in `lib/security-headers.ts` (and
   to this page). If it isn't, find out why it was loaded.
4. When a full pass shows no messages, send the full policy as
   `Content-Security-Policy` instead of report-only (one line in
   `securityHeaders`), deploy, and do the pass again.

Until then the enforced policy is only the three safe directives above.
