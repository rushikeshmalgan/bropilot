// The legal pages exist, say plainly that they are drafts, are kept out of
// search engines, need no sign-in, and never contradict the app's real limits.
import { readFileSync } from "node:fs"
import path from "node:path"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { LEGAL_DRAFT_BANNER } from "@/components/legal-page"
import PrivacyPage, { metadata as privacyMeta } from "@/app/privacy/page"
import RefundsPage, { metadata as refundsMeta } from "@/app/refunds/page"
import TermsPage, { metadata as termsMeta } from "@/app/terms/page"
import { PLANS, formatTokens } from "@/lib/plans"

const PAGES = {
  terms: { render: TermsPage, metadata: termsMeta },
  privacy: { render: PrivacyPage, metadata: privacyMeta },
  refunds: { render: RefundsPage, metadata: refundsMeta },
}

describe("the legal pages", () => {
  for (const [name, page] of Object.entries(PAGES)) {
    it(`/${name} opens with the draft banner and has placeholders for counsel`, () => {
      const html = renderToStaticMarkup(page.render())
      const banner = html.indexOf(LEGAL_DRAFT_BANNER)
      expect(banner).toBeGreaterThan(-1)
      // Before anything else on the page.
      expect(banner).toBeLessThan(html.indexOf("<h1"))
      expect(html).toContain("to be written by counsel")
      expect(String(page.metadata.title)).toContain("(draft)")
    })

    it(`/${name} is kept out of search engines while it is a draft`, () => {
      expect(page.metadata.robots).toEqual({ index: false, follow: false })
    })

    it(`/${name} needs no sign-in`, () => {
      const source = readFileSync(path.resolve(__dirname, "..", "app", name, "page.tsx"), "utf8")
      expect(source).not.toMatch(/auth\.protect|@clerk/)
    })
  }

  it("states the plans exactly as the app enforces them", () => {
    const html = renderToStaticMarkup(TermsPage())
    for (const plan of Object.values(PLANS)) {
      expect(html).toContain(`up to ${plan.maxBots} bots, ${plan.runsPerMonth} replies and ${formatTokens(plan.tokensPerMonth)}`)
    }
  })

  it("names every outside service that handles people's data", () => {
    const html = renderToStaticMarkup(PrivacyPage())
    for (const service of ["Clerk", "Razorpay", "Neon", "Vercel", "Trigger.dev", "Google", "Firecrawl", "Daytona", "Sentry"]) {
      expect(html, service).toContain(service)
    }
  })
})
