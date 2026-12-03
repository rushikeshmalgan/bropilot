"use client"

import * as React from "react"
import { useRouter } from "next/navigation"

import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"

// Razorpay's checkout window. Card and UPI details are typed into it and go
// straight to Razorpay: this page only ever gets back a payment ID and a
// signature for the server to check.
const CHECKOUT_SCRIPT = "https://checkout.razorpay.com/v1/checkout.js"

type Payment = { razorpay_payment_id: string; razorpay_signature: string }

type CheckoutOptions = {
  key: string
  subscription_id: string
  name: string
  description: string
  handler: (payment: Payment) => void
  modal: { ondismiss: () => void }
}

type Checkout = new (options: CheckoutOptions) => { open: () => void }

declare global {
  interface Window {
    Razorpay?: Checkout
  }
}

let loading: Promise<Checkout> | null = null

// Loaded only when someone presses the button, so nobody else's visit reaches
// Razorpay.
function loadCheckout(): Promise<Checkout> {
  if (window.Razorpay) {
    return Promise.resolve(window.Razorpay)
  }
  loading ??= new Promise<Checkout>((resolve, reject) => {
    const script = document.createElement("script")
    script.src = CHECKOUT_SCRIPT
    script.async = true
    script.onload = () =>
      window.Razorpay ? resolve(window.Razorpay) : reject(new Error("no checkout"))
    script.onerror = () => {
      script.remove()
      reject(new Error("blocked"))
    }
    document.body.appendChild(script)
  }).catch((error) => {
    // The next press tries again.
    loading = null
    throw error
  })
  return loading
}

const CONFIRMING =
  "Razorpay has your payment. Pro turns on as soon as it is confirmed, usually within a minute."

export function SubscribeButton() {
  const router = useRouter()
  const [busy, setBusy] = React.useState(false)
  const [message, setMessage] = React.useState<{ text: string; failed: boolean } | null>(null)

  function fail(text: string) {
    setMessage({ text, failed: true })
    setBusy(false)
  }

  async function confirm(payment: Payment) {
    let text = CONFIRMING
    try {
      const response = await fetch("/api/billing/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          razorpay_payment_id: payment.razorpay_payment_id,
          razorpay_signature: payment.razorpay_signature,
        }),
      })
      const body = (await response.json().catch(() => null)) as { plan?: string } | null
      if (response.ok && body?.plan === "pro") {
        text = "You're on Pro."
      }
    } catch {
      // The webhook turns Pro on even if this request never arrives.
    }
    setMessage({ text, failed: false })
    setBusy(false)
    router.refresh()
  }

  async function subscribe() {
    setBusy(true)
    setMessage(null)

    let Razorpay: Checkout
    try {
      // First, so a blocked script never leaves an unused subscription behind.
      Razorpay = await loadCheckout()
    } catch {
      fail("Razorpay's checkout didn't load. Check your connection or ad blocker and try again.")
      return
    }

    try {
      const response = await fetch("/api/billing/checkout", { method: "POST" })
      const body = (await response.json().catch(() => null)) as {
        subscriptionId?: string
        keyId?: string
        error?: string
      } | null
      if (!response.ok || !body?.subscriptionId || !body.keyId) {
        fail(body?.error ?? "Couldn't start the checkout. Try again.")
        router.refresh()
        return
      }
      new Razorpay({
        key: body.keyId,
        subscription_id: body.subscriptionId,
        name: "Bro Pilot",
        description: "Pro plan",
        handler: (payment) => void confirm(payment),
        modal: { ondismiss: () => setBusy(false) },
      }).open()
    } catch {
      fail("Couldn't start the checkout. Try again.")
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <Button onClick={subscribe} disabled={busy}>
        {busy && <Spinner data-icon="inline-start" />}
        Upgrade to Pro
      </Button>
      {message && (
        <p
          role={message.failed ? "alert" : "status"}
          className={message.failed ? "text-sm text-destructive" : "text-sm"}
        >
          {message.text}
        </p>
      )}
    </div>
  )
}
