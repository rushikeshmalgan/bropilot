import { auth } from "@clerk/nextjs/server"

import { exportUserData } from "@/lib/account"
import { checkLimit } from "@/lib/rate-limit"

// Exports a user may ask for per minute. Each one reads all their chats.
const EXPORT_LIMIT = 5

// The signed-in user's own chats (every message), bots and memory notes, as a
// JSON file to download. Only ever the caller's own data.
export async function GET() {
  const { userId } = await auth()
  if (!userId) {
    return Response.json(
      { error: "Sign in to export your data.", code: "unauthorized" },
      { status: 401 }
    )
  }

  const limit = checkLimit("export", userId, EXPORT_LIMIT, 60_000)
  if (!limit.ok) {
    return Response.json(
      { error: "That's too many exports. Try again in a minute.", code: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } }
    )
  }

  const data = await exportUserData(userId)
  const day = data.exportedAt.slice(0, 10)

  return new Response(JSON.stringify(data, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="bro-pilot-export-${day}.json"`,
      "Cache-Control": "no-store",
    },
  })
}
