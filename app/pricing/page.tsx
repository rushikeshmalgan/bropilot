import type { Metadata } from "next"
import { auth } from "@clerk/nextjs/server"

import { PricingView } from "@/components/pricing-view"
import { describeSubscription, formatPrice, getPlan } from "@/lib/billing"
import { getPaymentGateway } from "@/lib/providers"
import type { PaymentGateway } from "@/lib/providers/payments"
import { getSubscription } from "@/lib/subscriptions"

export const metadata: Metadata = {
  title: "Plans · Bro Pilot",
}

// This page is public, so a slow answer from Razorpay mustn't hold it up.
const PRICE_WAIT_MS = 4_000

// What checkout will charge for Pro, as Razorpay holds it, or null.
async function proPrice(gateway: PaymentGateway | null) {
  if (!gateway) {
    return null
  }
  try {
    const plan = await Promise.race([
      gateway.fetchPlan(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("timed out")), PRICE_WAIT_MS)
      ),
    ])
    return formatPrice(plan)
  } catch (error) {
    console.error(
      "Couldn't read the Pro price:",
      error instanceof Error ? error.message : "unknown error"
    )
    return null
  }
}

// Free and Pro, and for someone signed in, their own subscription. Anyone may
// look; buying needs an account.
export default async function PricingPage() {
  const { userId } = await auth()
  const gateway = getPaymentGateway()
  const [price, plan, subscription] = await Promise.all([
    proPrice(gateway),
    userId ? getPlan(userId) : null,
    userId ? getSubscription(userId) : null,
  ])

  return (
    <PricingView
      signedIn={Boolean(userId)}
      plan={plan}
      price={price}
      payments={{ ready: gateway !== null, testMode: gateway?.testMode ?? false }}
      subscription={describeSubscription(subscription)}
      // The same cases startCheckout refuses: on Pro already, or a payment
      // that is still being confirmed.
      canSubscribe={plan === "free" && subscription?.status !== "authenticated"}
    />
  )
}
