import type { NextConfig } from "next"
import { withSentryConfig } from "@sentry/nextjs/config"

import { describeEnvironment } from "./lib/env"
import { clerkHostFromKey, securityHeaders } from "./lib/security-headers"

const dsn = process.env.SENTRY_DSN
const authToken = process.env.SENTRY_AUTH_TOKEN

// Once per build, say what is missing. Names only. It never fails the build:
// the optional services (replies, web tools, sandboxes, error tracking) show
// "not set up" in the app instead.
// (`next build` is the only command that has "build" among its arguments.)
if (process.argv.includes("build")) {
  for (const line of describeEnvironment("build")) {
    console.warn(`[bro-pilot] ${line}`)
  }
}

const nextConfig: NextConfig = {
  experimental: {
    agentUpgrade: "security",
    // The proxy (proxy.ts) buffers the body of every request it runs on, up to
    // this size, before the route sees it. The default is 10 MB; the largest
    // thing this app receives is a memory file (a few tens of kilobytes).
    proxyClientMaxBodySize: "256kb",
  },
  // Don't tell every visitor which framework this is.
  poweredByHeader: false,
  env: {
    // The browser can only read variables named NEXT_PUBLIC_*. A DSN isn't a
    // secret (it is in every page that uses it), so one SENTRY_DSN is enough:
    // it is copied here when the app is built. Empty means no browser reports.
    NEXT_PUBLIC_SENTRY_DSN:
      process.env.NEXT_PUBLIC_SENTRY_DSN ?? process.env.SENTRY_DSN ?? "",
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders({
          production: process.env.NODE_ENV === "production",
          clerkHost: clerkHostFromKey(
            process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
          ),
          sentryDsn: process.env.NEXT_PUBLIC_SENTRY_DSN ?? dsn,
          // Vercel sets this; preview deployments load Vercel's toolbar.
          preview: process.env.VERCEL_ENV === "preview",
        }),
      },
    ]
  },
}

// Sentry's build step is only added when there is something for it to do.
// Without a DSN or an auth token the build is the plain Next.js build.
export default dsn || authToken || process.env.NEXT_PUBLIC_SENTRY_DSN
  ? withSentryConfig(nextConfig, {
      org: process.env.SENTRY_ORG,
      project: process.env.SENTRY_PROJECT,
      authToken,
      // Nothing is sent to Sentry about the build itself.
      telemetry: false,
      silent: true,
      // Source maps are uploaded only when there is a token to upload them
      // with. Without one the build is unchanged and stack traces in Sentry
      // show the built code.
      sourcemaps: { disable: !authToken },
    })
  : nextConfig
