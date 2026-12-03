// The Content-Security-Policy, checked host by host against what each service
// documents it needs, or loads in a real browser (docs/csp.md). The full policy is report-only until it is
// checked in a signed-in browser; the enforced one must never block anything
// the app loads.
import { describe, expect, it } from "vitest"

import {
  DAYTONA_VIEWER,
  ENFORCED_CSP,
  reportOnlyCsp,
  securityHeaders,
} from "@/lib/security-headers"

const CLERK_HOST = "clerk.example.com"
const SENTRY_DSN = "https://key@o123.ingest.us.sentry.io/456"

// "script-src a b; img-src c" -> { "script-src": ["a", "b"], "img-src": ["c"] }
function parse(policy: string) {
  const out: Record<string, string[]> = {}
  for (const part of policy.split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/)
    if (name) {
      out[name] = sources
    }
  }
  return out
}

const production = parse(
  reportOnlyCsp({ production: true, clerkHost: CLERK_HOST, sentryDsn: SENTRY_DSN })
)

// What each service needs, by directive: from Clerk's and Trigger.dev's own
// requirements, and for Razorpay from what a browser loaded (docs/csp.md).
const NEEDED: Record<string, Record<string, string[]>> = {
  Clerk: {
    "script-src": [`https://${CLERK_HOST}`, "https://*.protect.clerk.com", "https://challenges.cloudflare.com"],
    "connect-src": [
      `https://${CLERK_HOST}`,
      "https://*.protect.clerk.com:*",
      "https://clerk-telemetry.com",
      "https://*.clerk-telemetry.com",
    ],
    "frame-src": ["https://challenges.cloudflare.com", "https://*.protect.clerk.com"],
    "img-src": ["https://img.clerk.com"],
    "style-src": ["'unsafe-inline'"],
    "worker-src": ["'self'", "blob:"],
  },
  "Razorpay checkout": {
    "script-src": ["https://checkout.razorpay.com"],
    "frame-src": ["https://api.razorpay.com", "https://checkout.razorpay.com"],
    "connect-src": ["https://api.razorpay.com", "https://lumberjack.razorpay.com"],
    "img-src": ["https://*.razorpay.com"],
  },
  "Sentry (with a DSN)": {
    "connect-src": ["https://o123.ingest.us.sentry.io"],
  },
  "Trigger.dev live updates": {
    "connect-src": ["https://api.trigger.dev", "wss://api.trigger.dev"],
  },
  "Vercel Analytics and Speed Insights (same origin)": {
    "script-src": ["'self'"],
    "connect-src": ["'self'"],
  },
  "The screen viewer": {
    "frame-src": [DAYTONA_VIEWER],
  },
}

describe("the full policy (report-only)", () => {
  for (const [service, directives] of Object.entries(NEEDED)) {
    it(`allows everything ${service} needs`, () => {
      for (const [directive, hosts] of Object.entries(directives)) {
        for (const host of hosts) {
          expect(production[directive], `${service}: ${directive} ${host}`).toContain(host)
        }
      }
    })
  }

  it("allows nothing as broad as a whole scheme or every host", () => {
    for (const [directive, sources] of Object.entries(production)) {
      for (const source of sources) {
        expect(["https:", "http:", "*", "data:"].includes(source) && directive !== "img-src" && directive !== "font-src", `${directive} ${source}`).toBe(false)
      }
    }
  })

  it("matches the viewer addresses the real service hands out", () => {
    // Seen from Daytona on 2026-11-25: <port>-<token>.daytonaproxy01.eu
    const viewer = new URL("https://6080-abcdefghijklmnop.daytonaproxy01.eu/")
    expect(DAYTONA_VIEWER.startsWith("https://*.")).toBe(true)
    expect(viewer.hostname.endsWith(DAYTONA_VIEWER.slice("https://*".length))).toBe(true)
  })

  it("loads Vercel's toolbar only on preview deployments", () => {
    expect(JSON.stringify(production)).not.toContain("vercel.live")
    const preview = parse(reportOnlyCsp({ production: true, preview: true }))
    for (const directive of ["script-src", "frame-src", "connect-src"]) {
      expect(preview[directive]).toContain("https://vercel.live")
    }
  })

  it("keeps 'unsafe-eval' to development", () => {
    expect(production["script-src"]).not.toContain("'unsafe-eval'")
    expect(parse(reportOnlyCsp({ production: false }))["script-src"]).toContain("'unsafe-eval'")
  })
})

describe("with Clerk Billing and Stripe gone", () => {
  it("allows nothing for them any more", () => {
    const everything = JSON.stringify(securityHeaders({ production: true, clerkHost: CLERK_HOST }))
    expect(everything).not.toMatch(/stripe|maps\.googleapis/i)
  })
})

describe("what is enforced today", () => {
  const headers = securityHeaders({ production: true, clerkHost: CLERK_HOST, sentryDsn: SENTRY_DSN })
  const header = (name: string) => headers.find((h) => h.key === name)?.value ?? ""

  it("is a policy that can't block Clerk, Razorpay, Sentry, analytics or the viewer", () => {
    const enforced = parse(header("Content-Security-Policy"))
    expect(header("Content-Security-Policy")).toBe(ENFORCED_CSP)
    // Only these three: none of them governs what the app itself loads.
    expect(Object.keys(enforced).sort()).toEqual(["base-uri", "frame-ancestors", "object-src"])
  })

  it("keeps the full policy report-only", () => {
    expect(header("Content-Security-Policy-Report-Only")).toContain("default-src 'self'")
  })

  it("lets Razorpay's checkout use the payment API, and nothing else", () => {
    const policy = header("Permissions-Policy")
    expect(policy).toContain('payment=(self "https://api.razorpay.com" "https://checkout.razorpay.com")')
    expect(policy).toContain("camera=()")
    expect(policy).toContain("microphone=()")
    expect(policy).toContain("geolocation=()")
    expect(policy).not.toContain("payment=()")
  })
})
