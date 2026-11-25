import { auth } from "@clerk/nextjs/server"

import { readJsonBody } from "@/lib/http"
import { checkLimit } from "@/lib/rate-limit"
import { confirmCheckout } from "@/lib/subscriptions"

const CONFIRM_LIMIT = 20
const NO_STORE = { "Cache-Control": "no-store" }

// What Razorpay's checkout window hands the page after a payment.
const PAYMENT_ID = /^pay_[A-Za-z0-9]{1,40}$/
const SIGNATURE = /^[0-9a-f]{64}$/i

// Called by the pricing page when the checkout window reports a payment. It
// checks Razorpay's signature for the signed-in person's own subscription, then
// reads the subscription from Razorpay, so Pro starts at once. Razorpay's
// webhook would get there too, a little later.
export async function POST(request: Request) {
  const { userId } = await auth()
  if (!userId) {
    return Response.json(
      { error: "Sign in first.", code: "unauthorized" },
      { status: 401, headers: NO_STORE }
    )
  }

  const limit = checkLimit("checkout-confirm", userId, CONFIRM_LIMIT, 60_000)
  if (!limit.ok) {
    return Response.json(
      { error: "That's too many tries. Try again in a minute.", code: "rate_limited" },
      { status: 429, headers: { ...NO_STORE, "Retry-After": String(limit.retryAfterSeconds) } }
    )
  }

  const read = await readJsonBody(request, 2048)
  if (!read.ok) {
    return Response.json(
      { error: "That isn't a payment confirmation.", code: "bad_request" },
      { status: read.status, headers: NO_STORE }
    )
  }
  const body = read.body as { razorpay_payment_id?: unknown; razorpay_signature?: unknown } | null
  const paymentId = body?.razorpay_payment_id
  const signature = body?.razorpay_signature
  if (
    typeof paymentId !== "string" ||
    typeof signature !== "string" ||
    !PAYMENT_ID.test(paymentId) ||
    !SIGNATURE.test(signature)
  ) {
    return Response.json(
      { error: "That isn't a payment confirmation.", code: "bad_request" },
      { status: 400, headers: NO_STORE }
    )
  }

  const result = await confirmCheckout(userId, { paymentId, signature })
  if (!result.ok) {
    return Response.json(
      { error: result.error, code: result.code },
      { status: result.status, headers: NO_STORE }
    )
  }
  return Response.json({ plan: result.plan }, { headers: NO_STORE })
}
