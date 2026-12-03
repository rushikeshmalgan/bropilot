// A person's Pro subscription: starting a checkout, confirming it, and
// writing what Razorpay says into the `subscriptions` row that lib/billing.ts
// reads the plan from.
//
// Who a subscription belongs to is decided here, on the server, once: when it
// is created for the signed-in person. After that every update finds the row
// by Razorpay's subscription ID. Nothing a browser sends picks the person or
// the plan.
import { and, eq, isNull, lt, lte, ne, or, sql } from "drizzle-orm"

import { formatDay, fromThisKeyMode, planFor } from "@/lib/billing"
import { db } from "@/lib/db"
import { billingEvents, subscriptions, type Subscription } from "@/lib/db/schema"
import type { PlanId } from "@/lib/plans"
import { getPaymentGateway } from "@/lib/providers"
import {
  cyclesFor,
  FINISHED_STATUSES,
  readSubscriptionEntity,
  type GatewaySubscription,
  type PaymentGateway,
} from "@/lib/providers/payments"

// The person's subscription under the kind of Razorpay key in use, or null.
export async function getSubscription(userId: string): Promise<Subscription | null> {
  const [row] = await db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.userId, userId))
    .limit(1)
  return row && fromThisKeyMode(row) ? row : null
}

function isFinished(row: Pick<Subscription, "status">) {
  return FINISHED_STATUSES.includes(row.status)
}

// Writes Razorpay's view of a subscription into its row, if there is one.
//
// `eventAt` is when a webhook event happened, by Razorpay's clock. An event
// older than the newest one already applied is ignored, because Razorpay
// doesn't promise to deliver events in order. Without it (the app asked
// Razorpay directly, which is always current) the state is written as is.
//
// Writing the same thing twice changes nothing, so a repeated event is safe.
// Returns whether the row was changed.
export async function applySubscription(
  subscription: GatewaySubscription,
  eventAt: Date | null = null
): Promise<boolean> {
  const at = (eventAt ?? new Date()).toISOString()
  const failing = subscription.status === "pending" || subscription.status === "halted"
  const paying = subscription.status === "active"

  const updated = await db
    .update(subscriptions)
    .set({
      status: subscription.status,
      // Razorpay leaves these out (null) at some stages; what is known stays.
      razorpayCustomerId: subscription.customerId ?? sql`${subscriptions.razorpayCustomerId}`,
      currentPeriodEnd: subscription.currentEnd ?? sql`${subscriptions.currentPeriodEnd}`,
      // The grace period runs from the first failure, so later failures (one
      // a day while Razorpay retries) don't move it. A payment ends it.
      paymentFailedAt: failing
        ? sql`coalesce(${subscriptions.paymentFailedAt}, ${at}::timestamptz)`
        : paying
          ? null
          : sql`${subscriptions.paymentFailedAt}`,
      lastEventAt: eventAt ?? sql`${subscriptions.lastEventAt}`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(subscriptions.razorpaySubscriptionId, subscription.id),
        eventAt
          ? or(isNull(subscriptions.lastEventAt), lte(subscriptions.lastEventAt, eventAt))
          : undefined
      )
    )
    .returning({ userId: subscriptions.userId })

  return updated.length > 0
}

// Asks Razorpay for the subscription's current state and saves it.
async function refresh(gateway: PaymentGateway, row: Subscription): Promise<Subscription> {
  await applySubscription(await gateway.fetchSubscription(row.razorpaySubscriptionId))
  return (await getSubscription(row.userId)) ?? row
}

export type CheckoutResult =
  | { ok: true; subscriptionId: string; keyId: string; testMode: boolean }
  | { ok: false; status: number; error: string; code: string }

const NOT_SET_UP: CheckoutResult = {
  ok: false,
  status: 503,
  code: "not_configured",
  error: "Payments aren't set up on this server yet.",
}
const UNREACHABLE: CheckoutResult = {
  ok: false,
  status: 502,
  code: "payments_unavailable",
  error: "Couldn't reach the payment service. Try again in a minute.",
}

// Gives the signed-in person a Razorpay subscription to pay in the checkout
// window: an unpaid one they already have for the same plan, or a new one.
export async function startCheckout(userId: string): Promise<CheckoutResult> {
  const gateway = getPaymentGateway()
  if (!gateway) {
    return NOT_SET_UP
  }

  try {
    let row = await getSubscription(userId)
    // Whatever the row says, Razorpay knows better: a webhook may be late.
    if (row && !isFinished(row)) {
      row = await refresh(gateway, row)
    }

    if (row && planFor(row) === "pro") {
      return {
        ok: false,
        status: 409,
        code: "already_pro",
        error:
          row.cancelAtPeriodEnd || isFinished(row)
            ? `Your Pro plan runs until ${formatDay(row.currentPeriodEnd!)}. You can subscribe again after that.`
            : "You're already on Pro.",
      }
    }
    if (row?.status === "authenticated") {
      // Paid, and about to become active: a second subscription now would
      // charge twice.
      return {
        ok: false,
        status: 409,
        code: "confirming",
        error: "Your payment is being confirmed. Refresh the page in a minute.",
      }
    }

    // An unpaid subscription for the same plan is opened again rather than
    // making another, so two open checkout windows can't both be paid.
    if (row?.status === "created" && row.razorpayPlanId === gateway.planId) {
      return { ok: true, subscriptionId: row.razorpaySubscriptionId, keyId: gateway.keyId, testMode: gateway.testMode }
    }

    // Anything else still alive at Razorpay (an unpaid one for an old plan, a
    // renewal that failed past the grace days, a paused one) is cancelled
    // first, so it can never be charged alongside the new one.
    if (row && !isFinished(row)) {
      await applySubscription(await gateway.cancelSubscription(row.razorpaySubscriptionId))
    }

    const plan = await gateway.fetchPlan()
    const created = await gateway.createSubscription({ userId, totalCount: cyclesFor(plan) })

    const values = {
      razorpaySubscriptionId: created.id,
      razorpayPlanId: gateway.planId,
      razorpayCustomerId: created.customerId,
      status: created.status,
      testMode: gateway.testMode,
      currentPeriodEnd: created.currentEnd,
      cancelAtPeriodEnd: false,
      paymentFailedAt: null,
      lastEventAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }
    // Replaces the row only if it is still the one read above (or, when none
    // was, a leftover from the other kind of key). If another checkout for the
    // same person got there first, this one stands down.
    const [saved] = await db
      .insert(subscriptions)
      .values({ userId, ...values })
      .onConflictDoUpdate({
        target: subscriptions.userId,
        set: values,
        setWhere: row
          ? eq(subscriptions.razorpaySubscriptionId, row.razorpaySubscriptionId)
          : ne(subscriptions.testMode, gateway.testMode),
      })
      .returning({ id: subscriptions.razorpaySubscriptionId })

    if (!saved) {
      await gateway.cancelSubscription(created.id).catch(() => {})
      return {
        ok: false,
        status: 409,
        code: "checkout_open",
        error: "A checkout is already open. Try again in a moment.",
      }
    }

    return { ok: true, subscriptionId: created.id, keyId: gateway.keyId, testMode: gateway.testMode }
  } catch (error) {
    console.error(
      "Couldn't start a checkout:",
      error instanceof Error ? error.message : "unknown error"
    )
    return UNREACHABLE
  }
}

export type CancelResult =
  | { ok: true; endsAt: Date | null }
  | { ok: false; error: string; code: string }

// Cancels the person's subscription at Razorpay straight away, so nothing more
// is ever charged, and keeps Pro until the end of the period already paid for
// (planFor). `endsAt` is when Pro stops, or null if it already has.
//
// Razorpay can also cancel at the end of the cycle, but then a renewal could
// still be charged if anything went wrong in between; cancelling now and
// keeping the paid period here gives the person the same thing without that
// risk.
export async function cancelSubscriptionFor(userId: string): Promise<CancelResult> {
  const row = await getSubscription(userId)
  if (!row) {
    return { ok: false, code: "no_subscription", error: "You don't have a subscription to cancel." }
  }
  const finish = async (): Promise<CancelResult> => {
    await db
      .update(subscriptions)
      .set({ cancelAtPeriodEnd: true, updatedAt: new Date() })
      .where(eq(subscriptions.razorpaySubscriptionId, row.razorpaySubscriptionId))
    const after = await getSubscription(userId)
    return { ok: true, endsAt: after && planFor(after) === "pro" ? after.currentPeriodEnd : null }
  }
  if (isFinished(row)) {
    // Already over: nothing to stop. Saying so again is not an error.
    return finish()
  }

  const gateway = getPaymentGateway()
  if (!gateway) {
    return NOT_SET_UP as CancelResult
  }
  try {
    await applySubscription(await gateway.cancelSubscription(row.razorpaySubscriptionId))
    return finish()
  } catch (error) {
    // Razorpay refuses to cancel what is already cancelled (the person may
    // have done it from their UPI app, and the webhook is late). Ask it.
    try {
      if (isFinished(await refresh(gateway, row))) {
        return finish()
      }
    } catch {
      // Razorpay can't be reached at all; reported below.
    }
    console.error(
      "Couldn't cancel a subscription:",
      error instanceof Error ? error.message : "unknown error"
    )
    return {
      ok: false,
      code: "payments_unavailable",
      error: "Couldn't reach the payment service, so nothing was cancelled. Try again in a minute.",
    }
  }
}

export type ConfirmResult =
  | { ok: true; plan: PlanId }
  | { ok: false; status: number; error: string; code: string }

// After the checkout window reports a payment: checks Razorpay's signature on
// it, against the subscription the server holds for this person (never one
// the browser names), then reads the subscription from Razorpay so Pro starts
// without waiting for the webhook. The signature alone never grants anything.
export async function confirmCheckout(
  userId: string,
  payment: { paymentId: string; signature: string }
): Promise<ConfirmResult> {
  const gateway = getPaymentGateway()
  if (!gateway) {
    return NOT_SET_UP as ConfirmResult
  }

  const row = await getSubscription(userId)
  if (!row) {
    return { ok: false, status: 404, code: "not_found", error: "There's no checkout to confirm." }
  }
  const genuine = gateway.isCheckoutSignatureValid({
    paymentId: payment.paymentId,
    subscriptionId: row.razorpaySubscriptionId,
    signature: payment.signature,
  })
  if (!genuine) {
    return { ok: false, status: 400, code: "bad_signature", error: "That payment couldn't be confirmed." }
  }

  try {
    return { ok: true, plan: planFor(await refresh(gateway, row)) }
  } catch (error) {
    console.error(
      "Couldn't confirm a checkout:",
      error instanceof Error ? error.message : "unknown error"
    )
    return UNREACHABLE as ConfirmResult
  }
}

// The subscription events Razorpay sends that change what the app knows.
// Each carries the subscription entity, whose status is the truth at the time
// of the event, so they are all handled the same way. "Payment failed" is
// subscription.pending (a renewal failed and Razorpay retries) and
// subscription.halted (it gave up).
export const SUBSCRIPTION_EVENTS = [
  "subscription.authenticated",
  "subscription.activated",
  "subscription.charged",
  "subscription.pending",
  "subscription.halted",
  "subscription.cancelled",
  "subscription.completed",
  "subscription.paused",
  "subscription.resumed",
  "subscription.updated",
] as const

// How long handled event IDs are remembered. Razorpay retries an event for
// 24 hours, so a week is plenty.
const EVENT_MEMORY_MS = 7 * 24 * 60 * 60 * 1000

export type WebhookOutcome =
  // The row was updated.
  | "applied"
  // This event ID was handled before.
  | "duplicate"
  // A newer event for the subscription was already applied.
  | "stale"
  // No row has this subscription ID (made elsewhere, or the person deleted
  // their account). Nothing is created for it.
  | "unknown_subscription"
  // Not an event this app acts on.
  | "ignored"

// Handles one webhook whose signature has already been checked. Safe to run
// any number of times for the same event, in any order with other events.
export async function handleWebhookEvent(
  eventId: string | null,
  payload: unknown
): Promise<WebhookOutcome> {
  if (eventId) {
    const [seen] = await db
      .select({ id: billingEvents.id })
      .from(billingEvents)
      .where(eq(billingEvents.id, eventId))
      .limit(1)
    if (seen) {
      return "duplicate"
    }
  }

  const event = payload as {
    event?: unknown
    created_at?: unknown
    payload?: { subscription?: { entity?: unknown } }
  } | null
  const name = typeof event?.event === "string" ? event.event : ""
  const subscription = SUBSCRIPTION_EVENTS.includes(name as (typeof SUBSCRIPTION_EVENTS)[number])
    ? readSubscriptionEntity(event?.payload?.subscription?.entity)
    : null

  let outcome: WebhookOutcome = "ignored"
  if (subscription) {
    const seconds = event?.created_at
    const eventAt =
      typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
        ? new Date(seconds * 1000)
        : new Date()
    if (await applySubscription(subscription, eventAt)) {
      outcome = "applied"
    } else {
      const [known] = await db
        .select({ userId: subscriptions.userId })
        .from(subscriptions)
        .where(eq(subscriptions.razorpaySubscriptionId, subscription.id))
        .limit(1)
      outcome = known ? "stale" : "unknown_subscription"
    }
  }

  // Remembered only once handled: if anything above failed, Razorpay sends
  // the event again and it is handled then.
  if (eventId) {
    await db
      .insert(billingEvents)
      .values({ id: eventId, event: name.slice(0, 100) || "unknown" })
      .onConflictDoNothing()
    await db
      .delete(billingEvents)
      .where(lt(billingEvents.receivedAt, new Date(Date.now() - EVENT_MEMORY_MS)))
  }
  return outcome
}
