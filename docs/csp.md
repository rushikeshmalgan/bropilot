# Content-Security-Policy

Every response carries two policies (`lib/security-headers.ts`, added in
`next.config.ts`):

- **Enforced** (`Content-Security-Policy`): only directives that can't stop
  the app loading anything: `frame-ancestors 'none'` (nobody may put the app in
  a frame), `base-uri 'self'` and `object-src 'none'`. It can't break Clerk,
  Razorpay, Sentry, Vercel Analytics or the screen viewer, because it says
  nothing about scripts, styles, images, connections or frames the app itself
  opens.
- **Report-only** (`Content-Security-Policy-Report-Only`): the full policy
  below. Browsers log what it *would* block (console messages starting with
  `[Report Only]`) and block nothing. It stays report-only until it has been
  checked in a browser while signed in, on every screen (see "Promoting it").

## Every host the app loads from

Checked on 2026-11-25 against each vendor's own CSP documentation, and in a
real browser on the sign-in and sign-up pages. Razorpay was checked on
2026-12-03 in a real browser on `/pricing` (see "Razorpay" below).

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
| Razorpay | The checkout script, loaded when someone presses Upgrade | script-src | `https://checkout.razorpay.com` |
| Razorpay | The checkout window, a frame over the page | frame-src | `https://api.razorpay.com` (seen), `https://checkout.razorpay.com` (precaution) |
| Razorpay | The script's own requests from our page | connect-src | `https://api.razorpay.com`, `https://lumberjack.razorpay.com` (seen) |
| Razorpay | Images the script may draw on our page | img-src | `https://*.razorpay.com` (precaution) |
| Trigger.dev | Live updates while a reply is written | connect-src | `https://api.trigger.dev`, `wss://api.trigger.dev` |
| Sentry | Browser error reports (only with a DSN) | connect-src | `https://<the DSN's host>`, for example `https://o123.ingest.us.sentry.io` |
| Daytona | The bot's screen viewer: each address is `<port>-<token>.daytonaproxy01.eu` (checked against the real service on 2026-11-25; the token is in the host name, so the viewer is framed with `referrerPolicy="no-referrer"`) | frame-src | `https://*.daytonaproxy01.eu` |
| Vercel | The toolbar on **preview** deployments only | script-src, frame-src, connect-src | `https://vercel.live` (and its websocket); production doesn't load it |

Sources: Clerk, https://clerk.com/docs/security/clerk-csp; Vercel
Analytics and Speed Insights, https://vercel.com/docs/analytics/package and
https://vercel.com/docs/speed-insights (same-origin routes, so `'self'`);
Sentry, the DSN's own host (Sentry's docs give no wildcard).

## Razorpay

Razorpay publishes no list of hosts for a Content-Security-Policy, so it was
measured: on `/pricing`, on a local server, `checkout.js` was loaded and its
window opened with a made-up test key. From our page it loaded only
`checkout.razorpay.com` (the script), `api.razorpay.com` (the frame) and
`lumberjack.razorpay.com` (requests), and the browser reported no violation of
the full policy. The window itself, and any bank or UPI page inside it, is
under Razorpay's own policy, not ours. A real test-mode payment may load more:
check again when promoting the policy (below).

Stripe's hosts, and Google Maps (address search in Stripe's checkout), were
removed with Clerk Billing: nothing loads them.

## Permissions-Policy (enforced)

`camera=(), microphone=(), geolocation=(), usb=(), interest-cohort=()` turn
those features off for the app and every frame in it. `payment` is the
exception: `payment=(self "https://api.razorpay.com"
"https://checkout.razorpay.com")`, so pay buttons inside Razorpay's window
(a wallet, for example) can use the browser's payment API; `payment=()` would
turn them off without any error. Razorpay's frame also asks to use the camera;
`camera=()` keeps it off, since paying for a subscription doesn't need it.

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
   desktop), the pricing page and a Razorpay test-mode checkout (card and
   UPI), cancelling it again, sign out and in again.
3. Every `[Report Only] Refused to ...` message names a host. If it is one the
   app needs, add it to the right directive in `lib/security-headers.ts` (and
   to this page). If it isn't, find out why it was loaded.
4. When a full pass shows no messages, send the full policy as
   `Content-Security-Policy` instead of report-only (one line in
   `securityHeaders`), deploy, and do the pass again.

Until then the enforced policy is only the three safe directives above.
