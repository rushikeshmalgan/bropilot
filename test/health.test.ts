// /api/health is public, so what it says must be safe for anyone to read:
// 503 when the database is down (so a host can react), and never a secret, a
// connection detail, a setting's name or anything about a user, up or down.
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server"
import { sql } from "drizzle-orm"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { GET } from "@/app/api/health/route"
import { db } from "@/lib/db"
import { resetHealthCache } from "@/lib/health"
import { config as proxyConfig } from "@/proxy"

// What a real driver error can look like. None of it may reach the response
// or the log.
const LEAKY_ERROR = new Error(
  "connect ECONNREFUSED ep-secret-host-123.neon.tech: password authentication failed for user neondb_owner " +
    "(postgresql://neondb_owner:npg_NotARealPassword9@ep-secret-host-123.neon.tech/neondb)"
)
const LEAKY_PARTS = [
  "ECONNREFUSED",
  "neon.tech",
  "neondb_owner",
  "npg_",
  "password",
  "postgres",
  "ep-secret",
]

// Values of the server's own settings long enough to be secrets.
function settingValues() {
  return Object.values(process.env).filter(
    (value): value is string => typeof value === "string" && value.length >= 12
  )
}

beforeAll(async () => {
  // Open the database connection first, so a slow first connection isn't
  // mistaken for the database being down.
  await db.execute(sql`select 1`)
})

afterEach(() => {
  vi.restoreAllMocks()
  resetHealthCache()
})

describe("/api/health when the database is down", () => {
  it("answers 503, and says nothing about why", async () => {
    vi.spyOn(db, "execute").mockRejectedValue(LEAKY_ERROR)
    const logged: string[] = []
    for (const method of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(" "))
      })
    }

    const response = await GET()
    expect(response.status).toBe(503)
    expect(response.headers.get("Cache-Control")).toBe("no-store")

    const text = await response.text()
    expect(JSON.parse(text)).toMatchObject({ status: "down", database: "error" })
    for (const part of LEAKY_PARTS) {
      expect(text, part).not.toContain(part)
      expect(logged.join("\n"), part).not.toContain(part)
    }
  })
})

describe("/api/health when everything is up", () => {
  it("answers 200 with four plain fields, no setting values, no cookies", async () => {
    const response = await GET()
    expect(response.status).toBe(200)
    expect(response.headers.get("Set-Cookie")).toBeNull()

    const text = await response.text()
    const body = JSON.parse(text) as Record<string, unknown>
    expect(Object.keys(body).sort()).toEqual([
      "database",
      "features",
      "missingRequired",
      "status",
    ])
    expect(body.database).toBe("ok")
    expect(Object.values(body.features as object).every((v) => typeof v === "boolean")).toBe(true)
    expect(typeof body.missingRequired).toBe("number")

    for (const value of settingValues()) {
      expect(text).not.toContain(value)
    }
    expect(text).not.toMatch(/[A-Z][A-Z0-9]+_[A-Z0-9_]+/)
  })
})

describe("who handles /api/health", () => {
  it("is left out of Clerk's proxy, so it answers without a session and without Clerk", () => {
    const matches = (url: string) =>
      unstable_doesMiddlewareMatch({ config: proxyConfig, url })

    expect(matches("/api/health")).toBe(false)
    // Everything else still goes through Clerk.
    expect(matches("/api/chat")).toBe(true)
    expect(matches("/api/healthz")).toBe(true)
    expect(matches("/api/runs/abc")).toBe(true)
    expect(matches("/chat/abc")).toBe(true)
    expect(matches("/")).toBe(true)
  })
})
