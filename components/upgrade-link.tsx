import Link from "next/link"

import { FieldError } from "@/components/ui/field"
import { PRICING_PATH } from "@/lib/plans"
import { cn } from "@/lib/utils"

// Shown next to every plan refusal that an upgrade would lift.
export function UpgradeLink({ className }: { className?: string }) {
  return (
    <Link
      href={PRICING_PATH}
      className={cn("font-medium underline underline-offset-2", className)}
    >
      See plans
    </Link>
  )
}

// A form's error. When the plan is the reason, it is an upgrade note with a
// link rather than a mistake to fix.
export function RefusalNote({
  message,
  upgrade,
}: {
  message: string
  upgrade: boolean
}) {
  return upgrade ? (
    <p role="alert" className="rounded-md border bg-muted/50 px-3 py-2 text-sm">
      {message} <UpgradeLink />
    </p>
  ) : (
    <FieldError>{message}</FieldError>
  )
}
