// Everything one user has in the app, deleted or exported. Both take the user's
// ID from the caller, who has checked the session: nothing here can reach
// another user's rows.
import { and, asc, eq, inArray, sql } from "drizzle-orm"

import { cancelRun } from "@/lib/agent/run-store"
import { planFor } from "@/lib/billing"
import { textOfParts } from "@/lib/chat-types"
import { db } from "@/lib/db"
import {
  ACTIVE_RUN_STATUSES,
  botMemoryFiles,
  bots,
  chatBots,
  chats,
  messages,
  runs,
  subscriptions,
  usage,
} from "@/lib/db/schema"
import { getSandboxProvider } from "@/lib/providers"
import type { SandboxProvider } from "@/lib/providers/sandbox"
import { FINISHED_STATUSES } from "@/lib/providers/payments"
import { deleteBotSandbox, isPending } from "@/lib/sandbox"
import { cancelSubscriptionFor, getSubscription } from "@/lib/subscriptions"

export type DeletedCounts = {
  bots: number
  chats: number
  messages: number
  runs: number
  memoryFiles: number
  usageRows: number
  sandboxes: number
  // The subscription row (0 or 1). A live subscription is cancelled at
  // Razorpay before it goes.
  subscriptions: number
}

export type DeleteUserDataResult =
  | { ok: true; deleted: DeletedCounts }
  | { ok: false; error: string }

async function count(query: Promise<{ n: number }[]>) {
  return (await query)[0]?.n ?? 0
}

// Deletes everything the user has: their bots (with their sandboxes and
// memory), all their chats (with messages and runs, one-on-one and group),
// their usage rows and their subscription row. A live subscription is
// cancelled at Razorpay first: if that fails, nothing is deleted, so nobody
// is ever charged for an account that is gone. Sandboxes go next, at the
// provider: if one can't be removed, nothing in the database is deleted, so
// no sandbox is ever left running with nothing pointing at it. The rest goes
// in one transaction.
export async function deleteUserData(
  userId: string,
  deps: { provider?: SandboxProvider | null } = {}
): Promise<DeleteUserDataResult> {
  const provider =
    deps.provider === undefined ? getSandboxProvider() : deps.provider

  // 1. Replies being written stop first, so no worker keeps writing for a
  //    user who is gone (their writes are refused anyway once the rows go).
  const active = await db
    .select({ id: runs.id })
    .from(runs)
    .innerJoin(chats, eq(chats.id, runs.chatId))
    .where(
      and(
        eq(chats.userId, userId),
        inArray(runs.status, [...ACTIVE_RUN_STATUSES])
      )
    )
  for (const run of active) {
    await cancelRun(userId, run.id)
  }

  // 2. The subscription, at Razorpay, so no further payment can be taken.
  const subscription = await getSubscription(userId)
  let subscriptionCancelled = false
  if (subscription && !FINISHED_STATUSES.includes(subscription.status)) {
    const cancelled = await cancelSubscriptionFor(userId)
    if (!cancelled.ok) {
      return {
        ok: false,
        error:
          "Your subscription couldn't be cancelled, so nothing was deleted. Try again in a moment.",
      }
    }
    subscriptionCancelled = true
  }

  // 3. Every bot's sandbox, at the provider.
  const userBots = await db
    .select({ id: bots.id, sandboxId: bots.sandboxId })
    .from(bots)
    .where(eq(bots.userId, userId))

  let sandboxes = 0
  for (const bot of userBots) {
    const removed = await deleteBotSandbox(userId, bot.id, { provider })
    if (!removed.ok && removed.code !== "not_found") {
      return {
        ok: false,
        error: subscriptionCancelled
          ? "Your subscription is cancelled, but one of your bots' sandboxes couldn't be removed, so nothing else was deleted. Try again in a moment."
          : "One of your bots' sandboxes couldn't be removed, so nothing was deleted. Try again in a moment.",
      }
    }
    if (removed.ok && removed.removedId) {
      sandboxes++
    }
  }

  // 4. What is about to go, for the person's confirmation.
  const userChats = db
    .select({ id: chats.id })
    .from(chats)
    .where(eq(chats.userId, userId))
  const botIds = userBots.map((bot) => bot.id)
  const [chatCount, messageCount, runCount, memoryCount, usageCount] =
    await Promise.all([
      count(db.select({ n: sql<number>`count(*)::int` }).from(chats).where(eq(chats.userId, userId))),
      count(db.select({ n: sql<number>`count(*)::int` }).from(messages).where(inArray(messages.chatId, userChats))),
      count(db.select({ n: sql<number>`count(*)::int` }).from(runs).where(inArray(runs.chatId, userChats))),
      botIds.length > 0
        ? count(db.select({ n: sql<number>`count(*)::int` }).from(botMemoryFiles).where(inArray(botMemoryFiles.botId, botIds)))
        : Promise.resolve(0),
      count(db.select({ n: sql<number>`count(*)::int` }).from(usage).where(eq(usage.userId, userId))),
    ])

  // 5. One transaction. Deleting chats takes their messages, runs and
  //    participants with them; deleting bots takes their memory.
  const [, deletedBots, , deletedSubscriptions] = await db.batch([
    db.delete(chats).where(eq(chats.userId, userId)),
    db
      .delete(bots)
      .where(eq(bots.userId, userId))
      .returning({ id: bots.id, sandboxId: bots.sandboxId }),
    db.delete(usage).where(eq(usage.userId, userId)),
    db
      .delete(subscriptions)
      .where(eq(subscriptions.userId, userId))
      .returning({ userId: subscriptions.userId }),
  ])

  // A reply may have made a sandbox after step 2. Its ID was on the bot's row
  // when the row was deleted: remove that one too.
  for (const bot of deletedBots) {
    const before = userBots.find((b) => b.id === bot.id)?.sandboxId
    if (
      provider &&
      bot.sandboxId &&
      !isPending(bot.sandboxId) &&
      bot.sandboxId !== before
    ) {
      await provider.delete(bot.sandboxId).catch((error) => {
        console.error(
          "A sandbox made during account deletion couldn't be removed:",
          error instanceof Error ? error.name : "unknown error"
        )
      })
      sandboxes++
    }
  }

  return {
    ok: true,
    deleted: {
      bots: deletedBots.length,
      chats: chatCount,
      messages: messageCount,
      runs: runCount,
      memoryFiles: memoryCount,
      usageRows: usageCount,
      sandboxes,
      subscriptions: deletedSubscriptions.length,
    },
  }
}

export type UserExport = {
  format: "bro-pilot-export"
  version: 1
  exportedAt: string
  bots: {
    id: string
    name: string
    job: string
    instructions: string | null
    createdAt: string
  }[]
  chats: {
    id: string
    title: string
    group: boolean
    bots: string[]
    createdAt: string
    messages: {
      id: string
      role: "user" | "assistant"
      bot: string | null
      status: string
      text: string
      // Tool calls and their results, as saved (screenshots never are).
      parts: unknown
      createdAt: string
    }[]
  }[]
  memory: { bot: string; path: string; content: string; updatedAt: string }[]
  // The Pro subscription as the app knows it. Razorpay holds the payments
  // and invoices; no card or UPI details exist here to export.
  subscription: {
    plan: "free" | "pro"
    status: string
    razorpaySubscriptionId: string
    currentPeriodEnd: string | null
    cancelled: boolean
  } | null
}

// The user's own chats, with every message, plus their bots and memory notes,
// as plain JSON they can keep.
export async function exportUserData(userId: string): Promise<UserExport> {
  const [botRows, chatRows, subscription] = await Promise.all([
    db.select().from(bots).where(eq(bots.userId, userId)).orderBy(asc(bots.createdAt)),
    db.select().from(chats).where(eq(chats.userId, userId)).orderBy(asc(chats.createdAt)),
    getSubscription(userId),
  ])

  const chatIds = chatRows.map((chat) => chat.id)
  const botIds = botRows.map((bot) => bot.id)
  const [messageRows, participantRows, memoryRows] = await Promise.all([
    chatIds.length > 0
      ? db
          .select()
          .from(messages)
          .where(inArray(messages.chatId, chatIds))
          .orderBy(asc(messages.createdAt))
      : Promise.resolve([]),
    chatIds.length > 0
      ? db
          .select({ chatId: chatBots.chatId, botId: chatBots.botId })
          .from(chatBots)
          .where(inArray(chatBots.chatId, chatIds))
      : Promise.resolve([]),
    botIds.length > 0
      ? db
          .select()
          .from(botMemoryFiles)
          .where(inArray(botMemoryFiles.botId, botIds))
          .orderBy(asc(botMemoryFiles.path))
      : Promise.resolve([]),
  ])

  const botName = new Map(botRows.map((bot) => [bot.id, bot.name]))

  return {
    format: "bro-pilot-export",
    version: 1,
    exportedAt: new Date().toISOString(),
    bots: botRows.map((bot) => ({
      id: bot.id,
      name: bot.name,
      job: bot.job,
      instructions: bot.instructions,
      createdAt: bot.createdAt.toISOString(),
    })),
    chats: chatRows.map((chat) => ({
      id: chat.id,
      title: chat.title,
      group: chat.botId === null,
      bots: participantRows
        .filter((row) => row.chatId === chat.id)
        .map((row) => botName.get(row.botId) ?? "deleted bot"),
      createdAt: chat.createdAt.toISOString(),
      messages: messageRows
        .filter((message) => message.chatId === chat.id)
        .map((message) => ({
          id: message.id,
          role: message.role,
          bot: message.botId ? (botName.get(message.botId) ?? "deleted bot") : null,
          status: message.status,
          text: textOfParts(message.parts),
          parts: message.parts,
          createdAt: message.createdAt.toISOString(),
        })),
    })),
    memory: memoryRows.map((file) => ({
      bot: botName.get(file.botId) ?? "deleted bot",
      path: file.path,
      content: file.content,
      updatedAt: file.updatedAt.toISOString(),
    })),
    subscription: subscription
      ? {
          plan: planFor(subscription),
          status: subscription.status,
          razorpaySubscriptionId: subscription.razorpaySubscriptionId,
          currentPeriodEnd: subscription.currentPeriodEnd?.toISOString() ?? null,
          cancelled: subscription.cancelAtPeriodEnd,
        }
      : null,
  }
}
