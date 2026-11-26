import { getWebhookSecret } from "@/lib/providers"
import { signatureMatches } from "@/lib/providers/payments"
import { handleWebhookEvent } from "@/lib/subscriptions"

// Razorpay's events are a few kilobytes. Anything far bigger isn't one.
const MAX_BODY_BYTES = 256 * 1024

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } })

// Razorpay's webhook. Written from "Validate and Test Webhooks" and "Best
// Practices" in Razorpay's docs (read 2026-11-26):
// - X-Razorpay-Signature is HMAC-SHA256 of the raw body with the webhook
//   secret. It is checked on the bytes as they arrived, before anything is
//   parsed, and in constant time.
// - x-razorpay-event-id is unique per event; Razorpay delivers at least once,
//   so an event already handled is skipped.
// - Events can arrive out of order; lib/subscriptions.ts ignores one older
//   than what was already applied.
// - Anything but a 2xx is retried for 24 hours, and the webhook is switched
//   off after a day of failures, so a 2xx goes back for every genuine event,
//   including ones this app has no use for. A server error (500) is left to
//   Razorpay to retry.
//
// The Clerk middleware is kept off this path (proxy.ts): Razorpay has no
// session, and the signature is the only thing that is trusted.
export async function POST(request: Request) {
  const secret = getWebhookSecret()
  if (!secret) {
    return json({ error: "Webhooks aren't set up on this server." }, 503)
  }

  const declared = Number(request.headers.get("content-length"))
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return json({ error: "Too large." }, 413)
  }
  const raw = await request.text()
  if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) {
    return json({ error: "Too large." }, 413)
  }

  if (!signatureMatches(raw, request.headers.get("x-razorpay-signature"), secret)) {
    return json({ error: "Signature doesn't match." }, 400)
  }

  let payload: unknown
  try {
    payload = JSON.parse(raw)
  } catch {
    return json({ error: "Not JSON." }, 400)
  }

  const eventId = request.headers.get("x-razorpay-event-id")?.trim().slice(0, 200) || null
  const outcome = await handleWebhookEvent(eventId, payload)
  return json({ ok: true, outcome })
}
