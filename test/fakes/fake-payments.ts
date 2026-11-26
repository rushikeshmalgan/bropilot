import { createHmac } from "node:crypto"

import {
  PaymentGatewayError,
  signatureMatches,
  type GatewayPlan,
  type GatewaySubscription,
  type PaymentGateway,
  type SubscriptionStatus,
} from "@/lib/providers/payments"

import { testSubscriptionId, TEST_PLAN_ID } from "../helpers/db"

export const FAKE_KEY_SECRET = "fake-razorpay-key-secret"

type Stored = GatewaySubscription & { userId: string }

// An in-memory stand-in for Razorpay. It keeps the subscriptions it made,
// records every call, and signs checkout payments the way Razorpay does.
export function fakePayments(options: { planId?: string; unreachable?: boolean } = {}) {
  const planId = options.planId ?? TEST_PLAN_ID
  const subscriptions = new Map<string, Stored>()
  const calls: { method: string; args: unknown[] }[] = []
  const state = { unreachable: options.unreachable ?? false }

  const plan: GatewayPlan = {
    id: planId,
    amount: 49_900,
    currency: "INR",
    period: "monthly",
    interval: 1,
  }

  const check = (method: string, ...args: unknown[]) => {
    calls.push({ method, args })
    if (state.unreachable) {
      throw new PaymentGatewayError("Razorpay couldn't be reached")
    }
  }
  const view = (stored: Stored): GatewaySubscription => ({
    id: stored.id,
    status: stored.status,
    planId: stored.planId,
    customerId: stored.customerId,
    currentEnd: stored.currentEnd,
  })
  const find = (id: string) => {
    const found = subscriptions.get(id)
    if (!found) {
      throw new PaymentGatewayError(
        "Razorpay answered 400 (BAD_REQUEST_ERROR)",
        400,
        "BAD_REQUEST_ERROR"
      )
    }
    return found
  }

  const gateway: PaymentGateway = {
    keyId: "rzp_test_fakekey000001",
    planId,
    testMode: true,
    async createSubscription({ userId, totalCount }) {
      check("createSubscription", { userId, totalCount })
      const created: Stored = {
        id: testSubscriptionId(),
        status: "created",
        planId,
        customerId: null,
        currentEnd: null,
        userId,
      }
      subscriptions.set(created.id, created)
      return view(created)
    },
    async fetchSubscription(id) {
      check("fetchSubscription", id)
      return view(find(id))
    },
    async cancelSubscription(id) {
      check("cancelSubscription", id)
      const found = find(id)
      // Like Razorpay: "Subscription is not cancellable in cancelled status".
      if (["cancelled", "completed", "expired"].includes(found.status)) {
        throw new PaymentGatewayError("Razorpay answered 400 (BAD_REQUEST_ERROR)", 400, "BAD_REQUEST_ERROR")
      }
      found.status = "cancelled"
      return view(found)
    },
    async fetchPlan() {
      check("fetchPlan")
      return plan
    },
    isCheckoutSignatureValid({ paymentId, subscriptionId, signature }) {
      return signatureMatches(`${paymentId}|${subscriptionId}`, signature, FAKE_KEY_SECRET)
    },
  }

  return {
    gateway,
    calls,
    subscriptions,
    state,
    // Puts a subscription the test made directly (setSubscription) into the
    // fake, so Razorpay knows it too.
    adopt(id: string, userId: string, status: SubscriptionStatus = "created") {
      subscriptions.set(id, { id, status, planId, customerId: null, currentEnd: null, userId })
    },
    // What Razorpay does when the person pays: the subscription becomes
    // active for a month, with a customer.
    pay(id: string, now = new Date()) {
      const found = find(id)
      found.status = "active"
      found.customerId = "cust_FAKECUSTOMER01"
      found.currentEnd = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)
      return view(found)
    },
    setStatus(id: string, status: SubscriptionStatus, currentEnd?: Date | null) {
      const found = find(id)
      found.status = status
      if (currentEnd !== undefined) {
        found.currentEnd = currentEnd
      }
      return view(found)
    },
    // The signature the checkout window would hand the page.
    sign(paymentId: string, subscriptionId: string) {
      return createHmac("sha256", FAKE_KEY_SECRET)
        .update(`${paymentId}|${subscriptionId}`)
        .digest("hex")
    },
  }
}
