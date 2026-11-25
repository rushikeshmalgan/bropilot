// What the app needs from a payment provider for the Pro plan. The real one is
// Razorpay (lib/providers/razorpay.ts); tests use an in-memory fake.
//
// People type card and UPI details into the provider's own checkout window,
// which sends them straight to the provider. They never pass through this
// server, and nothing here has a field that could hold them.
import { createHmac, timingSafeEqual } from "node:crypto"

// A subscription's state as the provider reports it (Razorpay's names).
export type SubscriptionStatus =
  | "created"
  | "authenticated"
  | "active"
  | "pending"
  | "halted"
  | "cancelled"
  | "completed"
  | "expired"
  | "paused"

export const SUBSCRIPTION_STATUSES: readonly SubscriptionStatus[] = [
  "created",
  "authenticated",
  "active",
  "pending",
  "halted",
  "cancelled",
  "completed",
  "expired",
  "paused",
]

// States a subscription never leaves. Nothing more can be charged on them.
export const FINISHED_STATUSES: readonly SubscriptionStatus[] = [
  "cancelled",
  "completed",
  "expired",
]

export function isSubscriptionStatus(value: unknown): value is SubscriptionStatus {
  return SUBSCRIPTION_STATUSES.includes(value as SubscriptionStatus)
}

// The parts of a provider subscription this app uses.
export type GatewaySubscription = {
  id: string
  status: SubscriptionStatus
  planId: string | null
  customerId: string | null
  // The end of the billing cycle being paid for, when there is one.
  currentEnd: Date | null
}

// The paid plan as the provider holds it. The price comes from here, so the
// pricing page shows what checkout will charge.
export type GatewayPlan = {
  id: string
  // In the currency's smallest unit (paise for INR).
  amount: number
  currency: string
  period: "daily" | "weekly" | "monthly" | "yearly"
  interval: number
}

export interface PaymentGateway {
  // The public key the browser's checkout needs (rzp_test_... or rzp_live_...).
  readonly keyId: string
  // The provider's plan for Pro. It is set on the server and never taken from
  // a browser.
  readonly planId: string
  // True with test keys: nothing is really charged.
  readonly testMode: boolean
  createSubscription(input: {
    userId: string
    totalCount: number
  }): Promise<GatewaySubscription>
  fetchSubscription(id: string): Promise<GatewaySubscription>
  // Cancels at once. Nothing more is charged; the app keeps Pro until the end
  // of the cycle already paid for (lib/billing.ts).
  cancelSubscription(id: string): Promise<GatewaySubscription>
  fetchPlan(): Promise<GatewayPlan>
  // Whether a payment the checkout window reports really came from the
  // provider, for this subscription.
  isCheckoutSignatureValid(input: {
    paymentId: string
    subscriptionId: string
    signature: string
  }): boolean
}

// A provider call that failed. The message is safe to log: it never contains
// keys, request headers or anything a person typed.
export class PaymentGatewayError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
    readonly code: string | null = null
  ) {
    super(message)
    this.name = "PaymentGatewayError"
  }
}

// HMAC-SHA256 of `message` with `secret`, compared with `signature` (hex) in
// constant time. Razorpay signs both webhooks and checkout payments this way.
export function signatureMatches(
  message: string,
  signature: string | null | undefined,
  secret: string
): boolean {
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) {
    return false
  }
  const expected = createHmac("sha256", secret).update(message, "utf8").digest()
  const given = Buffer.from(signature, "hex")
  return given.length === expected.length && timingSafeEqual(given, expected)
}

// Reads a subscription entity from the provider (an API answer or a webhook
// payload). Anything that doesn't look like one gives null.
export function readSubscriptionEntity(value: unknown): GatewaySubscription | null {
  if (!value || typeof value !== "object") {
    return null
  }
  const entity = value as Record<string, unknown>
  if (typeof entity.id !== "string" || !/^sub_[A-Za-z0-9]+$/.test(entity.id)) {
    return null
  }
  if (!isSubscriptionStatus(entity.status)) {
    return null
  }
  const seconds = entity.current_end
  return {
    id: entity.id,
    status: entity.status,
    planId: typeof entity.plan_id === "string" ? entity.plan_id : null,
    customerId: typeof entity.customer_id === "string" ? entity.customer_id : null,
    currentEnd:
      typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
        ? new Date(seconds * 1000)
        : null,
  }
}

// How many billing cycles to ask for: about ten years' worth, the longest
// Razorpay's integration guide says a subscription can be charged for.
export function cyclesFor(plan: Pick<GatewayPlan, "period" | "interval">): number {
  const perYear = { daily: 365, weekly: 52, monthly: 12, yearly: 1 }[plan.period]
  return Math.max(1, Math.floor((perYear * 10) / Math.max(1, plan.interval)))
}
