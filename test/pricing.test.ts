// The pricing page, what it says about a subscription, and the upgrade link on
// plan refusals.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import PricingPage from "@/app/pricing/page"
import { BotSandbox } from "@/components/bot-sandbox"
import { ChatView } from "@/components/chat-view"
import { PricingView, type PricingViewProps } from "@/components/pricing-view"
import { RefusalNote } from "@/components/upgrade-link"
import { describeSubscription, formatPrice, overridePlanResolver } from "@/lib/billing"
import { PLANS, PRICING_PATH, formatTokens, planFeatures } from "@/lib/plans"
import { overrideProviders, resetProviderOverrides } from "@/lib/providers"

import { fakePayments } from "./fakes/fake-payments"
import { cleanupUser, setSubscription, testUserId } from "./helpers/db"
import { signInAs, signOut } from "./helpers/session"

// The components that refresh the page after an action need a router, which
// only exists inside Next.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
  usePathname: () => "/",
}))

const DAY = 24 * 60 * 60 * 1000
const NOW = new Date("2026-11-26T06:00:00Z")
const days = (n: number) => new Date(NOW.getTime() + n * DAY)
const link = `href="${PRICING_PATH}"`

const view = (props: Partial<PricingViewProps> = {}) =>
  renderToStaticMarkup(
    createElement(PricingView, {
      signedIn: false,
      plan: null,
      price: "₹499 a month",
      payments: { ready: true, testMode: false },
      subscription: null,
      canSubscribe: false,
      ...props,
    })
  )

describe("the pricing page", () => {
  it("shows both plans with the limits from lib/plans.ts", () => {
    const html = view()
    for (const id of ["free", "pro"] as const) {
      for (const feature of planFeatures(id)) {
        expect(html, feature).toContain(feature)
      }
    }
    expect(html).toContain(`Up to ${PLANS.free.maxBots} bots`)
    expect(html).toContain(`Up to ${PLANS.pro.maxBots} bots`)
    expect(html).toContain(`${PLANS.pro.runsPerMonth} replies a month`)
    expect(html).toContain(`${formatTokens(PLANS.pro.tokensPerMonth)} model tokens a month`)
    expect(html).toContain("₹499 a month")
    expect(html).toContain("₹0")
    expect(html).toContain('href="/terms"')
  })

  it("sends someone signed out to sign up, and back here afterwards", () => {
    const html = view()
    expect(html).toContain(`href="/sign-up?redirect_url=${PRICING_PATH}"`)
    expect(html).toContain(`href="/sign-in?redirect_url=${PRICING_PATH}"`)
    expect(html).not.toContain("Upgrade to Pro</button>")
    expect(html).not.toContain("Cancel subscription")
  })

  it("offers the upgrade button to a signed-in Free user only", () => {
    const free = view({ signedIn: true, plan: "free", canSubscribe: true })
    expect(free).toContain("Upgrade to Pro")
    const pro = view({ signedIn: true, plan: "pro" })
    expect(pro).not.toContain("Upgrade to Pro")
    expect(pro).toContain("Your plan")
  })

  it("has a Manage subscription section with cancel for a subscriber", () => {
    const html = view({
      signedIn: true,
      plan: "pro",
      subscription: { text: "Pro is on. It renews on 26 Dec 2026.", canCancel: true, endsOn: "26 Dec 2026" },
    })
    expect(html).toContain("Manage subscription")
    expect(html).toContain("It renews on 26 Dec 2026.")
    expect(html).toContain("Cancel subscription")
  })

  it("says when payments aren't set up, or are in test mode", () => {
    const off = view({ signedIn: true, plan: "free", price: null, payments: { ready: false, testMode: false } })
    expect(off).toContain("Not on sale yet")
    expect(off).toContain("Payments aren&#x27;t set up")
    expect(view({ payments: { ready: true, testMode: true } })).toContain("Test mode: no real money is charged.")
    expect(view()).not.toContain("Test mode")
  })

  it("writes Razorpay's price in rupees, from paise", () => {
    const plan = { amount: 49_900, currency: "INR", period: "monthly" as const, interval: 1 }
    expect(formatPrice(plan)).toBe("₹499 a month")
    expect(formatPrice({ ...plan, amount: 49_950 })).toBe("₹499.50 a month")
    expect(formatPrice({ ...plan, amount: 12_345_600, period: "yearly" })).toBe("₹1,23,456 a year")
    expect(formatPrice({ ...plan, interval: 3 })).toBe("₹499 every 3 months")
  })
})

describe("what the page says about a subscription", () => {
  const state = (values: Record<string, unknown> = {}) => ({
    status: "active" as const,
    currentPeriodEnd: days(30),
    cancelAtPeriodEnd: false,
    paymentFailedAt: null,
    ...values,
  })
  const say = (values: Record<string, unknown>) => describeSubscription(state(values), NOW)

  it("says nothing without a subscription that was ever paid", () => {
    expect(describeSubscription(null, NOW)).toBeNull()
    expect(say({ status: "created" })).toBeNull()
    expect(say({ status: "expired" })).toBeNull()
  })

  it("says when an active one renews", () => {
    expect(say({})).toEqual({
      text: "Pro is on. It renews on 26 Dec 2026.",
      canCancel: true,
      endsOn: "26 Dec 2026",
    })
    expect(say({ currentPeriodEnd: days(-10) })).toMatchObject({
      text: expect.stringContaining("hasn't arrived"),
      canCancel: true,
    })
  })

  it("explains a failed renewal, during the grace days and after", () => {
    const during = say({ status: "pending", paymentFailedAt: days(-1) })
    expect(during?.text).toContain("Pro stays on until 28 Nov 2026")
    expect(during?.canCancel).toBe(true)
    const after = say({ status: "halted", paymentFailedAt: days(-5) })
    expect(after?.text).toContain("Pro has ended")
    expect(after?.canCancel).toBe(true)
  })

  it("says until when Pro lasts after a cancel, and offers nothing more to cancel", () => {
    expect(say({ status: "cancelled", cancelAtPeriodEnd: true })).toEqual({
      text: "Your subscription is cancelled. Nothing more will be charged. Pro stays on until 26 Dec 2026.",
      canCancel: false,
      endsOn: "26 Dec 2026",
    })
    expect(say({ status: "cancelled", currentPeriodEnd: days(-1) })?.text).toContain("Pro has ended")
    // Cancelled while a renewal was failing: only the grace days.
    expect(say({ status: "cancelled", paymentFailedAt: days(-1) })?.text).toContain("28 Nov 2026")
    expect(say({ status: "completed" })?.text).toContain("finished")
    // A paused subscription could be resumed and charged, so it can be cancelled.
    expect(say({ status: "paused" })?.canCancel).toBe(true)
  })

  it("says a payment is being confirmed", () => {
    expect(say({ status: "authenticated", currentPeriodEnd: null })?.text).toContain("being confirmed")
  })
})

describe("app/pricing", () => {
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

  const props = async () => (await PricingPage()).props as PricingViewProps

  it("is open to anyone, and shows Razorpay's price", async () => {
    signOut()
    expect(await props()).toMatchObject({
      signedIn: false,
      plan: null,
      price: "₹499 a month",
      payments: { ready: true, testMode: true },
      subscription: null,
    })
  })

  it("lets a Free user subscribe, and shows a subscriber their own subscription only", async () => {
    const free = newUser()
    const subscriber = newUser()
    await setSubscription(subscriber, { status: "active" })

    signInAs(free)
    expect(await props()).toMatchObject({ plan: "free", canSubscribe: true, subscription: null })

    signInAs(subscriber)
    expect(await props()).toMatchObject({
      plan: "pro",
      canSubscribe: false,
      subscription: { canCancel: true, text: expect.stringContaining("renews on") },
    })

    await setSubscription(free, { status: "authenticated", currentPeriodEnd: null })
    signInAs(free)
    expect(await props()).toMatchObject({ plan: "free", canSubscribe: false })
  })

  it("still shows the plans when Razorpay can't be reached or isn't set up", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    razorpay.state.unreachable = true
    expect(await props()).toMatchObject({ price: null, payments: { ready: true } })
    expect(logged).toHaveBeenCalled()

    overrideProviders({ payments: null })
    expect(await props()).toMatchObject({ price: null, payments: { ready: false } })
  })
})

describe("the upgrade link on plan refusals", () => {
  it("sits next to a refused form", () => {
    const refused = renderToStaticMarkup(
      createElement(RefusalNote, { message: "The Free plan includes 3 bots.", upgrade: true })
    )
    expect(refused).toContain(link)
    const mistake = renderToStaticMarkup(
      createElement(RefusalNote, { message: "Pick at least one bot.", upgrade: false })
    )
    expect(mistake).not.toContain(link)
  })

  it("is on the Sandbox tab on Free, and not on Pro", () => {
    const tab = (plan: "free" | "pro") =>
      renderToStaticMarkup(
        createElement(BotSandbox, {
          botId: "b1",
          botName: "Ada",
          status: { configured: true, state: "none" },
          plan,
        })
      )
    expect(tab("free")).toContain(link)
    expect(tab("free")).toContain("Sandboxes aren&#x27;t part of the Free plan")
    expect(tab("pro")).not.toContain(link)
  })

  it("is under a read-only chat when an upgrade would help", () => {
    const chat = (canUpgrade: boolean) =>
      renderToStaticMarkup(
        createElement(ChatView, {
          chat: { id: "c1", title: "Hi", isGroup: false },
          bots: [{ id: "b1", name: "Ada", job: "Helper", avatar: "ada" }],
          readOnly: true,
          canUpgrade,
        })
      )
    expect(chat(true)).toContain(link)
    expect(chat(false)).not.toContain(link)
  })
})
