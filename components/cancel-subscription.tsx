"use client"

import * as React from "react"
import { useRouter } from "next/navigation"

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { cancelMySubscription } from "@/lib/actions"

// "Cancel subscription", with a question first. `endsOn` is how long Pro
// stays on after cancelling, when that is known.
export function CancelSubscription({ endsOn }: { endsOn: string | null }) {
  const router = useRouter()
  const [confirming, setConfirming] = React.useState(false)
  const [cancelling, setCancelling] = React.useState(false)
  const [problem, setProblem] = React.useState<string | null>(null)

  async function cancel() {
    setCancelling(true)
    setProblem(null)
    const result = await cancelMySubscription()
    setCancelling(false)
    setConfirming(false)
    if ("error" in result) {
      setProblem(result.error)
      return
    }
    router.refresh()
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <Button variant="outline" size="sm" onClick={() => setConfirming(true)}>
        Cancel subscription
      </Button>
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel your subscription?</AlertDialogTitle>
            <AlertDialogDescription>
              Nothing more will be charged.{" "}
              {endsOn
                ? `You keep Pro until ${endsOn}.`
                : "Pro stays on only for time already paid for."}{" "}
              After that you are on Free: bots over its limit are kept but
              read-only, and nothing is deleted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <Button variant="destructive" disabled={cancelling} onClick={cancel}>
              {cancelling && <Spinner data-icon="inline-start" />}
              Cancel subscription
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
