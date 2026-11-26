// Razorpay's webhook: signatures, duplicates, order, and what each event does
// to the subscription row. Against the dev database.
import { createHmac } from "node:crypto"

import { like } from "drizzle-orm"
import { nanoid } from "nanoid"
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server"
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest"

import { POST as postWebhook } from "@/app/api/billing/webhook/route"
import { getPlan, overridePlanResolver } from "@/lib/billing"
import { db } from "@/lib/db"
import { billingEvents } from "@/lib/db/schema"
import { overrideProviders, resetProviderOverrides } from "@/lib/providers"
import { getSubscription } from "@/lib/subscriptions"
import { config as proxyConfig } from "@/proxy"

import { cleanupUser, setSubscription, testSubscriptionId, testUserId, TEST_PLAN_ID } from "./helpers/db"

const SECRET = "test-webhook-secret-value"
const DAY_SECONDS = 24 * 60 * 60
const nowSeconds = () => Math.floor(Date.now() / 1000)

const sign = (raw: string, secret = SECRET) =>
  createHmac("sha256", secret).update(raw).digest("hex")

// An event shaped like Razorpay's sample payloads.
function event(
  name: string,
  subscription: {
    id: string
    status: string
    current_end?: number | null
    customer_id?: string | null
    notes?: unknown
  },
  createdAt = nowSeconds()
) {
  return {
    entity: "event",
    account_id: "acc_TESTACCOUNT001",
    event: name,
    contains: ["subscription"],
    payload: {
      subscription: {
        entity: {
          entity: "subscription",
          plan_id: TEST_PLAN_ID,
          customer_id: null,
          current_end: null,
          notes: [],
          ...subscription,
        },
      },
    },
    created_at: createdAt,
  }
}

type Delivery = { eventId?: string | null; signature?: string | null; raw?: string }

async function deliver(body: unknown, options: Delivery = {}) {
  const raw = options.raw ?? JSON.stringify(body)
  const headers: Record<string, string> = { "Content-Type": "application/json" }
  const signature = options.signature === undefined ? sign(raw) : options.signature
  if (signature !== null) {
    headers["X-Razorpay-Signature"] = signature
  }
  const eventId = options.eventId === undefined ? `test_evt_${nanoid(10)}` : options.eventId
  if (eventId !== null) {
    headers["x-razorpay-event-id"] = eventId
  }
  const response = await postWebhook(
    new Request("http://localhost/api/billing/webhook", { method: "POST", headers, body: raw })
  )
  return { status: response.status, body: await response.json() }
}

describe("the Razorpay webhook", () => {
  const users: string[] = []
  const newUser = () => {
    const id = testUserId()
    users.push(id)
    return id
  }
  // A person with an unpaid subscription, as after checkout.
  const subscriber = async () => {
    const user = newUser()
    const row = await setSubscription(user, { status: "created", currentPeriodEnd: null })
    return { user, id: row.razorpaySubscriptionId }
  }

  beforeEach(() => {
    overridePlanResolver(null)
    overrideProviders({ webhookSecret: SECRET })
  })

  afterEach(() => {
    resetProviderOverrides()
  })

  afterAll(async () => {
    await Promise.all(users.map(cleanupUser))
    await db.delete(billingEvents).where(like(billingEvents.id, "test\\_evt\\_%"))
  })

  it("refuses a missing or wrong signature, or one made for different bytes, and changes nothing", async () => {
    const { user, id } = await subscriber()
    const body = event("subscription.activated", { id, status: "active", current_end: nowSeconds() + 30 * DAY_SECONDS })
    const raw = JSON.stringify(body)

    expect((await deliver(body, { signature: null })).status).toBe(400)
    expect((await deliver(body, { signature: sign(raw, "another-secret") })).status).toBe(400)
    expect((await deliver(body, { signature: "not hex at all" })).status).toBe(400)
    // Signed over the same JSON with different spacing: the raw bytes are
    // what counts, so this is refused too.
    expect((await deliver(body, { raw: JSON.stringify(body, null, 2), signature: sign(raw) })).status).toBe(400)

    expect((await getSubscription(user))?.status).toBe("created")
    expect(await getPlan(user)).toBe("free")
  })

  it("is off until the webhook secret is set", async () => {
    overrideProviders({ webhookSecret: null })
    const { id } = await subscriber()
    const response = await deliver(event("subscription.activated", { id, status: "active" }))
    expect(response.status).toBe(503)
  })

  it("turns Pro on when the subscription is activated and charged", async () => {
    const { user, id } = await subscriber()
    const periodEnd = nowSeconds() + 30 * DAY_SECONDS

    const activated = await deliver(
      event("subscription.activated", { id, status: "active", current_end: periodEnd, customer_id: "cust_TESTCUSTOMER1" })
    )
    expect(activated).toEqual({ status: 200, body: { ok: true, outcome: "applied" } })
    expect(await getSubscription(user)).toMatchObject({
      status: "active",
      razorpayCustomerId: "cust_TESTCUSTOMER1",
      currentPeriodEnd: new Date(periodEnd * 1000),
    })
    expect(await getPlan(user)).toBe("pro")

    // The renewal a month later moves the end forward.
    const renewed = periodEnd + 30 * DAY_SECONDS
    await deliver(event("subscription.charged", { id, status: "active", current_end: renewed }, nowSeconds() + 1))
    expect((await getSubscription(user))?.currentPeriodEnd).toEqual(new Date(renewed * 1000))
  })

  it("handles an event once, however often it is delivered", async () => {
    const { user, id } = await subscriber()
    const eventId = `test_evt_${nanoid(10)}`
    const activated = event("subscription.activated", { id, status: "active", current_end: nowSeconds() + 30 * DAY_SECONDS })

    expect((await deliver(activated, { eventId })).body.outcome).toBe("applied")
    // The same event ID again, even with a different body, is skipped.
    const again = await deliver(event("subscription.cancelled", { id, status: "cancelled" }, nowSeconds() + 5), { eventId })
    expect(again).toEqual({ status: 200, body: { ok: true, outcome: "duplicate" } })
    expect((await getSubscription(user))?.status).toBe("active")

    // Without an event ID, a repeat is still harmless: the same state is
    // written again.
    await deliver(activated, { eventId: null })
    await deliver(activated, { eventId: null })
    expect((await getSubscription(user))?.status).toBe("active")
  })

  it("ignores an event that arrives after a newer one", async () => {
    const { user, id } = await subscriber()
    const now = nowSeconds()
    await deliver(event("subscription.charged", { id, status: "active", current_end: now + 30 * DAY_SECONDS }, now))

    // authenticated happened before charged, but arrives later.
    const late = await deliver(event("subscription.authenticated", { id, status: "authenticated" }, now - 10))
    expect(late.body.outcome).toBe("stale")
    expect((await getSubscription(user))?.status).toBe("active")
    expect(await getPlan(user)).toBe("pro")
  })

  it("keeps Pro for three days after a failed renewal, from the first failure", async () => {
    const { user, id } = await subscriber()
    const start = nowSeconds() - 40 * DAY_SECONDS
    await deliver(event("subscription.charged", { id, status: "active", current_end: start + 30 * DAY_SECONDS }, start))

    // The renewal failed a day ago, and again today while Razorpay retries.
    const firstFailure = nowSeconds() - DAY_SECONDS
    await deliver(event("subscription.pending", { id, status: "pending" }, firstFailure))
    await deliver(event("subscription.pending", { id, status: "pending" }, nowSeconds()))
    expect(await getSubscription(user)).toMatchObject({
      status: "pending",
      paymentFailedAt: new Date(firstFailure * 1000),
    })
    expect(await getPlan(user)).toBe("pro")

    // A payment on a retry ends the grace period.
    await deliver(event("subscription.charged", { id, status: "active", current_end: nowSeconds() + 30 * DAY_SECONDS }, nowSeconds() + 1))
    expect(await getSubscription(user)).toMatchObject({ status: "active", paymentFailedAt: null })
  })

  it("drops to Free once the grace days after a failed renewal are over", async () => {
    const { user, id } = await subscriber()
    const start = nowSeconds() - 40 * DAY_SECONDS
    await deliver(event("subscription.charged", { id, status: "active", current_end: start + 30 * DAY_SECONDS }, start))
    await deliver(event("subscription.pending", { id, status: "pending" }, nowSeconds() - 4 * DAY_SECONDS))
    await deliver(event("subscription.halted", { id, status: "halted" }, nowSeconds() - DAY_SECONDS))

    expect((await getSubscription(user))?.status).toBe("halted")
    expect(await getPlan(user)).toBe("free")
  })

  it("records cancellation and completion", async () => {
    const { user, id } = await subscriber()
    await deliver(event("subscription.cancelled", { id, status: "cancelled", current_end: nowSeconds() - DAY_SECONDS }))
    expect((await getSubscription(user))?.status).toBe("cancelled")

    const second = await subscriber()
    await deliver(event("subscription.completed", { id: second.id, status: "completed" }))
    expect((await getSubscription(second.user))?.status).toBe("completed")
  })

  it("creates nothing for a subscription it doesn't know, whoever the notes name", async () => {
    const someone = newUser()
    const response = await deliver(
      event("subscription.activated", {
        id: testSubscriptionId(),
        status: "active",
        current_end: nowSeconds() + 30 * DAY_SECONDS,
        notes: { user_id: someone },
      })
    )
    expect(response).toEqual({ status: 200, body: { ok: true, outcome: "unknown_subscription" } })
    expect(await getSubscription(someone)).toBeNull()
    expect(await getPlan(someone)).toBe("free")
  })

  it("answers 200 to events it has no use for, and 400 to a signed body that isn't JSON", async () => {
    const payment = await deliver({ entity: "event", event: "payment.captured", payload: {}, created_at: nowSeconds() })
    expect(payment).toEqual({ status: 200, body: { ok: true, outcome: "ignored" } })

    const broken = await deliver(null, { raw: "{not json" })
    expect(broken.status).toBe(400)
  })

  it("refuses a body far bigger than any event", async () => {
    const raw = JSON.stringify({ event: "subscription.activated", padding: "x".repeat(300 * 1024) })
    expect((await deliver(null, { raw })).status).toBe(413)
  })

  it("forgets event IDs after a week", async () => {
    const old = `test_evt_old_${nanoid(8)}`
    await db.insert(billingEvents).values({
      id: old,
      event: "subscription.charged",
      receivedAt: new Date(Date.now() - 8 * DAY_SECONDS * 1000),
    })
    await deliver({ entity: "event", event: "payment.captured", payload: {}, created_at: nowSeconds() })
    const left = await db.select().from(billingEvents).where(like(billingEvents.id, old))
    expect(left).toEqual([])
  })

  it("is kept away from the Clerk middleware, unlike the other billing routes", () => {
    const matches = (url: string) =>
      unstable_doesMiddlewareMatch({ config: proxyConfig, url })
    expect(matches("/api/billing/webhook")).toBe(false)
    expect(matches("/api/billing/checkout")).toBe(true)
    expect(matches("/api/billing/confirm")).toBe(true)
    expect(matches("/api/billing/webhooks")).toBe(true)
  })
})
