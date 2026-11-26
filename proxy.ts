import { clerkMiddleware } from "@clerk/nextjs/server"

export default clerkMiddleware()

export const config = {
  matcher: [
    // Left out on purpose, because no browser session ever calls them and
    // they must answer even if Clerk isn't set up: /api/health (a host's
    // health check) and /api/billing/webhook (Razorpay, which checks its own
    // signature and gives up on an answer after 5 seconds).
    "/((?!_next|api/health|api/billing/webhook|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/api/((?!health(?:/|$)|billing/webhook(?:/|$)).*)",
    "/trpc(.*)",
  ],
}
