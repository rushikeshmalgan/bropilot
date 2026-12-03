import type { Metadata } from "next"

import { LegalPage } from "@/components/legal-page"
import { PLANS, formatTokens } from "@/lib/plans"

// Not in effect until reviewed, so search engines are asked not to index it.
export const metadata: Metadata = {
  title: "Terms of service (draft) · Bro Pilot",
  robots: { index: false, follow: false },
}

// The plans as the app enforces them, read from lib/plans.ts so this page can
// never disagree with the limits.
function describePlan(id: keyof typeof PLANS) {
  const plan = PLANS[id]
  return `${plan.name}: up to ${plan.maxBots} bots, ${plan.runsPerMonth} replies and ${formatTokens(plan.tokensPerMonth)} model tokens a month${plan.sandboxes ? ", a sandbox computer for each bot" : ""}${plan.computerUse ? " and a screen it can use" : ""}.`
}

export default function TermsPage() {
  return (
    <LegalPage
      title="Terms of service"
      intro="The terms for using Bro Pilot. Draft for legal review."
      sections={[
        {
          heading: "The agreement",
          paragraphs: [
            "[Who the agreement is with, when it applies, and how it is accepted: to be written by counsel.]",
          ],
        },
        {
          heading: "The service",
          paragraphs: [
            "Bro Pilot lets you create AI assistants (bots) that reply to your messages. Depending on your plan, a bot can search the web, read pages, keep notes, and use a small computer of its own.",
            "Bots' replies are written by an AI model and can be wrong, out of date or incomplete. A bot does not buy, book or pay for anything on your behalf.",
            "[Disclaimers about AI output and about the service's availability: to be written by counsel.]",
          ],
        },
        {
          heading: "Your account",
          paragraphs: [
            "[Eligibility, keeping the account secure, and responsibility for activity on it: to be written by counsel.]",
          ],
        },
        {
          heading: "Acceptable use",
          paragraphs: [
            "[What users may not do (for example illegal content, abuse of the service or of other people, attempts to reach other users' data, or using bots against websites' own terms): to be written by counsel.]",
          ],
        },
        {
          heading: "Plans and payment",
          paragraphs: [
            describePlan("free"),
            describePlan("pro"),
            "Limits reset at the start of each calendar month (UTC). The Pro plan is a subscription charged in Indian rupees by Razorpay, paid with UPI Autopay, a card or a bank e-mandate.",
            "[Prices, billing periods, taxes, renewals and cancellation: to be written by counsel. See also the refund policy.]",
          ],
        },
        {
          heading: "Your content",
          paragraphs: [
            "[Who owns what users write and what bots produce, and the permission the service needs to process it: to be written by counsel.]",
          ],
        },
        {
          heading: "Ending the agreement",
          paragraphs: [
            "You can delete your account at any time on the Account page, which removes your data.",
            "[When the service may suspend or close an account: to be written by counsel.]",
          ],
        },
        {
          heading: "Liability, law and changes",
          paragraphs: [
            "[Limitation of liability, governing law and courts, and how these terms change: to be written by counsel.]",
          ],
        },
      ]}
    />
  )
}
