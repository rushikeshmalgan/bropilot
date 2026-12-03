import Link from "next/link"
import { ArrowLeftIcon, CheckIcon } from "lucide-react"

import { CancelSubscription } from "@/components/cancel-subscription"
import { LegalLinks } from "@/components/legal-page"
import { SubscribeButton } from "@/components/subscribe-button"
import { Badge } from "@/components/ui/badge"
import { buttonVariants } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import type { SubscriptionSummary } from "@/lib/billing"
import { PLANS, PRICING_PATH, RENEWAL_GRACE_DAYS, planFeatures, type PlanId } from "@/lib/plans"

export type PricingViewProps = {
  signedIn: boolean
  // The signed-in person's plan; null when signed out.
  plan: PlanId | null
  // Razorpay's price for Pro ("₹499 a month"), or null when it can't be read.
  price: string | null
  payments: { ready: boolean; testMode: boolean }
  subscription: SubscriptionSummary | null
  // Whether a new checkout may start now.
  canSubscribe: boolean
}

// The two plans side by side, and the person's own subscription. It only draws
// what it is given: app/pricing/page.tsx decides.
export function PricingView({
  signedIn,
  plan,
  price,
  payments,
  subscription,
  canSubscribe,
}: PricingViewProps) {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-10">
      <header className="flex flex-col gap-2">
        {signedIn && (
          <Link
            href="/"
            className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeftIcon className="size-4" />
            Back to your bots
          </Link>
        )}
        <h1 className="text-2xl font-semibold">Plans</h1>
        <p className="text-sm text-muted-foreground">
          Prices are in Indian rupees. Pay with UPI Autopay, a card or a bank
          e-mandate. Cancel at any time.
        </p>
      </header>

      {payments.testMode && (
        <p role="note" className="rounded-md border bg-muted/50 px-3 py-2 text-sm">
          Test mode: no real money is charged.
        </p>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <PlanCard id="free" price="₹0" current={plan === "free"} />
        <PlanCard
          id="pro"
          price={price ?? (payments.ready ? "Price shown at checkout" : "Not on sale yet")}
          current={plan === "pro"}
        >
          {!payments.ready ? (
            <p className="text-sm text-muted-foreground">
              Payments aren&apos;t set up on this server yet.
            </p>
          ) : !signedIn ? (
            <div className="flex flex-col items-stretch gap-2 text-center">
              <Link
                href={`/sign-up?redirect_url=${PRICING_PATH}`}
                className={buttonVariants()}
              >
                Sign up to subscribe
              </Link>
              <Link
                href={`/sign-in?redirect_url=${PRICING_PATH}`}
                className="text-sm text-muted-foreground underline underline-offset-2"
              >
                I already have an account
              </Link>
            </div>
          ) : canSubscribe ? (
            <SubscribeButton />
          ) : null}
        </PlanCard>
      </div>

      {subscription && (
        <section
          id="subscription"
          aria-labelledby="subscription-heading"
          className="flex flex-col items-start gap-3 rounded-lg border p-4"
        >
          <h2 id="subscription-heading" className="text-base font-medium">
            Manage subscription
          </h2>
          <p className="text-sm">{subscription.text}</p>
          {subscription.canCancel && <CancelSubscription endsOn={subscription.endsOn} />}
        </section>
      )}

      <p className="text-xs text-muted-foreground">
        You enter card or UPI details in Razorpay&apos;s own window; Bro Pilot
        never sees or stores them. If a renewal fails, Pro stays on for{" "}
        {RENEWAL_GRACE_DAYS} days while it is retried. Monthly limits reset on
        the 1st (UTC). On Free, bots over the limit are kept but read-only.
      </p>

      <LegalLinks />
    </main>
  )
}

function PlanCard({
  id,
  price,
  current,
  children,
}: {
  id: PlanId
  price: string
  current: boolean
  children?: React.ReactNode
}) {
  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          <CardTitle>
            <h2>{PLANS[id].name}</h2>
          </CardTitle>
          {current && <Badge variant="secondary">Your plan</Badge>}
        </div>
        <p className="text-xl font-semibold">{price}</p>
      </CardHeader>
      <CardContent className="flex-1">
        <ul className="flex flex-col gap-1.5 text-sm">
          {planFeatures(id).map((feature) => (
            <li key={feature} className="flex items-start gap-2">
              <CheckIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              {feature}
            </li>
          ))}
        </ul>
      </CardContent>
      {children && <CardFooter className="flex-col items-stretch">{children}</CardFooter>}
    </Card>
  )
}
