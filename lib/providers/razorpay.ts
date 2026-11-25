// The real payment provider: Razorpay Subscriptions (India), in INR, paid with
// UPI Autopay, cards or e-mandates.
//
// Written from Razorpay's docs and the SDK's shipped types (razorpay 2.9.8),
// read on 2026-11-26:
// - https://razorpay.com/docs/api/payments/subscriptions/create-subscription/
// - https://razorpay.com/docs/api/payments/subscriptions/fetch-subscription-id/
// - https://razorpay.com/docs/api/payments/subscriptions/cancel-subscription/
// - https://razorpay.com/docs/api/payments/subscriptions/fetch-a-plan/
// - https://razorpay.com/docs/payments/subscriptions/integration-guide/
//   ("Payment Verification": HMAC-SHA256 of "<payment id>|<subscription id>"
//   with the key secret, using the subscription ID the server holds)
//
// The SDK is loaded the first time it is needed. Errors from it are turned
// into PaymentGatewayError with the status and Razorpay's error code only: the
// SDK's own errors can carry the request, and the request carries the key.
import {
  PaymentGatewayError,
  readSubscriptionEntity,
  signatureMatches,
  type GatewayPlan,
  type GatewaySubscription,
  type PaymentGateway,
} from "@/lib/providers/payments"

// The SDK sets no timeout of its own. A call that takes longer than this is
// given up on (the request itself may still finish on Razorpay's side).
const REQUEST_TIMEOUT_MS = 15_000
// The plan's price changes only when the variable does (Razorpay plans can't
// be edited), so it is asked for at most this often.
const PLAN_CACHE_MS = 10 * 60_000

type Client = InstanceType<typeof import("razorpay")>

function describe(error: unknown): PaymentGatewayError {
  if (error instanceof PaymentGatewayError) {
    return error
  }
  // The SDK rejects with { statusCode, error: { code, description } } when
  // Razorpay answers, and with something else when it can't be reached.
  const shaped = error as { statusCode?: unknown; error?: { code?: unknown } } | null
  const status = typeof shaped?.statusCode === "number" ? shaped.statusCode : null
  const code = typeof shaped?.error?.code === "string" ? shaped.error.code : null
  return new PaymentGatewayError(
    status ? `Razorpay answered ${status}${code ? ` (${code})` : ""}` : "Razorpay couldn't be reached",
    status,
    code
  )
}

async function call<T>(work: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new PaymentGatewayError("Razorpay didn't answer in time")),
          REQUEST_TIMEOUT_MS
        )
      }),
    ])
  } catch (error) {
    throw describe(error)
  } finally {
    clearTimeout(timer)
  }
}

function subscriptionFrom(value: unknown): GatewaySubscription {
  const subscription = readSubscriptionEntity(value)
  if (!subscription) {
    throw new PaymentGatewayError("Razorpay sent a subscription this app can't read")
  }
  return subscription
}

export function razorpayGateway(config: {
  keyId: string
  keySecret: string
  planId: string
}): PaymentGateway {
  let client: Promise<Client> | null = null
  let plan: { at: number; value: GatewayPlan } | null = null

  const sdk = () => {
    client ??= import("razorpay").then(
      ({ default: Razorpay }) =>
        new Razorpay({ key_id: config.keyId, key_secret: config.keySecret })
    )
    return client
  }

  return {
    keyId: config.keyId,
    planId: config.planId,
    testMode: config.keyId.startsWith("rzp_test_"),

    async createSubscription({ userId, totalCount }) {
      const created = await call(async () =>
        (await sdk()).subscriptions.create({
          plan_id: config.planId,
          total_count: totalCount,
          // Razorpay emails and texts the customer about charges, and sends
          // the link to change the payment method when a renewal fails.
          customer_notify: true,
          // For finding the person in the Razorpay dashboard. The app itself
          // never trusts this: it matches subscriptions by their own ID.
          notes: { user_id: userId },
        })
      )
      return subscriptionFrom(created)
    },

    async fetchSubscription(id) {
      return subscriptionFrom(await call(async () => (await sdk()).subscriptions.fetch(id)))
    },

    async cancelSubscription(id) {
      // false: cancel now, not at the end of the cycle. See PaymentGateway.
      return subscriptionFrom(
        await call(async () => (await sdk()).subscriptions.cancel(id, false))
      )
    },

    async fetchPlan() {
      if (plan && Date.now() - plan.at < PLAN_CACHE_MS) {
        return plan.value
      }
      const fetched = await call(async () => (await sdk()).plans.fetch(config.planId))
      const amount = Number(fetched.item?.amount)
      if (!Number.isInteger(amount) || amount <= 0 || typeof fetched.item?.currency !== "string") {
        throw new PaymentGatewayError("Razorpay sent a plan this app can't read")
      }
      const value: GatewayPlan = {
        id: fetched.id,
        amount,
        currency: fetched.item.currency,
        period: fetched.period,
        interval: fetched.interval,
      }
      plan = { at: Date.now(), value }
      return value
    },

    isCheckoutSignatureValid({ paymentId, subscriptionId, signature }) {
      return signatureMatches(`${paymentId}|${subscriptionId}`, signature, config.keySecret)
    },
  }
}
