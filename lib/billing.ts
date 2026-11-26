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
import type { PlanId } from "@/lib/plans"

// How long Pro lasts after a renewal fails, while Razorpay retries the charge
// (UPI and cards: once a day for three days, then the subscription halts).
// Also the slack after the end of a paid period, so a renewal that went
// through but whose webhook is late doesn't drop anyone to Free.
export const RENEWAL_GRACE_DAYS = 3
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
      return planFor(row)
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
