"use client"

import * as React from "react"
import { useClerk } from "@clerk/nextjs"
import { DownloadIcon, Trash2Icon } from "lucide-react"

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button, buttonVariants } from "@/components/ui/button"
import { LegalLinks } from "@/components/legal-page"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { DELETE_ACCOUNT_CONFIRMATION } from "@/lib/account-confirm"
import { deleteMyAccount } from "@/lib/actions"

// The Account page: download everything, or delete everything. Both act on
// the signed-in person's own data only (the server checks who is asking).
export function AccountData() {
  const { signOut } = useClerk()
  const [confirming, setConfirming] = React.useState(false)
  const [typed, setTyped] = React.useState("")
  const [deleting, setDeleting] = React.useState(false)
  const [problem, setProblem] = React.useState<string | null>(null)

  async function remove() {
    setDeleting(true)
    setProblem(null)
    const result = await deleteMyAccount(typed.trim())
    if ("error" in result) {
      setDeleting(false)
      setProblem(result.error)
      setConfirming(false)
      return
    }
    // The account no longer exists: end the session here too.
    await signOut({ redirectUrl: "/sign-in" })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <header className="flex h-14 shrink-0 items-center border-b px-4 max-md:pl-12">
        <h1 className="text-sm font-medium">Your data</h1>
      </header>

      <div className="mx-auto flex w-full max-w-2xl flex-col gap-8 p-4 md:p-6">
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-medium">Download your data</h2>
          <p className="text-sm text-muted-foreground">
            A JSON file with every chat and every message in it, your bots and
            their memory notes. Screenshots from a bot&apos;s screen are never
            saved, so they aren&apos;t in it.
          </p>
          <div>
            {/* A plain link: the file comes from an API route, not a page. */}
            <a
              href="/api/account/export"
              download
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              <DownloadIcon data-icon="inline-start" />
              Download
            </a>
          </div>
        </section>

        <section className="flex flex-col gap-2 border-t pt-6">
          <h2 className="text-sm font-medium">Delete your account</h2>
          <p className="text-sm text-muted-foreground">
            This cancels any subscription and deletes all of your bots with
            their memory and sandboxes, every chat and message, your usage
            history and your sign-in account. It can&apos;t be undone. Download
            your data first if you want to keep it.
          </p>
          <div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setTyped("")
                setConfirming(true)
              }}
            >
              <Trash2Icon data-icon="inline-start" />
              Delete account
            </Button>
          </div>
          {problem && (
            <p role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}
        </section>

        <LegalLinks />
      </div>

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete your account?</AlertDialogTitle>
            <AlertDialogDescription>
              Everything goes: bots, chats, memory, sandboxes and your sign-in.
              Type {DELETE_ACCOUNT_CONFIRMATION} to confirm.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Input
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            aria-label={`Type ${DELETE_ACCOUNT_CONFIRMATION} to confirm`}
            autoComplete="off"
          />
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={deleting || typed.trim() !== DELETE_ACCOUNT_CONFIRMATION}
              onClick={remove}
            >
              {deleting && <Spinner data-icon="inline-start" />}
              Delete everything
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
