// The security headers sent with every response (next.config.ts adds them).
//
// Two Content-Security-Policy headers go out:
//
//  - An enforced one with only the directives that can't stop the app from
//    loading anything: nobody may put these pages in a frame, no <base> tag
//    tricks, no plugins.
//  - A full policy in report-only mode. Browsers log what it WOULD block to the
//    console and block nothing. It exists so the allowed hosts can be checked
//    in a real signed-in session before the policy is enforced: the screen
//    viewer's host (Daytona) and a few others couldn't be checked without one.
//    To enforce it, open the app signed in, use a chat with a screen, read the
//    console for "[Report Only]" messages, add any host that is missing, and
//    then send the policy as Content-Security-Policy instead.
//
// This file uses only relative imports: next.config.ts loads it before the "@"
// alias exists.

export type Header = { key: string; value: string }

type Options = {
  production: boolean
  // Clerk's frontend host, e.g. "example-12.clerk.accounts.dev".
  clerkHost?: string | null
  // The Sentry DSN, to allow its ingest host (the DSN is not a secret).
  sentryDsn?: string | null
  // A Vercel preview deployment, which loads Vercel's toolbar.
  preview?: boolean
}

// The host Clerk's browser code talks to is written into the publishable key:
// pk_test_ or pk_live_ followed by the host in base64, ending with "$".
export function clerkHostFromKey(key: string | undefined): string | null {
  const encoded = key?.split("_")[2]
  if (!encoded) {
    return null
  }
  try {
    const host = atob(encoded).replace(/\$$/, "")
    return /^[a-z0-9.-]+$/i.test(host) ? host : null
  } catch {
    return null
  }
}

function sentryHostFromDsn(dsn: string | null | undefined): string | null {
  if (!dsn) {
    return null
  }
  try {
    return new URL(dsn).host
  } catch {
    return null
  }
}

// The directives that are safe to enforce straight away.
export const ENFORCED_CSP = [
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
].join("; ")

// Hosts each outside service needs, from its own CSP documentation (read on
// 2026-11-25; docs/csp.md has the sources) and from what a real browser loaded.
// Vercel Web Analytics and Speed Insights need nothing here: they are served
// from the app's own domain (/_vercel/...), which 'self' covers.
const CLERK = {
  // Bot protection on sign-in and sign-up. Its probes use several ports on
  // purpose (seen in the browser: 443, 8443, 18443, 2082, 992).
  protect: "https://*.protect.clerk.com",
  protectAnyPort: "https://*.protect.clerk.com:*",
  challenge: "https://challenges.cloudflare.com",
  images: "https://img.clerk.com",
  telemetry: ["https://clerk-telemetry.com", "https://*.clerk-telemetry.com"],
}
// Razorpay's checkout, which sells the Pro plan: its script, the window it
// opens in a frame, and what the script asks for from this page. Checked in a
// browser on 2026-12-03 (docs/csp.md); Razorpay publishes no list.
const RAZORPAY = {
  script: "https://checkout.razorpay.com",
  // The checkout window. What happens inside it is under Razorpay's own
  // policy, bank and UPI pages included.
  frames: ["https://api.razorpay.com", "https://checkout.razorpay.com"],
  api: ["https://api.razorpay.com", "https://lumberjack.razorpay.com"],
  images: "https://*.razorpay.com",
}
const TRIGGER = ["https://api.trigger.dev", "wss://api.trigger.dev"]
// The bot's screen viewer. Each address is <port>-<token>.daytonaproxy01.eu
// (checked against the real service on 2026-11-25). A different Daytona region
// may use another domain: the report-only policy would show it.
export const DAYTONA_VIEWER = "https://*.daytonaproxy01.eu"
// The Vercel toolbar, which Vercel adds to preview deployments only.
const VERCEL_TOOLBAR = "https://vercel.live"

export function reportOnlyCsp({
  production,
  clerkHost,
  sentryDsn,
  preview = false,
}: Options): string {
  const clerk = clerkHost ? [`https://${clerkHost}`] : []
  const sentry = sentryHostFromDsn(sentryDsn)
  const toolbar = preview ? [VERCEL_TOOLBAR] : []

  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    // Next.js writes small inline scripts into every page, so 'unsafe-inline'
    // stays until a per-request nonce is added. 'unsafe-eval' is for the
    // development server only.
    "script-src": [
      "'self'",
      "'unsafe-inline'",
      ...(production ? [] : ["'unsafe-eval'"]),
      ...clerk,
      CLERK.protect,
      CLERK.challenge,
      RAZORPAY.script,
      ...toolbar,
    ],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", CLERK.images, RAZORPAY.images],
    "font-src": ["'self'", "data:"],
    "connect-src": [
      "'self'",
      ...clerk,
      ...CLERK.telemetry,
      CLERK.protectAnyPort,
      CLERK.images,
      ...RAZORPAY.api,
      // Live updates from Trigger.dev while a reply is written.
      ...TRIGGER,
      ...(sentry ? [`https://${sentry}`] : []),
      ...toolbar,
    ],
    "frame-src": [
      "'self'",
      CLERK.challenge,
      CLERK.protect,
      ...RAZORPAY.frames,
      DAYTONA_VIEWER,
      ...toolbar,
    ],
    "worker-src": ["'self'", "blob:"],
    "frame-ancestors": ["'none'"],
    "base-uri": ["'self'"],
    "object-src": ["'none'"],
    "form-action": ["'self'", ...clerk],
  }

  return Object.entries(directives)
    .map(([name, sources]) => `${name} ${sources.join(" ")}`)
    .join("; ")
}

export function securityHeaders(options: Options): Header[] {
  return [
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    {
      key: "Permissions-Policy",
      // payment is allowed for this app and Razorpay's checkout only: pay
      // buttons in the checkout window (a wallet, for example) use the
      // browser's payment API from inside it. payment=() (nobody) would
      // quietly turn them off.
      value: `camera=(), microphone=(), geolocation=(), payment=(self ${RAZORPAY.frames.map((host) => `"${host}"`).join(" ")}), usb=(), interest-cohort=()`,
    },
    { key: "Content-Security-Policy", value: ENFORCED_CSP },
    {
      key: "Content-Security-Policy-Report-Only",
      value: reportOnlyCsp(options),
    },
    // Only over HTTPS, which production is; sending it from http://localhost
    // would be ignored by browsers anyway.
    ...(options.production
      ? [
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains",
          },
        ]
      : []),
  ]
}
