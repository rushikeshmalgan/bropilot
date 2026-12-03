import type { Metadata } from "next"

import { LegalPage } from "@/components/legal-page"
import { RENEWAL_GRACE_DAYS } from "@/lib/plans"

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
            "The Pro plan is a subscription charged in Indian rupees by Razorpay, paid with UPI Autopay, a card or a bank e-mandate. The details are entered in Razorpay's own checkout window: Bro Pilot never sees or stores card or UPI details.",
            `If a renewal payment fails, Pro stays on for ${RENEWAL_GRACE_DAYS} days while it is retried.`,
            "[Billing period, currency, taxes and renewal: to be written by counsel.]",
          ],
        },
        {
          heading: "Cancelling",
          paragraphs: [
            "You can cancel at any time: open Manage subscription in your account menu and choose Cancel. Nothing more is charged, and Pro stays on until the end of the period already paid for. Then your account moves to the Free plan: bots beyond the Free plan's limit are kept but become read-only, and nothing is deleted.",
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
