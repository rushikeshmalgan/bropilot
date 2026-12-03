// Buying Pro with Razorpay: checkout and confirming a payment, against the dev
// database and an in-memory Razorpay.
import { eq } from "drizzle-orm"
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { POST as postCheckout } from "@/app/api/billing/checkout/route"
import { POST as postConfirm } from "@/app/api/billing/confirm/route"
import { cancelMySubscription } from "@/lib/actions"
import { getPlan, overridePlanResolver, planFor } from "@/lib/billing"
import { db } from "@/lib/db"
import { subscriptions } from "@/lib/db/schema"
import { overrideProviders, resetProviderOverrides } from "@/lib/providers"
import { getSubscription, startCheckout } from "@/lib/subscriptions"
import { activeBotIds } from "@/lib/usage"

import { fakePayments } from "./fakes/fake-payments"
import {
  cleanupUser,
  createTestBot,
  setSubscription,
  testUserId,
  TEST_PLAN_ID,
} from "./helpers/db"
import { signInAs, signOut } from "./helpers/session"

const DAY = 24 * 60 * 60 * 1000

describe("buying Pro", () => {
  const users: string[] = []
  const newUser = () => {
    const id = testUserId()
    users.push(id)
    return id
  }
  let razorpay: ReturnType<typeof fakePayments>

  beforeEach(() => {
    // The real plan check, not the "everyone is Pro" one most tests use.
    overridePlanResolver(null)
    razorpay = fakePayments()
    overrideProviders({ payments: razorpay.gateway })
  })

  afterEach(() => {
    resetProviderOverrides()
    signOut()
    vi.restoreAllMocks()
  })

  afterAll(async () => {
    await Promise.all(users.map(cleanupUser))
  })

  // The route takes no request at all: whatever a browser sends can't reach it.
  const checkout = () => postCheckout()
  const confirm = (body: unknown) =>
    postConfirm(
      new Request("http://localhost/api/billing/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
    )

  describe("checkout", () => {
    it("needs someone signed in", async () => {
      const response = await checkout()
      expect(response.status).toBe(401)
      expect(razorpay.calls).toEqual([])
    })

    it("makes a subscription for the signed-in person and the server's plan only", async () => {
      // POST takes no arguments, so a body naming another person or a cheaper
      // plan has nowhere to go.
      expect(postCheckout.length).toBe(0)

      const user = newUser()
      const someoneElse = newUser()
      signInAs(user)

      const response = await checkout()
      expect(response.status).toBe(200)
      expect(response.headers.get("Cache-Control")).toBe("no-store")
      const body = await response.json()
      expect(body).toEqual({
        subscriptionId: expect.stringMatching(/^sub_/),
        keyId: "rzp_test_fakekey000001",
        testMode: true,
      })

      // Made for this person, with the plan from the server's settings and
      // about ten years of monthly cycles.
      expect(razorpay.calls.find((call) => call.method === "createSubscription")?.args).toEqual([
        { userId: user, totalCount: 120 },
      ])
      expect(razorpay.subscriptions.get(body.subscriptionId)).toMatchObject({
        userId: user,
        planId: TEST_PLAN_ID,
      })
      expect(await getSubscription(user)).toMatchObject({
        razorpaySubscriptionId: body.subscriptionId,
        razorpayPlanId: TEST_PLAN_ID,
        status: "created",
      })
      // The other person got nothing, and nobody is Pro before paying.
      expect(await getSubscription(someoneElse)).toBeNull()
      expect(await getPlan(user)).toBe("free")
    })

    it("opens the same unpaid subscription again instead of making another", async () => {
      const user = newUser()
      signInAs(user)
      const first = await (await checkout()).json()
      const second = await (await checkout()).json()
      expect(second.subscriptionId).toBe(first.subscriptionId)
      expect(razorpay.calls.filter((call) => call.method === "createSubscription")).toHaveLength(1)
    })

    it("won't start a second subscription for someone on Pro, or whose payment is being confirmed", async () => {
      const user = newUser()
      signInAs(user)
      const { subscriptionId } = await (await checkout()).json()
      razorpay.pay(subscriptionId)

      // The row still says "created" (no webhook yet); Razorpay is asked.
      const response = await checkout()
      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({ code: "already_pro" })
      expect(await getPlan(user)).toBe("pro")

      const other = newUser()
      signInAs(other)
      const second = await (await checkout()).json()
      razorpay.setStatus(second.subscriptionId, "authenticated")
      const confirming = await checkout()
      expect(confirming.status).toBe(409)
      expect(await confirming.json()).toMatchObject({ code: "confirming" })

      expect(razorpay.calls.filter((call) => call.method === "createSubscription")).toHaveLength(2)
      expect(razorpay.calls.filter((call) => call.method === "cancelSubscription")).toEqual([])
    })

    it("cancels a subscription whose renewals failed before starting a new one", async () => {
      const user = newUser()
      signInAs(user)
      const { subscriptionId: old } = await (await checkout()).json()
      razorpay.pay(old)
      // Renewals failed long ago and Razorpay gave up: Free now.
      razorpay.setStatus(old, "halted", new Date(Date.now() - 20 * DAY))
      await db
        .update(subscriptions)
        .set({ paymentFailedAt: new Date(Date.now() - 20 * DAY) })
        .where(eq(subscriptions.userId, user))

      const response = await checkout()
      expect(response.status).toBe(200)
      const { subscriptionId } = await response.json()
      expect(subscriptionId).not.toBe(old)
      // The old one can never be charged again, and it was stopped before the
      // new one was made.
      expect(razorpay.subscriptions.get(old)?.status).toBe("cancelled")
      const cancelled = razorpay.calls.findIndex((call) => call.method === "cancelSubscription")
      const created = razorpay.calls.findLastIndex((call) => call.method === "createSubscription")
      expect(cancelled).toBeGreaterThan(-1)
      expect(cancelled).toBeLessThan(created)
      expect(await getSubscription(user)).toMatchObject({
        razorpaySubscriptionId: subscriptionId,
        status: "created",
        paymentFailedAt: null,
      })
    })

    it("keeps one subscription when two checkouts start at once, and cancels the spare", async () => {
      const user = newUser()
      const results = await Promise.all([startCheckout(user), startCheckout(user)])
      const row = await getSubscription(user)
      const live = [...razorpay.subscriptions.values()].filter(
        (subscription) => subscription.status !== "cancelled"
      )
      // Whatever the interleaving, exactly one subscription is left to pay,
      // and it is the one in the row.
      expect(live.map((subscription) => subscription.id)).toEqual([row?.razorpaySubscriptionId])
      for (const result of results) {
        if (result.ok) {
          expect(result.subscriptionId).toBe(row?.razorpaySubscriptionId)
        } else {
          expect(result).toMatchObject({ status: 409, code: "checkout_open" })
        }
      }
    })

    it("says so when payments aren't set up, or Razorpay can't be reached", async () => {
      const user = newUser()
      signInAs(user)

      overrideProviders({ payments: null })
      const off = await checkout()
      expect(off.status).toBe(503)
      expect(await off.json()).toMatchObject({ code: "not_configured" })

      overrideProviders({ payments: razorpay.gateway })
      razorpay.state.unreachable = true
      vi.spyOn(console, "error").mockImplementation(() => {})
      const down = await checkout()
      expect(down.status).toBe(502)
      expect(await getSubscription(user)).toBeNull()
    })

    it("limits how often one person can start a checkout", async () => {
      const user = newUser()
      signInAs(user)
      const statuses: number[] = []
      for (let i = 0; i < 11; i++) {
        statuses.push((await checkout()).status)
      }
      expect(statuses.slice(0, 10).every((status) => status === 200)).toBe(true)
      expect(statuses[10]).toBe(429)
    })
  })

  describe("confirming a payment", () => {
    it("checks Razorpay's signature against the person's own subscription, then turns Pro on", async () => {
      const user = newUser()
      signInAs(user)
      const { subscriptionId } = await (await checkout()).json()
      razorpay.pay(subscriptionId)

      // A made-up signature, or a real one for somebody else's subscription.
      const forged = await confirm({
        razorpay_payment_id: "pay_1",
        razorpay_signature: "a".repeat(64),
      })
      expect(forged.status).toBe(400)
      const elsewhere = await confirm({
        razorpay_payment_id: "pay_1",
        razorpay_signature: razorpay.sign("pay_1", "sub_SOMEONEELSES01"),
      })
      expect(elsewhere.status).toBe(400)
      expect((await getSubscription(user))?.status).toBe("created")

      const genuine = await confirm({
        razorpay_payment_id: "pay_1",
        razorpay_signature: razorpay.sign("pay_1", subscriptionId),
        // The browser can't point the confirmation at another subscription.
        razorpay_subscription_id: "sub_SOMEONEELSES01",
      })
      expect(genuine.status).toBe(200)
      expect(await genuine.json()).toEqual({ plan: "pro" })
      expect(await getSubscription(user)).toMatchObject({
        status: "active",
        razorpayCustomerId: "cust_FAKECUSTOMER01",
      })
      expect(await getPlan(user)).toBe("pro")
    })

    it("refuses anything that isn't a confirmation, and people with nothing to confirm", async () => {
      expect((await confirm({})).status).toBe(401)
      const user = newUser()
      signInAs(user)
      expect((await confirm({ razorpay_payment_id: "x" })).status).toBe(400)
      expect(
        (await confirm({ razorpay_payment_id: "pay_1", razorpay_signature: "a".repeat(64) }))
          .status
      ).toBe(404)
    })

    it("can't make someone Pro with another person's paid subscription", async () => {
      const payer = newUser()
      const owner = newUser()
      const row = await setSubscription(owner, { status: "created" })
      razorpay.adopt(row.razorpaySubscriptionId, owner)
      razorpay.pay(row.razorpaySubscriptionId)

      signInAs(payer)
      const attempt = await confirm({
        razorpay_payment_id: "pay_2",
        razorpay_signature: razorpay.sign("pay_2", row.razorpaySubscriptionId),
      })
      expect(attempt.status).toBe(404)
      expect(await getPlan(payer)).toBe("free")
    })
  })
})

describe("cancelling Pro", () => {
  const users: string[] = []
  const newUser = () => {
    const id = testUserId()
    users.push(id)
    return id
  }
  let razorpay: ReturnType<typeof fakePayments>

  beforeEach(() => {
    overridePlanResolver(null)
    razorpay = fakePayments()
    overrideProviders({ payments: razorpay.gateway })
  })

  afterEach(() => {
    resetProviderOverrides()
    signOut()
    vi.restoreAllMocks()
  })

  afterAll(async () => {
    await Promise.all(users.map(cleanupUser))
  })

  // A person paying for Pro, paid up for `days` more days.
  const payingUser = async (days = 10) => {
    const user = newUser()
    const periodEnd = new Date(Date.now() + days * DAY)
    const row = await setSubscription(user, { status: "active", currentPeriodEnd: periodEnd })
    razorpay.adopt(row.razorpaySubscriptionId, user, "active")
    return { user, periodEnd, id: row.razorpaySubscriptionId }
  }

  it("keeps what was paid for after a cancel, and no more", () => {
    const NOW = new Date("2026-11-26T12:00:00Z")
    const days = (n: number) => new Date(NOW.getTime() + n * DAY)
    const state = (values: Partial<Parameters<typeof planFor>[0] & object>) => ({
      status: "cancelled" as const,
      currentPeriodEnd: days(10),
      cancelAtPeriodEnd: true,
      paymentFailedAt: null,
      ...values,
    })

    // Cancelled, finished or paused: Pro until the paid period ends.
    for (const status of ["cancelled", "completed", "paused"] as const) {
      expect(planFor(state({ status }), NOW), status).toBe("pro")
      expect(planFor(state({ status, currentPeriodEnd: days(-0.01) }), NOW), status).toBe("free")
      expect(planFor(state({ status, currentPeriodEnd: null }), NOW), status).toBe("free")
    }
    // Cancelled while still active at Razorpay: no slack past the end.
    expect(planFor(state({ status: "active", currentPeriodEnd: days(-1) }), NOW)).toBe("free")
    // Cancelled while a renewal was failing: the period end is the unpaid
    // cycle's, so only the grace days from the failure are left.
    expect(planFor(state({ currentPeriodEnd: days(29), paymentFailedAt: days(-1) }), NOW)).toBe("pro")
    expect(planFor(state({ currentPeriodEnd: days(29), paymentFailedAt: days(-4) }), NOW)).toBe("free")
  })

  it("cancels at Razorpay at once, and keeps Pro until the paid period ends", async () => {
    const { user, periodEnd, id } = await payingUser()
    signInAs(user)

    expect(await cancelMySubscription()).toEqual({ ok: true, endsAt: periodEnd.toISOString() })
    // Nothing more can be charged...
    expect(razorpay.subscriptions.get(id)?.status).toBe("cancelled")
    expect(await getSubscription(user)).toMatchObject({ status: "cancelled", cancelAtPeriodEnd: true })
    // ...and the month already paid for is kept.
    expect(await getPlan(user)).toBe("pro")

    // Cancelling again is fine, and doesn't bother Razorpay.
    expect(await cancelMySubscription()).toEqual({ ok: true, endsAt: periodEnd.toISOString() })
    expect(razorpay.calls.filter((call) => call.method === "cancelSubscription")).toHaveLength(1)

    // A new subscription can't start while the paid period lasts.
    const again = await startCheckout(user)
    expect(again).toMatchObject({ ok: false, status: 409, code: "already_pro" })
    expect(again.ok ? "" : again.error).toContain("runs until")
  })

  it("drops to Free when the paid period or the grace days are over, and extra bots become read-only", async () => {
    const { user } = await payingUser()
    for (let i = 0; i < 5; i++) {
      await createTestBot(user, { name: `Bot ${i}` })
    }
    expect(await activeBotIds(user, await getPlan(user))).toHaveLength(5)

    // The paid period of a cancelled subscription is over.
    await db
      .update(subscriptions)
      .set({ status: "cancelled", cancelAtPeriodEnd: true, currentPeriodEnd: new Date(Date.now() - DAY) })
      .where(eq(subscriptions.userId, user))
    expect(await getPlan(user)).toBe("free")
    // The Free plan's three stay usable; the other two are kept, read-only.
    expect(await activeBotIds(user, await getPlan(user))).toHaveLength(3)

    // Same after a renewal failed four days ago.
    await db
      .update(subscriptions)
      .set({ status: "halted", cancelAtPeriodEnd: false, paymentFailedAt: new Date(Date.now() - 4 * DAY) })
      .where(eq(subscriptions.userId, user))
    expect(await getPlan(user)).toBe("free")
    expect(await activeBotIds(user, await getPlan(user))).toHaveLength(3)
  })

  it("can only ever cancel the signed-in person's own subscription", async () => {
    // It takes no arguments: there is no way to name someone else's.
    expect(cancelMySubscription.length).toBe(0)
    const me = await payingUser()
    const other = await payingUser()

    expect(await cancelMySubscription()).toEqual({ error: "You need to be signed in." })
    signInAs(me.user)
    expect(await cancelMySubscription()).toMatchObject({ ok: true })

    expect(razorpay.subscriptions.get(other.id)?.status).toBe("active")
    expect((await getSubscription(other.user))?.status).toBe("active")
    expect(await getPlan(other.user)).toBe("pro")
  })

  it("says so when there is nothing to cancel, or Razorpay can't be reached", async () => {
    signInAs(newUser())
    expect(await cancelMySubscription()).toEqual({
      error: "You don't have a subscription to cancel.",
    })

    const { user } = await payingUser()
    signInAs(user)
    razorpay.state.unreachable = true
    vi.spyOn(console, "error").mockImplementation(() => {})
    expect(await cancelMySubscription()).toEqual({
      error: expect.stringContaining("nothing was cancelled"),
    })
    expect(await getSubscription(user)).toMatchObject({ status: "active", cancelAtPeriodEnd: false })
  })

  it("accepts a subscription already cancelled from the UPI app, before its webhook arrives", async () => {
    const { user, id } = await payingUser()
    razorpay.setStatus(id, "cancelled")
    signInAs(user)

    expect(await cancelMySubscription()).toMatchObject({ ok: true })
    expect(await getSubscription(user)).toMatchObject({ status: "cancelled", cancelAtPeriodEnd: true })
  })
})

describe("switching from test keys to live keys", () => {
  const user = testUserId()

  afterEach(() => {
    resetProviderOverrides()
    signOut()
  })

  afterAll(async () => {
    await cleanupUser(user)
  })

  it("forgets test purchases: no Pro, a fresh checkout, and nothing asked of live Razorpay about them", async () => {
    overridePlanResolver(null)
    const row = await setSubscription(user, { status: "active", testMode: true })
    const test = fakePayments()
    overrideProviders({ payments: test.gateway })
    expect(await getPlan(user)).toBe("pro")

    const live = fakePayments()
    overrideProviders({ payments: { ...live.gateway, testMode: false } })
    expect(await getPlan(user)).toBe("free")
    expect(await getSubscription(user)).toBeNull()
    signInAs(user)
    expect(await cancelMySubscription()).toEqual({
      error: "You don't have a subscription to cancel.",
    })
    expect(live.calls).toEqual([])

    // Subscribing for real replaces the test row.
    const started = await startCheckout(user)
    expect(started.ok).toBe(true)
    const now = await getSubscription(user)
    expect(now).toMatchObject({ testMode: false, status: "created" })
    expect(now?.razorpaySubscriptionId).not.toBe(row.razorpaySubscriptionId)
    expect(live.calls.map((call) => call.method)).toEqual(["fetchPlan", "createSubscription"])
  })
})
