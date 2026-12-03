// Which plan a user is on. Everything else asks getPlan and never looks at
// billing directly.
//
// The plan comes from the person's row in `subscriptions`: their Razorpay
// subscription, kept current by Razorpay's webhooks (lib/subscriptions.ts).
// planFor below is the whole rule. It reads only the database, so it works
// anywhere, with or without the person's session.
//
// A development stand-in overrides it outside production: BILLING_STUB_PLAN=pro
// (or free) acts as that plan. It is never read when NODE_ENV is "production",
// whatever the variable says, so a leftover setting can't hand out Pro on a
// live server.
//
// Before Razorpay, plans came from Clerk Billing (has({ plan: "pro" })). That
// path is gone; nothing reads Clerk for plans any more.
import { eq } from "drizzle-orm"

import { db } from "@/lib/db"
import { subscriptions, type Subscription } from "@/lib/db/schema"
import { RENEWAL_GRACE_DAYS, type PlanId } from "@/lib/plans"
import { getPaymentGateway } from "@/lib/providers"
import type { GatewayPlan } from "@/lib/providers/payments"

export { RENEWAL_GRACE_DAYS }

// RENEWAL_GRACE_DAYS in milliseconds. Also the slack after the end of a paid
// period, so a renewal that went through but whose webhook is late doesn't
// drop anyone to Free.
const GRACE_MS = RENEWAL_GRACE_DAYS * 24 * 60 * 60 * 1000

type SubscriptionState = Pick<
  Subscription,
  "status" | "currentPeriodEnd" | "cancelAtPeriodEnd" | "paymentFailedAt"
>

// The plan a subscription gives at a moment.
export function planFor(
  subscription: SubscriptionState | null | undefined,
  now: Date = new Date()
): PlanId {
  if (!subscription) {
    return "free"
  }
  const time = now.getTime()
  const end = subscription.currentPeriodEnd?.getTime()
  // When the grace after a failed renewal runs out, if one failed.
  const failed = subscription.paymentFailedAt?.getTime()
  const graceEnd = failed === undefined ? undefined : failed + GRACE_MS
  const before = (limit: number | undefined) =>
    limit !== undefined && time < limit ? "pro" : "free"

  switch (subscription.status) {
    case "active":
      // Cancelled by the person: Pro to the end of the period paid for, and
      // not a moment more.
      if (subscription.cancelAtPeriodEnd) {
        return before(end)
      }
      // Paid up to `end`. The next payment's webhook moves `end` forward; if
      // it never arrives, Pro stops GRACE after the end instead of lasting
      // forever. An active subscription with no known period isn't Pro: it
      // can't be told how long it was paid for.
      return before(end === undefined ? undefined : end + GRACE_MS)
    case "pending":
    case "halted":
      // A renewal failed. Razorpay keeps retrying (pending) and then gives up
      // (halted); either way Pro lasts GRACE from the first failure.
      return before(graceEnd)
    case "cancelled":
    case "completed":
    case "paused":
      // No longer paying (cancelled here, at Razorpay or from the person's
      // UPI app; every cycle charged; or paused). What was paid for is kept
      // until `end`. If a renewal was already failing, `end` is the unpaid
      // cycle's (Razorpay moves it when it bills), so only the grace is left.
      return before(graceEnd === undefined ? end : Math.min(end ?? graceEnd, graceEnd))
    default:
      // created and authenticated: nothing paid yet. expired: never paid.
      return "free"
  }
}

// "26 Nov 2026", as the date reads in India, where most subscribers are.
export function formatDay(date: Date): string {
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeZone: "Asia/Kolkata",
  }).format(date)
}

// "₹499 a month": the price of a Razorpay plan, as checkout will charge it.
// The amount arrives in the currency's smallest unit (paise).
export function formatPrice(plan: Pick<GatewayPlan, "amount" | "currency" | "period" | "interval">): string {
  const value = plan.amount / 100
  const amount = new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: plan.currency,
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
  }).format(value)
  const unit = { daily: "day", weekly: "week", monthly: "month", yearly: "year" }[plan.period]
  return plan.interval === 1 ? `${amount} a ${unit}` : `${amount} every ${plan.interval} ${unit}s`
}

// What the pricing page says about a person's subscription, and whether there
// is anything left to cancel. Null when there is nothing worth showing: no
// subscription, or one that was never paid.
export type SubscriptionSummary = {
  text: string
  canCancel: boolean
  // Until when Pro lasts, when it is going to end (for the cancel question).
  endsOn: string | null
}

export function describeSubscription(
  subscription: SubscriptionState | null | undefined,
  now: Date = new Date()
): SubscriptionSummary | null {
  if (!subscription || subscription.status === "created" || subscription.status === "expired") {
    return null
  }
  const pro = planFor(subscription, now) === "pro"
  const end = subscription.currentPeriodEnd
  const endDay = end ? formatDay(end) : null
  const graceEnd = subscription.paymentFailedAt
    ? new Date(subscription.paymentFailedAt.getTime() + GRACE_MS)
    : null

  switch (subscription.status) {
    case "authenticated":
      return {
        text: "Your payment is being confirmed. Pro turns on as soon as Razorpay says it went through.",
        canCancel: true,
        endsOn: null,
      }
    case "pending":
    case "halted":
      return {
        text: pro
          ? `Your last renewal payment failed. Pro stays on until ${formatDay(graceEnd!)}. Update your payment method with the link Razorpay emailed you.`
          : "Your renewal payments failed, so Pro has ended. You can subscribe again, or cancel to stop Razorpay trying.",
        canCancel: true,
        endsOn: null,
      }
    case "active":
      if (!subscription.cancelAtPeriodEnd) {
        return {
          text: pro
            ? `Pro is on. It renews on ${endDay}.`
            : "Your latest payment hasn't arrived, so Pro is off for now.",
          canCancel: true,
          endsOn: pro ? endDay : null,
        }
      }
      break
  }

  const why =
    subscription.status === "completed"
      ? "Your subscription has finished."
      : subscription.status === "paused"
        ? "Your subscription is paused."
        : "Your subscription is cancelled. Nothing more will be charged."
  // The same rule as planFor: with a failed renewal, only the grace is left.
  const until =
    graceEnd && end ? new Date(Math.min(end.getTime(), graceEnd.getTime())) : (graceEnd ?? end)
  return {
    text: pro && until ? `${why} Pro stays on until ${formatDay(until)}.` : `${why} Pro has ended.`,
    // A paused subscription could be resumed and charged again.
    canCancel: subscription.status === "paused",
    endsOn: pro && until ? formatDay(until) : null,
  }
}

// Razorpay keeps test and live apart, and a test purchase costs nothing, so a
// row made with the other kind of key is as good as no row: after the switch
// to live keys it gives no plan, and nothing asks live Razorpay about a test
// subscription. With no keys at all, rows are taken as they are.
export function fromThisKeyMode(row: Pick<Subscription, "testMode">): boolean {
  const gateway = getPaymentGateway()
  return gateway === null || gateway.testMode === row.testMode
}

export interface PlanResolver {
  getPlan(userId: string): Promise<PlanId>
}

// The real source: the person's subscription row.
export const subscriptionPlanResolver: PlanResolver = {
  async getPlan(userId) {
    try {
      const [row] = await db
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.userId, userId))
        .limit(1)
      return planFor(row && fromThisKeyMode(row) ? row : null)
    } catch (error) {
      // The database couldn't be asked: Free, never Pro.
      console.error(
        "Couldn't read the plan:",
        error instanceof Error ? error.name : "unknown error"
      )
      return "free"
    }
  },
}

// The development stand-in, or null when it doesn't apply.
export function stubPlan(env: Record<string, string | undefined> = process.env): PlanId | null {
  if (env.NODE_ENV === "production") {
    return null
  }
  const value = env.BILLING_STUB_PLAN?.trim()
  return value === "pro" || value === "free" ? value : null
}

// Tests replace the resolver through this. The app itself never calls it.
let override: PlanResolver | null = null

export function overridePlanResolver(resolver: PlanResolver | null) {
  override = resolver
}

export async function getPlan(userId: string): Promise<PlanId> {
  if (override) {
    return override.getPlan(userId)
  }
  return stubPlan() ?? subscriptionPlanResolver.getPlan(userId)
}
