import { sql } from "drizzle-orm"
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import { nanoid } from "nanoid"

// A type-only import: it disappears when drizzle-kit loads this file.
import type { SubscriptionStatus } from "@/lib/providers/payments"

export const bots = pgTable(
  "bots",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => nanoid()),
    // Clerk user ID
    userId: text("user_id").notNull(),
    name: text("name").notNull(),
    // Seed for the bot's generated face
    avatar: text("avatar")
      .notNull()
      .$defaultFn(() => nanoid()),
    // What the bot is for, in a phrase
    job: text("job").notNull(),
    // How the bot should go about the job
    instructions: text("instructions"),
    // Third-party sandbox ID, created lazily after the bot exists
    sandboxId: text("sandbox_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("bots_user_id_idx").on(table.userId)]
)

export type Bot = typeof bots.$inferSelect
export type NewBot = typeof bots.$inferInsert

// A conversation. One-on-one chats have botId set; group chats leave it null.
// Either way every bot in the chat has a row in chat_bots.
export const chats = pgTable(
  "chats",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => nanoid()),
    // Clerk user ID
    userId: text("user_id").notNull(),
    botId: text("bot_id").references(() => bots.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("chats_user_id_idx").on(table.userId),
    index("chats_bot_id_idx").on(table.botId),
  ]
)

// Which bots take part in a chat.
export const chatBots = pgTable(
  "chat_bots",
  {
    chatId: text("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    botId: text("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.chatId, table.botId] }),
    index("chat_bots_bot_id_idx").on(table.botId),
  ]
)

// A tool the bot called while writing a reply, with what it sent and got back.
// - running: the call was made and hasn't returned yet
// - done: `output` is the result
// - error: the call failed; `output` is { error: "..." }
export type ToolPart = {
  type: "tool"
  // The model's ID for this call; unique within the message.
  id: string
  // Which tool, for example "webSearch".
  name: string
  input: unknown
  output?: unknown
  state: "running" | "done" | "error"
}

// One part of a message, in the order it was written. New part types can be
// added to this union without a schema change.
export type MessagePart = { type: "text"; text: string } | ToolPart

// Token counts for one model reply. A count is null when the provider didn't
// report it.
export type MessageUsage = {
  inputTokens: number | null
  outputTokens: number | null
  totalTokens: number | null
}

export const messages = pgTable(
  "messages",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => nanoid()),
    chatId: text("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    role: text("role").$type<"user" | "assistant">().notNull(),
    // Which bot wrote it; null for the user's own messages.
    botId: text("bot_id").references(() => bots.id, { onDelete: "set null" }),
    parts: jsonb("parts").$type<MessagePart[]>().notNull(),
    status: text("status")
      .$type<"streaming" | "done" | "error">()
      .notNull()
      .default("done"),
    // Only set on assistant messages that came from a model call.
    usage: jsonb("usage").$type<MessageUsage>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("messages_chat_id_created_at_idx").on(table.chatId, table.createdAt)]
)

export type Chat = typeof chats.$inferSelect
export type Message = typeof messages.$inferSelect

// A run is one bot reply being produced in the background.
// - queued: saved and handed to the task queue
// - running: a worker is producing the reply
// - done / error / cancelled: finished; these never change again
export type RunStatus = "queued" | "running" | "done" | "error" | "cancelled"

export const ACTIVE_RUN_STATUSES = ["queued", "running"] as const

export const runs = pgTable(
  "runs",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => nanoid()),
    chatId: text("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    botId: text("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    // The message this run answers.
    userMessageId: text("user_message_id").notNull(),
    // Chosen when the run is created, so a retried run writes to the same
    // message instead of adding a second one. The row itself is created when
    // the run starts.
    assistantMessageId: text("assistant_message_id").notNull(),
    // The task queue's own ID for this run (a Trigger.dev run ID).
    triggerRunId: text("trigger_run_id"),
    status: text("status").$type<RunStatus>().notNull().default("queued"),
    // The plan the user was on when the reply was started ("free" or "pro").
    // The worker has no session to ask, so it reads the plan from here.
    plan: text("plan").notNull().default("free"),
    // Set once the run's tokens and sandbox time have been added to the user's
    // usage, so they can't be added twice.
    usageCountedAt: timestamp("usage_counted_at", { withTimezone: true }),
    // A message that is safe to show the user; set when status is "error".
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    index("runs_chat_id_status_idx").on(table.chatId, table.status),
    // A chat has at most one unfinished run. The database enforces it, so two
    // sends at the same moment can't both start a reply.
    uniqueIndex("runs_one_active_per_chat_idx")
      .on(table.chatId)
      .where(sql`${table.status} in ('queued', 'running')`),
  ]
)

export type Run = typeof runs.$inferSelect

// What each user has used in each calendar month (UTC). `runs` counts replies
// started; tokens and sandbox minutes are added when a reply ends. See
// lib/usage.ts for how the numbers are kept safe under parallel requests.
export const usage = pgTable(
  "usage",
  {
    // Clerk user ID
    userId: text("user_id").notNull(),
    // "2026-11"
    month: text("month").notNull(),
    runs: integer("runs").notNull().default(0),
    sandboxMinutes: integer("sandbox_minutes").notNull().default(0),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.userId, table.month] })]
)

export type UsageRow = typeof usage.$inferSelect

// A bot's memory: small text files it keeps between chats. Each bot has its
// own, and they go when the bot is deleted.
export const botMemoryFiles = pgTable(
  "bot_memory_files",
  {
    botId: text("bot_id")
      .notNull()
      .references(() => bots.id, { onDelete: "cascade" }),
    // A relative path such as "index.md" or "people/rushi.md".
    path: text("path").notNull(),
    content: text("content").notNull(),
    // Goes up by one on every save. A save names the version it started from
    // and is refused if the file has changed since.
    version: integer("version").notNull().default(1),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.botId, table.path] })]
)

export type BotMemoryFile = typeof botMemoryFiles.$inferSelect

// A person's Pro subscription with Razorpay: one row per person, for their
// latest subscription. Razorpay holds the record of what was paid; this row is
// what the app reads to decide the plan (lib/billing.ts). Razorpay's webhooks
// keep it current, and the app also asks Razorpay directly after a checkout.
// No card or UPI details exist anywhere in it: Razorpay never sends them.
export const subscriptions = pgTable("subscriptions", {
  // Clerk user ID
  userId: text("user_id").primaryKey(),
  // Set by Razorpay once the first payment is made (cust_...).
  razorpayCustomerId: text("razorpay_customer_id"),
  // sub_... A webhook is matched to a person through this, never through
  // anything the webhook says about who it is for.
  razorpaySubscriptionId: text("razorpay_subscription_id").notNull().unique(),
  // The plan it was made for (plan_...), so a subscription made for an old
  // plan isn't reused for a new one.
  razorpayPlanId: text("razorpay_plan_id").notNull(),
  status: text("status").$type<SubscriptionStatus>().notNull(),
  // Made with Razorpay test keys. A row only counts under keys of the same
  // kind (lib/billing.ts), so a free test purchase is worth nothing once the
  // live keys are in.
  testMode: boolean("test_mode").notNull().default(true),
  // The end of the billing cycle paid for.
  currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
  // The person cancelled: nothing more is charged, and Pro ends at
  // currentPeriodEnd.
  cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
  // When a renewal first failed. Pro lasts a few days past it (lib/billing.ts);
  // cleared when a payment goes through.
  paymentFailedAt: timestamp("payment_failed_at", { withTimezone: true }),
  // When the newest Razorpay event applied here happened, by Razorpay's
  // clock. An older event that arrives late is ignored.
  lastEventAt: timestamp("last_event_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
})

export type Subscription = typeof subscriptions.$inferSelect

// Razorpay webhook events already handled, by Razorpay's event ID (the
// x-razorpay-event-id header). Razorpay delivers at least once, so the same
// event can arrive again; one found here is skipped. Rows older than a week
// are removed: Razorpay stops retrying an event after 24 hours.
export const billingEvents = pgTable(
  "billing_events",
  {
    id: text("id").primaryKey(),
    // subscription.charged and so on.
    event: text("event").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("billing_events_received_at_idx").on(table.receivedAt)]
)
