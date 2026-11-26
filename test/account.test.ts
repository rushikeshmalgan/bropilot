// A person's own account: export everything, or delete everything. Only ever
// their own data, and only while signed in.
import { eq, inArray, sql } from "drizzle-orm"
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { GET as exportRoute } from "@/app/api/account/export/route"
import { deleteMyAccount } from "@/lib/actions"
import { deleteUserData, type UserExport } from "@/lib/account"
import { DELETE_ACCOUNT_CONFIRMATION } from "@/lib/account-confirm"
import { executeRun } from "@/lib/agent/execute-run"
import { insertChat } from "@/lib/chat-store"
import { db } from "@/lib/db"
import { botMemoryFiles, bots, chats, messages, runs } from "@/lib/db/schema"
import { writeMemory } from "@/lib/memory"
import { monthKey } from "@/lib/plans"
import { overrideProviders, resetProviderOverrides } from "@/lib/providers"
import { checkLimit } from "@/lib/rate-limit"
import { getOrCreateSandbox } from "@/lib/sandbox"
import { getSubscription } from "@/lib/subscriptions"
import { getUsage } from "@/lib/usage"

import { fakeModel } from "./fakes/fake-model"
import { fakePayments } from "./fakes/fake-payments"
import { fakeRunQueue } from "./fakes/fake-run-queue"
import { fakeSandbox } from "./fakes/fake-sandbox"
import { cleanupUser, createTestBot, setSubscription, testUserId } from "./helpers/db"
import { newChat, send } from "./helpers/runs"
import { session, signInAs, signOut } from "./helpers/session"

const FAST = { retryBaseMs: 20, progressIntervalMs: 50 }
const users: string[] = []

// A user with everything a user can have: two bots (one with a sandbox and
// memory), a finished one-on-one chat, a group chat, a reply still queued, and
// a month of usage.
async function fullUser(sandbox: ReturnType<typeof fakeSandbox>) {
  const userId = testUserId()
  users.push(userId)
  const ada = await createTestBot(userId, { name: "Ada" })
  const bob = await createTestBot(userId, { name: "Bob" })

  const queue = fakeRunQueue({ autoRun: false })
  overrideProviders({ runQueue: queue, sandbox })

  const chatId = await newChat(userId, ada.id)
  const first = await send(userId, chatId, `A secret plan of ${userId}`)
  await executeRun(first.run.runId, { ...FAST, model: fakeModel([{ text: ["Noted."] }]) })

  const groupId = await insertChat(userId, { botIds: [ada.id, bob.id], title: "Both", group: true })
  if (!groupId) throw new Error("no group chat")
  const pending = await send(userId, groupId, "Still waiting for this one")

  await writeMemory(userId, ada.id, {
    path: "index.md",
    content: `notes about ${userId}`,
    expectedVersion: null,
  })
  await getOrCreateSandbox(userId, ada.id, { provider: sandbox, plan: "pro" })

  return { userId, ada, bob, chatId, groupId, queue, pendingRunId: pending.run.runId }
}

// How many rows of each kind a user has left.
async function rowsOf(userId: string, botIds: string[]) {
  const chatIds = (await db.select({ id: chats.id }).from(chats).where(eq(chats.userId, userId))).map((c) => c.id)
  const n = async (q: Promise<unknown[]>) => (await q).length
  return {
    bots: await n(db.select().from(bots).where(eq(bots.userId, userId))),
    chats: chatIds.length,
    messages: chatIds.length ? await n(db.select().from(messages).where(inArray(messages.chatId, chatIds))) : 0,
    runs: chatIds.length ? await n(db.select().from(runs).where(inArray(runs.chatId, chatIds))) : 0,
    memory: botIds.length ? await n(db.select().from(botMemoryFiles).where(inArray(botMemoryFiles.botId, botIds))) : 0,
    usage: Number((await db.execute(sql`select count(*)::int as n from usage where user_id = ${userId}`)).rows[0]?.n ?? 0),
  }
}

beforeEach(() => {
  session.deletedClerkUsers = []
  session.clerkDeleteFails = false
})

afterEach(() => {
  resetProviderOverrides()
  signOut()
})

afterAll(async () => {
  await Promise.all(users.map(cleanupUser))
})

describe("deleting an account", () => {
  it("removes every bot, chat, message, reply, memory note, usage row and sandbox, and the sign-in", async () => {
    const sandbox = fakeSandbox()
    const me = await fullUser(sandbox)
    const other = await fullUser(sandbox)
    const myBots = [me.ada.id, me.bob.id]

    const before = await rowsOf(me.userId, myBots)
    expect(before).toMatchObject({ bots: 2, chats: 2, memory: 1, usage: 1 })
    expect(before.messages).toBeGreaterThanOrEqual(3)
    expect(before.runs).toBe(2)
    const myBox = [...sandbox.boxes.values()].find((box) => box.botId === me.ada.id)
    expect(myBox).toBeDefined()
    const otherBefore = await rowsOf(other.userId, [other.ada.id, other.bob.id])
    // The queue that is in use when the account is deleted, and the queue's
    // ID for my reply that is still waiting.
    const queue = fakeRunQueue({ autoRun: false })
    overrideProviders({ runQueue: queue, sandbox })
    const [waiting] = await db
      .select({ triggerRunId: runs.triggerRunId })
      .from(runs)
      .where(eq(runs.id, me.pendingRunId))

    signInAs(me.userId)
    expect(await deleteMyAccount(DELETE_ACCOUNT_CONFIRMATION)).toEqual({ ok: true })

    expect(await rowsOf(me.userId, myBots)).toEqual({
      bots: 0,
      chats: 0,
      messages: 0,
      runs: 0,
      memory: 0,
      usage: 0,
    })
    // The sandbox is gone at the provider, the queued reply was cancelled in
    // the queue, and Clerk was asked to delete exactly this user.
    expect(sandbox.boxes.has(myBox!.id)).toBe(false)
    expect(queue.cancelled).toEqual([waiting.triggerRunId])
    expect(session.deletedClerkUsers).toEqual([me.userId])

    // Someone else's account is untouched, sandbox included.
    expect(await rowsOf(other.userId, [other.ada.id, other.bob.id])).toEqual(otherBefore)
    expect([...sandbox.boxes.values()].some((box) => box.botId === other.ada.id)).toBe(true)
  })

  it("deletes nothing if a sandbox can't be removed, so none is left running unowned", async () => {
    const sandbox = fakeSandbox({ failDeleteFor: () => true })
    const me = await fullUser(sandbox)
    const before = await rowsOf(me.userId, [me.ada.id, me.bob.id])

    signInAs(me.userId)
    const result = await deleteMyAccount(DELETE_ACCOUNT_CONFIRMATION)
    expect(result).toEqual({ error: expect.stringContaining("nothing was deleted") })

    const after = await rowsOf(me.userId, [me.ada.id, me.bob.id])
    expect({ ...after, runs: before.runs }).toEqual(before)
    expect(session.deletedClerkUsers).toEqual([])
  })

  it("says so if Clerk can't close the sign-in, after the data is gone", async () => {
    const me = await fullUser(fakeSandbox())
    session.clerkDeleteFails = true

    signInAs(me.userId)
    const result = await deleteMyAccount(DELETE_ACCOUNT_CONFIRMATION)
    expect(result).toEqual({ error: expect.stringContaining("sign-in account couldn't be closed") })
    expect((await rowsOf(me.userId, [me.ada.id, me.bob.id])).bots).toBe(0)
  })

  it("needs the person signed in, the confirmation word, and a moment between tries", async () => {
    const me = await fullUser(fakeSandbox())

    expect(await deleteMyAccount(DELETE_ACCOUNT_CONFIRMATION)).toEqual({
      error: "You need to be signed in.",
    })

    signInAs(me.userId)
    for (const word of ["", "delete", "yes", " DELETE please"]) {
      expect(await deleteMyAccount(word)).toEqual({ error: expect.stringContaining("to confirm") })
    }
    expect((await rowsOf(me.userId, [me.ada.id, me.bob.id])).bots).toBe(2)

    for (let i = 0; i < 60; i++) checkLimit("actions", me.userId, 60, 60_000)
    expect(await deleteMyAccount(DELETE_ACCOUNT_CONFIRMATION)).toEqual({
      error: expect.stringContaining("too quickly"),
    })
    expect((await rowsOf(me.userId, [me.ada.id, me.bob.id])).bots).toBe(2)
    expect(session.deletedClerkUsers).toEqual([])
  })

  it("works for an account with nothing in it", async () => {
    const userId = testUserId()
    users.push(userId)
    const result = await deleteUserData(userId, { provider: fakeSandbox() })
    expect(result).toEqual({
      ok: true,
      deleted: { bots: 0, chats: 0, messages: 0, runs: 0, memoryFiles: 0, usageRows: 0, sandboxes: 0, subscriptions: 0 },
    })
  })

  it("cancels a paid subscription at Razorpay first, and deletes nothing if it can't", async () => {
    const razorpay = fakePayments()
    overrideProviders({ payments: razorpay.gateway })
    const userId = testUserId()
    users.push(userId)
    const bot = await createTestBot(userId, { name: "Ada" })
    const row = await setSubscription(userId, { status: "active" })
    razorpay.adopt(row.razorpaySubscriptionId, userId, "active")

    // Razorpay can't be reached: the subscription would go on charging, so
    // nothing at all is deleted.
    razorpay.state.unreachable = true
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    expect(await deleteUserData(userId, { provider: fakeSandbox() })).toEqual({
      ok: false,
      error: expect.stringContaining("subscription couldn't be cancelled, so nothing was deleted"),
    })
    expect(await getSubscription(userId)).not.toBeNull()
    expect((await rowsOf(userId, [bot.id])).bots).toBe(1)
    logged.mockRestore()

    razorpay.state.unreachable = false
    expect(await deleteUserData(userId, { provider: fakeSandbox() })).toMatchObject({
      ok: true,
      deleted: { bots: 1, subscriptions: 1 },
    })
    expect(razorpay.subscriptions.get(row.razorpaySubscriptionId)?.status).toBe("cancelled")
    expect(await getSubscription(userId)).toBeNull()
  })

  it("only deletes the row of a subscription that has already ended", async () => {
    const razorpay = fakePayments()
    overrideProviders({ payments: razorpay.gateway })
    const userId = testUserId()
    users.push(userId)
    await setSubscription(userId, { status: "cancelled" })

    expect(await deleteUserData(userId, { provider: fakeSandbox() })).toMatchObject({
      ok: true,
      deleted: { subscriptions: 1 },
    })
    expect(razorpay.calls).toEqual([])
  })
})

describe("exporting an account", () => {
  async function download(userId: string | null) {
    if (userId) signInAs(userId)
    else signOut()
    return exportRoute()
  }

  it("gives the person their own chats with every message, their bots and memory, and nobody else's", async () => {
    const me = await fullUser(fakeSandbox())
    const other = await fullUser(fakeSandbox())

    const response = await download(me.userId)
    expect(response.status).toBe(200)
    expect(response.headers.get("Content-Disposition")).toMatch(/^attachment; filename="bro-pilot-export-\d{4}-\d{2}-\d{2}\.json"$/)
    expect(response.headers.get("Cache-Control")).toBe("no-store")

    const text = await response.text()
    const data = JSON.parse(text) as UserExport
    expect(data.format).toBe("bro-pilot-export")
    expect(data.bots.map((b) => b.name).sort()).toEqual(["Ada", "Bob"])
    expect(data.chats).toHaveLength(2)
    const single = data.chats.find((c) => c.id === me.chatId)!
    expect(single.messages.map((m) => m.text)).toEqual([`A secret plan of ${me.userId}`, "Noted."])
    expect(single.messages[1].bot).toBe("Ada")
    expect(data.chats.find((c) => c.id === me.groupId)).toMatchObject({ group: true, bots: expect.arrayContaining(["Ada", "Bob"]) })
    expect(data.memory).toEqual([
      expect.objectContaining({ bot: "Ada", path: "index.md", content: `notes about ${me.userId}` }),
    ])
    expect(data.subscription).toBeNull()

    // Nothing of the other user's.
    expect(text).not.toContain(other.userId)
    expect(text).not.toContain(other.chatId)
    expect(text).not.toContain(other.ada.id)
  })

  it("is refused to anyone not signed in, and limited for those who are", async () => {
    expect((await download(null)).status).toBe(401)

    const userId = testUserId()
    users.push(userId)
    for (let i = 0; i < 5; i++) {
      expect((await download(userId)).status).toBe(200)
    }
    const limited = await download(userId)
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0)
  })

  it("is an empty but valid file for a new account", async () => {
    const userId = testUserId()
    users.push(userId)
    const data = (await (await download(userId)).json()) as UserExport
    expect(data).toMatchObject({ bots: [], chats: [], memory: [], subscription: null })
    expect((await getUsage(userId, monthKey())).runs).toBe(0)
  })

  it("includes the person's subscription, with no payment details because none are kept", async () => {
    const userId = testUserId()
    users.push(userId)
    const periodEnd = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000)
    const row = await setSubscription(userId, { status: "active", currentPeriodEnd: periodEnd })
    const data = (await (await download(userId)).json()) as UserExport
    expect(data.subscription).toEqual({
      plan: "pro",
      status: "active",
      razorpaySubscriptionId: row.razorpaySubscriptionId,
      currentPeriodEnd: periodEnd.toISOString(),
      cancelled: false,
    })
  })
})
