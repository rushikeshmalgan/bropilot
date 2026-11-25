import type { Metadata } from "next"

import { LegalPage } from "@/components/legal-page"

// Not in effect until reviewed, so search engines are asked not to index it.
export const metadata: Metadata = {
  title: "Refund policy (draft) · Bro Pilot",
  robots: { index: false, follow: false },
}

export default function RefundsPage() {
  return (
    <LegalPage
      title="Refund policy"
      intro="Cancelling a paid plan, and refunds. Draft for legal review."
      sections={[
        {
          heading: "How paid plans are billed",
          paragraphs: [
            "The Pro plan is a subscription billed through Clerk, with card payments processed by Stripe. Bro Pilot never sees or stores card numbers.",
            "[Billing period, currency, taxes and renewal: to be written by counsel.]",
          ],
        },
        {
          heading: "Cancelling",
          paragraphs: [
            "You can manage or cancel your subscription from the billing settings in your account menu. When a subscription ends, your account moves to the Free plan: bots beyond the Free plan's limit are kept but become read-only, and nothing is deleted.",
            "[When a cancellation takes effect: to be written by counsel.]",
          ],
        },
        {
          heading: "Refunds",
          paragraphs: [
            "[Whether and when refunds are given, how to ask for one, and the consumer rights that apply in each country where the plan is sold (for example a right to withdraw): to be written by counsel.]",
          ],
        },
        {
          heading: "Contact",
          paragraphs: ["[Who to contact about billing: to be provided.]"],
        },
      ]}
    />
  )
}
