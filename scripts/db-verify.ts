// Proves the schema applies cleanly to a brand-new, empty Postgres database,
// the same way production gets it: with `drizzle-kit push` and nothing else.
//
//   npm run db:verify
//
// It uses PGlite (real Postgres compiled to WebAssembly) in a temporary
// folder, so it needs no network, no Neon branch and no credentials, and it
// can't touch the dev or production database. After the push it writes a few
// rows and checks the rules the app relies on: the foreign keys that cascade,
// one unfinished reply per chat, one usage row per user and month, and unique
// memory paths per bot. The temporary database is deleted at the end.
//
// To check against a real fresh Neon branch instead, see docs/database.md.
import { execFile } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { promisify } from "node:util"

import { PGlite } from "@electric-sql/pglite"

function fail(message: string): never {
  throw new Error(message)
}

// The tables the app uses. A table missing after the push means the schema
// and this list disagree.
export const EXPECTED_TABLES = [
  "billing_events",
  "bot_memory_files",
  "bots",
  "chat_bots",
  "chats",
  "messages",
  "runs",
  "subscriptions",
  "usage",
]

export async function verifySchema(log: (line: string) => void = console.log) {
  const dir = mkdtempSync(path.join(tmpdir(), "bropilot-schema-"))
  const dataDir = path.join(dir, "db")

  try {
    // The same push production uses, against the empty database. --force is
    // safe here: there is nothing in it to lose. It runs from the temporary
    // folder, where there is no drizzle.config.ts, so it can only ever use the
    // database named here, never the one in .env.local.
    // drizzle-kit reads the schema path as a glob, which needs forward slashes
    // (a Windows path with backslashes matches nothing).
    const root = process.cwd()
    const slashes = (p: string) => p.replace(/\\/g, "/")
    // Not execFileSync: a synchronous child process blocks the caller's event
    // loop for as long as drizzle-kit runs, and inside the test runner that
    // starved Vitest's own messages until they timed out.
    await promisify(execFile)(
      process.execPath,
      [
        path.join(root, "node_modules", "drizzle-kit", "bin.cjs"),
        "push",
        "--dialect=postgresql",
        "--driver=pglite",
        `--url=${slashes(dataDir)}`,
        `--schema=${slashes(path.join(root, "lib", "db", "schema.ts"))}`,
        "--force",
      ],
      { cwd: dir, timeout: 150_000 }
    )
    log("ok   drizzle-kit push applied the schema to an empty database")

    const db = new PGlite(dataDir)
    try {
      const tables = (
        await db.query<{ table_name: string }>(
          "select table_name from information_schema.tables where table_schema = 'public' order by table_name"
        )
      ).rows.map((row) => row.table_name)
      for (const table of EXPECTED_TABLES) {
        if (!tables.includes(table)) {
          fail(`table ${table} is missing after the push`)
        }
      }
      log(`ok   all ${EXPECTED_TABLES.length} tables exist`)

      // A bot, a chat with it, a message and a reply in progress.
      await db.exec(`
        insert into bots (id, user_id, name, job, avatar) values ('b1', 'u1', 'Ada', 'Helper', 'ada');
        insert into chats (id, user_id, bot_id, title) values ('c1', 'u1', 'b1', 'Hi');
        insert into chat_bots (chat_id, bot_id) values ('c1', 'b1');
        insert into messages (id, chat_id, role, parts) values ('m1', 'c1', 'user', '[]');
        insert into runs (id, chat_id, bot_id, user_message_id, assistant_message_id) values ('r1', 'c1', 'b1', 'm1', 'a1');
        insert into bot_memory_files (bot_id, path, content) values ('b1', 'index.md', 'notes');
        insert into usage (user_id, month, runs) values ('u1', '2026-11', 1);
        insert into subscriptions (user_id, razorpay_subscription_id, razorpay_plan_id, status) values ('u1', 'sub_1', 'plan_1', 'created');
        insert into billing_events (id, event) values ('evt_1', 'subscription.activated');
      `)
      log("ok   rows can be written to every table")

      // Rules the app depends on, enforced by the database itself.
      const refused = async (sql: string, rule: string) => {
        try {
          await db.exec(sql)
        } catch {
          log(`ok   ${rule}`)
          return
        }
        fail(`the database allowed what it must refuse: ${rule}`)
      }
      await refused(
        "insert into runs (id, chat_id, bot_id, user_message_id, assistant_message_id) values ('r2', 'c1', 'b1', 'm1', 'a2')",
        "a second unfinished reply in the same chat is refused"
      )
      await refused(
        "insert into usage (user_id, month, runs) values ('u1', '2026-11', 1)",
        "a second usage row for the same user and month is refused"
      )
      await refused(
        "insert into bot_memory_files (bot_id, path, content) values ('b1', 'index.md', 'again')",
        "a second memory file with the same path is refused"
      )
      await refused(
        "insert into subscriptions (user_id, razorpay_subscription_id, razorpay_plan_id, status) values ('u2', 'sub_1', 'plan_1', 'created')",
        "a Razorpay subscription can belong to one person only"
      )
      await refused(
        "insert into billing_events (id, event) values ('evt_1', 'subscription.activated')",
        "a webhook event is recorded once"
      )

      // Once the reply has finished, the next one may start.
      await db.exec(`
        update runs set status = 'done' where id = 'r1';
        insert into runs (id, chat_id, bot_id, user_message_id, assistant_message_id) values ('r2', 'c1', 'b1', 'm1', 'a2');
      `)
      log("ok   a new reply can start once the last one has finished")

      // Deleting a chat takes its messages and runs with it; deleting a bot
      // takes its memory.
      await db.exec("delete from chats where id = 'c1'; delete from bots where id = 'b1';")
      for (const table of ["messages", "runs", "chat_bots", "bot_memory_files"]) {
        const left = (await db.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0].n
        if (left !== 0) {
          fail(`deleting the chat and bot left ${left} row(s) in ${table}`)
        }
      }
      log("ok   deleting a chat or a bot removes what belongs to it")
    } finally {
      await db.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// Run directly: print the checks and exit with 1 on the first failure.
if (process.argv[1] && path.basename(process.argv[1]).startsWith("db-verify")) {
  verifySchema().then(
    () => {
      console.log("PASS")
      process.exit(0)
    },
    (error) => {
      console.error(`FAIL: ${error instanceof Error ? error.message : String(error)}`)
      process.exit(1)
    }
  )
}
