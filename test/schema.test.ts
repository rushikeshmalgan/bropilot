// The schema must apply cleanly to an empty database with `drizzle-kit push`
// alone (no migrations, see AGENTS.md), and the rules the app relies on must
// be enforced by the database itself. Runs against a throwaway PGlite database,
// never the dev or production one.
import { describe, expect, it } from "vitest"

import { EXPECTED_TABLES, verifySchema } from "@/scripts/db-verify"

describe("the database schema", () => {
  it("applies to an empty database with drizzle-kit push, and enforces its rules", async () => {
    const lines: string[] = []
    await verifySchema((line) => lines.push(line))

    expect(lines).toContain("ok   drizzle-kit push applied the schema to an empty database")
    expect(lines).toContain(`ok   all ${EXPECTED_TABLES.length} tables exist`)
    expect(lines.filter((line) => line.startsWith("ok   "))).toHaveLength(10)
  }, 180_000)
})
