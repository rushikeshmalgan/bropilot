// One person through Free, Pro and back, with the plan read from the
// subscriptions table exactly as production reads it: no test stand-in for the
// plan, NODE_ENV=production, and a leftover BILLING_STUB_PLAN=pro that must be
// ignored.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { POST as postScreen } from "@/app/api/bots/[id]/screen/route"
import { POST as postChat } from "@/app/api/chat/route"
import { createBot, createChat, createGroupChat } from "@/lib/actions"
import { getPlan, overridePlanResolver } from "@/lib/billing"
import { PLANS, READ_ONLY_BOT_MESSAGE, monthKey } from "@/lib/plans"
import { overrideProviders, resetProviderOverrides } from "@/lib/providers"
import { getOrCreateSandbox } from "@/lib/sandbox"
import { countBots } from "@/lib/usage"

import { fakeRunQueue } from "./fakes/fake-run-queue"
import { fakeSandbox } from "./fakes/fake-sandbox"
import { cleanupUser, setSubscription, setUsage, testUserId } from "./helpers/db"
import { finishActiveRuns, newChat } from "./helpers/runs"
import { signInAs, signOut } from "./helpers/session"

const DAY = 24 * 60 * 60 * 1000
const MONTH = monthKey()

describe("a person's limits follow their subscription", () => {
  const users: string[] = []
  const newUser = () => {
    const id = testUserId()
    users.push(id)
    return id
  }
  let sandbox: ReturnType<typeof fakeSandbox>

  beforeEach(() => {
    overridePlanResolver(null)
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("BILLING_STUB_PLAN", "pro")
    sandbox = fakeSandbox()
    overrideProviders({ runQueue: fakeRunQueue({ autoRun: false }), sandbox })
  })

  afterEach(() => {
    resetProviderOverrides()
    vi.unstubAllEnvs()
    signOut()
  })

  afterAll(async () => {
    await Promise.all(users.map(cleanupUser))
  })

  const addBot = (name: string) => createBot({ name, job: "Tester", instructions: "", avatar: "ada" })

  async function ask(chatId: string) {
    const response = await postChat(
      new Request("http://localhost/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: chatId, text: "Hi" }),
      })
    )
    return { status: response.status, body: await response.json() }
  }

  async function openScreen(botId: string) {
    const response = await postScreen(
      new Request("http://localhost/screen", { method: "POST", body: "{}" }),
      { params: Promise.resolve({ id: botId }) }
    )
    return response.json()
  }

  const useSandbox = async (userId: string, botId: string) =>
    getOrCreateSandbox(userId, botId, { provider: sandbox, plan: await getPlan(userId) })

  it("refuses Free at each limit, allows Pro, and keeps extra bots read-only after Pro ends", async () => {
    const user = newUser()
    signInAs(user)

    // No subscription: Free, whatever the leftover development setting says.
    expect(await getPlan(user)).toBe("free")

    // 1. Bots.
    const ids: string[] = []
    for (let i = 0; i < PLANS.free.maxBots; i++) {
      const made = await addBot(`Bot ${i}`)
      if (!("id" in made)) throw new Error(made.error)
      ids.push(made.id)
    }
    expect(await addBot("One too many")).toMatchObject({
      error: expect.stringContaining(`includes ${PLANS.free.maxBots} bots`),
      upgrade: true,
    })

    // 2. Replies this month.
    const chatId = await newChat(user, ids[0])
    await setUsage(user, MONTH, { runs: PLANS.free.runsPerMonth })
    expect(await ask(chatId)).toMatchObject({ status: 402, body: { code: "plan_limit", upgrade: true } })

    // 3. Model tokens this month.
    await setUsage(user, MONTH, { inputTokens: PLANS.free.tokensPerMonth })
    expect(await ask(chatId)).toMatchObject({ status: 402, body: { code: "plan_limit", upgrade: true } })

    // 4. A sandbox.
    expect(await useSandbox(user, ids[0])).toMatchObject({ ok: false, code: "plan_limit" })
    expect(sandbox.boxes.size).toBe(0)

    // 5. The screen.
    expect(await openScreen(ids[0])).toMatchObject({ configured: true, reason: "plan" })

    // Subscribed: the same person is allowed at each of them.
    await setSubscription(user, { status: "active" })
    expect(await getPlan(user)).toBe("pro")

    const fourth = await addBot("Fourth")
    expect(fourth).toHaveProperty("id")
    const fourthId = (fourth as { id: string }).id

    await setUsage(user, MONTH, { runs: PLANS.free.runsPerMonth })
    expect((await ask(chatId)).status).toBeLessThan(300)
    await finishActiveRuns(user)
    await setUsage(user, MONTH, { inputTokens: PLANS.free.tokensPerMonth })
    expect((await ask(chatId)).status).toBeLessThan(300)
    await finishActiveRuns(user)

    expect(await useSandbox(user, ids[0])).toMatchObject({ ok: true })
    expect(await openScreen(ids[0])).not.toHaveProperty("reason", "plan")
    const fourthChat = await newChat(user, fourthId)

    // Cancelled, and the paid period is over: Free again.
    await setSubscription(user, {
      status: "cancelled",
      cancelAtPeriodEnd: true,
      currentPeriodEnd: new Date(Date.now() - DAY),
    })
    expect(await getPlan(user)).toBe("free")
    await setUsage(user, MONTH, {})

    // Nothing is deleted. The first three bots work; the fourth is read-only.
    expect(await countBots(user)).toBe(PLANS.free.maxBots + 1)
    expect((await ask(chatId)).status).toBeLessThan(300)
    await finishActiveRuns(user)
    expect(await ask(fourthChat)).toMatchObject({
      status: 403,
      body: { code: "bot_read_only", error: READ_ONLY_BOT_MESSAGE, upgrade: true },
    })
    expect(await createChat(fourthId)).toEqual({ error: READ_ONLY_BOT_MESSAGE, upgrade: true })
    expect(await createGroupChat({ name: "G", botIds: [ids[0], fourthId] })).toEqual({
      error: READ_ONLY_BOT_MESSAGE,
      upgrade: true,
    })
    expect(await openScreen(ids[0])).toMatchObject({ reason: "plan" })
  })

  it("offers no upgrade to a Pro user at Pro's own limits", async () => {
    const user = newUser()
    signInAs(user)
    await setSubscription(user, { status: "active" })
    const made = await addBot("Only")
    const botId = (made as { id: string }).id
    const chatId = await newChat(user, botId)

    await setUsage(user, MONTH, { runs: PLANS.pro.runsPerMonth })
    const refused = await ask(chatId)
    expect(refused).toMatchObject({ status: 402, body: { code: "plan_limit" } })
    expect(refused.body.upgrade).toBeUndefined()
  })
})
