import { auth } from "@clerk/nextjs/server"

import { checkLimit } from "@/lib/rate-limit"
import { startCheckout } from "@/lib/subscriptions"

// Checkouts a person may start per minute. Each one can create a subscription
// at Razorpay.
const CHECKOUT_LIMIT = 10

const NO_STORE = { "Cache-Control": "no-store" }

// Starts a Pro checkout for the signed-in person and answers with what the
// browser's Razorpay checkout window needs: the subscription ID and the public
// key ID. The request body is never read: the person comes from the session
// and the plan from the server's settings.
export async function POST() {
  const { userId } = await auth()
  if (!userId) {
    return Response.json(
      { error: "Sign in to subscribe.", code: "unauthorized" },
      { status: 401, headers: NO_STORE }
    )
  }

  const limit = checkLimit("checkout", userId, CHECKOUT_LIMIT, 60_000)
  if (!limit.ok) {
    return Response.json(
      { error: "That's too many tries. Try again in a minute.", code: "rate_limited" },
      { status: 429, headers: { ...NO_STORE, "Retry-After": String(limit.retryAfterSeconds) } }
    )
  }

  const result = await startCheckout(userId)
  if (!result.ok) {
    return Response.json(
      { error: result.error, code: result.code },
      { status: result.status, headers: NO_STORE }
    )
  }
  return Response.json(
    { subscriptionId: result.subscriptionId, keyId: result.keyId, testMode: result.testMode },
    { headers: NO_STORE }
  )
}
