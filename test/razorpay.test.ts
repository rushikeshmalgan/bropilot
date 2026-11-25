// The Razorpay adapter and the signature check, without reaching Razorpay: the
// SDK is replaced by a recorder.
import { createHmac } from "node:crypto"

import { beforeEach, describe, expect, it, vi } from "vitest"

import {
  cyclesFor,
  PaymentGatewayError,
  readSubscriptionEntity,
  signatureMatches,
} from "@/lib/providers/payments"
import { razorpayGateway } from "@/lib/providers/razorpay"

const sdk = vi.hoisted(() => ({
  config: null as unknown,
  calls: [] as { method: string; args: unknown[] }[],
  fail: null as unknown,
}))

vi.mock("razorpay", () => {
  const record =
    (method: string, answer: (...args: unknown[]) => unknown) =>
    async (...args: unknown[]) => {
      sdk.calls.push({ method, args })
      if (sdk.fail) {
        throw sdk.fail
      }
      return answer(...args)
    }
  const subscription = (status: string) => ({
    id: "sub_ABCDEFGHIJKLMN",
    entity: "subscription",
    plan_id: "plan_ABCDEFGHIJKLMN",
    customer_id: null,
    status,
    current_end: null,
  })
  class Razorpay {
    subscriptions = {
      create: record("subscriptions.create", () => subscription("created")),
      fetch: record("subscriptions.fetch", () => subscription("active")),
      cancel: record("subscriptions.cancel", () => subscription("cancelled")),
    }
    plans = {
      fetch: record("plans.fetch", () => ({
        id: "plan_ABCDEFGHIJKLMN",
        period: "monthly",
        interval: 1,
        item: { amount: 49_900, currency: "INR" },
      })),
    }
    constructor(config: unknown) {
      sdk.config = config
    }
  }
  return { default: Razorpay }
})

const KEY_SECRET = "test-key-secret-value"
const gateway = () =>
  razorpayGateway({
    keyId: "rzp_test_abcdef123456",
    keySecret: KEY_SECRET,
    planId: "plan_ABCDEFGHIJKLMN",
  })

const sign = (message: string, secret: string) =>
  createHmac("sha256", secret).update(message).digest("hex")

beforeEach(() => {
  sdk.calls = []
  sdk.fail = null
})

describe("the Razorpay adapter", () => {
  it("creates a subscription for the server's plan, with the user in the notes", async () => {
    const created = await gateway().createSubscription({ userId: "user_1", totalCount: 120 })
    expect(created).toEqual({
      id: "sub_ABCDEFGHIJKLMN",
      status: "created",
      planId: "plan_ABCDEFGHIJKLMN",
      customerId: null,
      currentEnd: null,
    })
    expect(sdk.calls).toEqual([
      {
        method: "subscriptions.create",
        args: [
          {
            plan_id: "plan_ABCDEFGHIJKLMN",
            total_count: 120,
            customer_notify: true,
            notes: { user_id: "user_1" },
          },
        ],
      },
    ])
  })

  it("cancels at once, not at the end of the cycle", async () => {
    expect((await gateway().cancelSubscription("sub_ABCDEFGHIJKLMN")).status).toBe("cancelled")
    expect(sdk.calls).toEqual([
      { method: "subscriptions.cancel", args: ["sub_ABCDEFGHIJKLMN", false] },
    ])
  })

  it("reads the plan's price once and remembers it", async () => {
    const payments = gateway()
    expect(await payments.fetchPlan()).toEqual({
      id: "plan_ABCDEFGHIJKLMN",
      amount: 49_900,
      currency: "INR",
      period: "monthly",
      interval: 1,
    })
    await payments.fetchPlan()
    expect(sdk.calls.filter((call) => call.method === "plans.fetch")).toHaveLength(1)
  })

  it("says test mode for test keys", () => {
    expect(gateway().testMode).toBe(true)
    expect(
      razorpayGateway({ keyId: "rzp_live_abc", keySecret: "x", planId: "plan_x" }).testMode
    ).toBe(false)
  })

  it("turns SDK errors into a message with no key in it", async () => {
    // What the SDK's request errors look like when Razorpay can't be reached:
    // the request goes with them, and the request has the key.
    sdk.fail = Object.assign(new Error("connect ECONNREFUSED"), {
      config: { auth: { username: "rzp_test_abcdef123456", password: KEY_SECRET } },
    })
    const failure = await gateway().fetchSubscription("sub_ABCDEFGHIJKLMN").catch((error) => error)
    expect(failure).toBeInstanceOf(PaymentGatewayError)
    expect(JSON.stringify({ ...failure, message: failure.message })).not.toContain(KEY_SECRET)

    sdk.fail = { statusCode: 400, error: { code: "BAD_REQUEST_ERROR", description: "x" } }
    const refused = await gateway().fetchSubscription("sub_ABCDEFGHIJKLMN").catch((error) => error)
    expect(refused).toMatchObject({ status: 400, code: "BAD_REQUEST_ERROR" })
  })

  it("accepts a checkout payment signed with the key secret for this subscription only", () => {
    const payments = gateway()
    const signature = sign("pay_1|sub_ABCDEFGHIJKLMN", KEY_SECRET)
    const check = (subscriptionId: string, value = signature) =>
      payments.isCheckoutSignatureValid({ paymentId: "pay_1", subscriptionId, signature: value })

    expect(check("sub_ABCDEFGHIJKLMN")).toBe(true)
    expect(check("sub_SOMEONEELSES1")).toBe(false)
    expect(check("sub_ABCDEFGHIJKLMN", sign("pay_1|sub_ABCDEFGHIJKLMN", "other"))).toBe(false)
  })
})

describe("signatures", () => {
  it("match only the exact message and secret, and refuse anything that isn't hex", () => {
    const body = '{"event":"subscription.charged"}'
    const good = sign(body, "secret")
    expect(signatureMatches(body, good, "secret")).toBe(true)
    expect(signatureMatches(body, good.toUpperCase(), "secret")).toBe(true)
    expect(signatureMatches(body + " ", good, "secret")).toBe(false)
    expect(signatureMatches(body, good, "other")).toBe(false)
    expect(signatureMatches(body, good.slice(2), "secret")).toBe(false)
    expect(signatureMatches(body, null, "secret")).toBe(false)
    expect(signatureMatches(body, "z".repeat(64), "secret")).toBe(false)
  })
})

describe("subscription entities", () => {
  it("are read when they look like Razorpay's, and refused otherwise", () => {
    expect(
      readSubscriptionEntity({
        id: "sub_A1",
        status: "active",
        plan_id: "plan_B2",
        customer_id: "cust_C3",
        current_end: 1_800_000_000,
        // Razorpay sends empty notes as a list.
        notes: [],
      })
    ).toEqual({
      id: "sub_A1",
      status: "active",
      planId: "plan_B2",
      customerId: "cust_C3",
      currentEnd: new Date(1_800_000_000_000),
    })
    expect(readSubscriptionEntity({ id: "sub_A1", status: "unknown" })).toBeNull()
    expect(readSubscriptionEntity({ id: "pay_A1", status: "active" })).toBeNull()
    expect(readSubscriptionEntity(null)).toBeNull()
  })

  it("ask for about ten years of billing cycles", () => {
    expect(cyclesFor({ period: "monthly", interval: 1 })).toBe(120)
    expect(cyclesFor({ period: "monthly", interval: 3 })).toBe(40)
    expect(cyclesFor({ period: "yearly", interval: 1 })).toBe(10)
    expect(cyclesFor({ period: "weekly", interval: 1 })).toBe(520)
  })
})
