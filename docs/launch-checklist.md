# Launch checklist

What has to be in place before real people use Bro Pilot, and how to tell
whether it is. Values are never written here: only names, and where each one
comes from. The list of variables is checked against `lib/env.ts` by a test,
so a variable the code reads can't be missing from this page.

## Where things are set

- **Vercel**, project `bro-pilot` > Settings > Environment Variables >
  Production. The web server reads these at runtime, and the build reads them
  too (anything named `NEXT_PUBLIC_*` is copied into the pages at build time,
  so a change needs a new deployment).
- **Trigger.dev**, project Bro-Pilot > Environment Variables > Production. The
  worker that writes replies reads these. It does not see Vercel's variables:
  a key set only on Vercel does nothing for the model, web tools or sandbox
  tools.
- **Clerk dashboard**: settings, not variables (production instance, domain,
  Billing). Clerk's keys are copied from here into Vercel.
- **Your machine** (`.env.local`): development, schema changes and smoke
  checks. Never production values unless you are running a production check on
  purpose.

## Environment variables

| Variable | Needed? | Set in | Value comes from |
| -------- | ------- | ------ | ---------------- |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Required | Vercel | Clerk > production instance > API keys (`pk_live_...`) |
| `CLERK_SECRET_KEY` | Required | Vercel | Clerk > production instance > API keys (`sk_live_...`) |
| `NEXT_PUBLIC_CLERK_SIGN_IN_URL` | Recommended | Vercel | Fixed: `/sign-in` |
| `NEXT_PUBLIC_CLERK_SIGN_UP_URL` | Recommended | Vercel | Fixed: `/sign-up` |
| `NEXT_PUBLIC_CLERK_SIGN_IN_FALLBACK_REDIRECT_URL` | Recommended | Vercel | Fixed: `/` |
| `NEXT_PUBLIC_CLERK_SIGN_UP_FALLBACK_REDIRECT_URL` | Recommended | Vercel | Fixed: `/` |
| `DATABASE_URL` | Required | Vercel **and** Trigger.dev | Neon > production branch > Connect (pooled) |
| `GOOGLE_GENERATIVE_AI_API_KEY` | Required | Trigger.dev | Google AI Studio > API keys |
| `TRIGGER_SECRET_KEY` | Required for replies | Vercel | Trigger.dev > API keys > **Production** (`tr_prod_...`), not the Development key |
| `FIRECRAWL_API_KEY` | Optional (web tools) | Trigger.dev | Firecrawl dashboard |
| `DAYTONA_API_KEY` | Optional (sandboxes, screen) | Vercel **and** Trigger.dev | Daytona > API Keys |
| `DAYTONA_SNAPSHOT` | Optional | Vercel **and** Trigger.dev | Only for a custom image; the default image has a desktop |
| `SENTRY_DSN` | Optional (error tracking) | Vercel **and** Trigger.dev | Sentry > project > Client Keys (DSN) |
| `NEXT_PUBLIC_SENTRY_DSN` | Leave unset | Vercel | Only if the browser should report to a different DSN |
| `SENTRY_TRACES_SAMPLE_RATE` | Optional | Vercel and Trigger.dev | A number from 0 to 1; default 0.1 |
| `SENTRY_ENVIRONMENT` | Optional | Vercel and Trigger.dev | For example `production` |
| `SENTRY_AUTH_TOKEN` | Optional (source maps) | Vercel | Sentry > Settings > Auth Tokens |
| `SENTRY_ORG` | Optional (source maps) | Vercel | Sentry organisation slug |
| `SENTRY_PROJECT` | Optional (source maps) | Vercel | Sentry project slug |
| `RAZORPAY_KEY_ID` | Required for payments | Vercel | Razorpay Dashboard > Account & Settings > API Keys (`rzp_test_...` until go-live, then `rzp_live_...`) |
| `RAZORPAY_KEY_SECRET` | Required for payments | Vercel | Shown once, next to the key ID, when the key is generated |
| `RAZORPAY_PLAN_ID` | Required for payments | Vercel | Razorpay Dashboard > Subscriptions > Plans (`plan_...`); test and live mode have separate plans |
| `RAZORPAY_WEBHOOK_SECRET` | Required for payments | Vercel | The secret you type when adding the webhook (Account & Settings > Webhooks); test and live mode each have their own |
| `BILLING_PROVIDER` | **Never in production** | Nowhere | Development only |
| `BILLING_STUB_PLAN` | **Never in production** | Nowhere | Development only (ignored in production anyway) |
| `DATABASE_URL_UNPOOLED` | Not for production hosts | Your machine | Neon direct connection, for `drizzle-kit push` (see `docs/database.md`) |
| `NEON_BRANCH` | Not for production hosts | Your machine | A note of which branch `.env.local` points at |
| `SMOKE_SECRET_CANARY` | Not for production hosts | Your machine | Used only by `scripts/smoke-daytona.ts` |

`/api/health` on the live site says whether the web server has what it needs
(`missingRequired` must be `0`) and which features are on. `npm run check:env`
does the same for `.env.local`, per place.

## Dashboard settings (not variables)

- **Clerk:** a production instance, with the app's own domain (Clerk asks for
  DNS records; `vercel.app` addresses can't be used for a production instance).
  Social sign-in providers need their own production credentials. Billing
  enabled with a plan whose slug is `pro` (see `docs/billing-setup.md`, written with the billing
  work).
- **Trigger.dev:** the organization must allow deployments (it currently
  answers "Deployments are not available for this organization"), then
  `npx trigger.dev@latest deploy` for the current commit.
- **Vercel:** the custom domain; the GitHub repository connected so a push to
  `main` deploys; Node.js 22; the Next.js framework preset.
- **Neon:** the production branch, and how long its restore (history) window
  is on your plan.

## Go / no-go

Every line must be **go** before launch. The way to check is next to each.

| # | Check | How to check | Go when |
| - | ----- | ------------ | ------- |
| 1 | Required settings | Open `/api/health` on the live site | `status` is `ok`, `missingRequired` is `0` |
| 2 | Database | `/api/health` | `database` is `ok` |
| 3 | Replies run in production | Trigger.dev shows a production deployment of the current commit; send a message on the live site | A reply arrives without anything running on a laptop |
| 4 | Production keys | Vercel variables | `TRIGGER_SECRET_KEY` is `tr_prod_...`; Clerk keys are `pk_live_`/`sk_live_` |
| 5 | Clerk production | Sign up and sign in on the live domain | No "development keys" warning in the browser console |
| 6 | Payments (test mode) | `docs/billing-setup.md`: buy Pro with a Stripe test card | Pro tools appear; downgrade makes extra bots read-only |
| 7 | Payments (live mode) | Only after 6; switch Stripe to live | One real purchase and refund done by you |
| 8 | Legal pages | `/terms`, `/privacy`, `/refunds` | Reviewed by a lawyer; the "DRAFT" banners removed |
| 9 | Account deletion and export | On a test account: export, then delete | The export has the chats; after deleting, the account and its data are gone |
| 10 | Schema | `npm run db:verify`, then `docs/database.md` steps on production | Push showed no drop or truncate statements |
| 11 | Restore point | Neon branches | A restore point exists from before the last production push |
| 12 | Content-Security-Policy | Signed in, use chat, settings, the screen and checkout with the browser console open | No `[Report Only]` messages; then the full policy can be enforced |
| 13 | Error tracking (recommended) | `npx tsx scripts/smoke-sentry.ts` with the production DSN | It says Sentry accepted the event |
| 14 | Sandboxes and screen (if Pro includes them) | `npx tsx scripts/smoke-daytona.ts` | PASS |
| 15 | Rate limits | `lib/rate-limit.ts` keeps counts in memory | You accept that on Vercel each server instance counts on its own (so the real limit is higher), or a shared store is added |

**No-go** if any of these is true: a required setting is missing; replies
depend on `trigger dev` running on someone's computer (the Development key on
Vercel); Clerk runs on development keys; payments have not been tried in test
mode; the legal pages still say DRAFT.
