"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { PlusIcon, ShuffleIcon } from "lucide-react"

import { BotAvatar } from "@/components/bot-avatar"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Field,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { RefusalNote } from "@/components/upgrade-link"
import { createBot, createGroupChat } from "@/lib/actions"
import { randomBotFace } from "@/lib/bot-faces"
import type { UsageSummary } from "@/lib/usage"

export type SidebarChat = {
  id: string
  title: string
}

export type SidebarBot = {
  id: string
  name: string
  job: string
  // Seed for the bot's face (see lib/bot-faces.ts)
  avatar: string
  // The plan covers fewer bots than the user has, so this one can be read but
  // not used.
  readOnly: boolean
  ago: string
  // This bot's one-on-one chats, most recently active first.
  chats: SidebarChat[]
}

export type SidebarGroup = {
  id: string
  title: string
  ago: string
  botNames: string[]
}

type BotDialogs = {
  bots: SidebarBot[]
  groups: SidebarGroup[]
  // What this month has used up, for the sidebar footer.
  usage: UsageSummary | null
  openNewBot: () => void
  openNewGroup: () => void
}

const BotDialogsContext = React.createContext<BotDialogs | null>(null)

export function useBotDialogs() {
  const context = React.useContext(BotDialogsContext)
  if (!context) {
    throw new Error("useBotDialogs must be used within a BotDialogsProvider.")
  }

  return context
}

const JOB_SUGGESTIONS = [
  "Research assistant",
  "Code reviewer",
  "Writing editor",
  "Tutor",
]

export function BotDialogsProvider({
  bots,
  groups,
  usage,
  children,
}: {
  bots: SidebarBot[]
  groups: SidebarGroup[]
  usage: UsageSummary | null
  children: React.ReactNode
}) {
  const [newBotOpen, setNewBotOpen] = React.useState(false)
  const [newGroupOpen, setNewGroupOpen] = React.useState(false)

  const value = React.useMemo<BotDialogs>(
    () => ({
      bots,
      groups,
      usage,
      openNewBot: () => setNewBotOpen(true),
      openNewGroup: () => setNewGroupOpen(true),
    }),
    [bots, groups, usage]
  )

  return (
    <BotDialogsContext.Provider value={value}>
      {children}
      <Dialog open={newBotOpen} onOpenChange={setNewBotOpen}>
        <DialogContent className="sm:max-w-lg">
          <NewBotForm onDone={() => setNewBotOpen(false)} />
        </DialogContent>
      </Dialog>
      <Dialog open={newGroupOpen} onOpenChange={setNewGroupOpen}>
        <DialogContent>
          <NewGroupForm onDone={() => setNewGroupOpen(false)} />
        </DialogContent>
      </Dialog>
    </BotDialogsContext.Provider>
  )
}

export function NewBotButton({
  children = "Create a new bot",
  ...props
}: React.ComponentProps<typeof Button>) {
  const { openNewBot } = useBotDialogs()

  return (
    <Button variant="secondary" onClick={openNewBot} {...props}>
      <PlusIcon data-icon="inline-start" />
      {children}
    </Button>
  )
}

// The form lives inside the dialog content, so closing the dialog unmounts it
// and the next open starts empty.
function NewBotForm({ onDone }: { onDone: () => void }) {
  const router = useRouter()
  const [name, setName] = React.useState("")
  const [job, setJob] = React.useState("")
  const [instructions, setInstructions] = React.useState("")
  // Random on the client only: the form mounts when the dialog opens, so this
  // never runs during server rendering.
  const [avatar, setAvatar] = React.useState<string>(() => randomBotFace())
  const [error, setError] = React.useState<string | null>(null)
  // The bot wasn't made because of a plan limit, so the message is an upgrade
  // prompt rather than a mistake to fix.
  const [upgrade, setUpgrade] = React.useState(false)
  const [pending, startTransition] = React.useTransition()

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    setUpgrade(false)

    startTransition(async () => {
      const result = await createBot({ name, job, instructions, avatar })

      if ("error" in result) {
        setError(result.error)
        setUpgrade(result.upgrade === true)
        return
      }

      onDone()
      // Opens the bot's chat, starting one if it has none.
      router.push(`/bot/${result.id}`)
    })
  }

  return (
    <form onSubmit={onSubmit} className="contents">
      <DialogHeader>
        <DialogTitle>New bot</DialogTitle>
        <DialogDescription>Give it a face, a name, and a job to do.</DialogDescription>
      </DialogHeader>

      <div className="flex flex-wrap gap-2">
        {JOB_SUGGESTIONS.map((suggestion) => (
          <Button
            key={suggestion}
            type="button"
            variant="outline"
            size="sm"
            className="rounded-full px-3 text-sm dark:bg-input/30"
            onClick={() => setJob(suggestion)}
          >
            {suggestion}
          </Button>
        ))}
      </div>

      <div className="mb-3 flex items-center gap-4">
        <div className="flex size-12 shrink-0 items-center justify-center">
          <BotAvatar name={name || "Bot"} seed={avatar} size="lg" />
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm font-medium">Face</span>
          <span className="text-sm text-muted-foreground">
            Shuffle until you find one you like.
          </span>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="text-sm"
          onClick={() => setAvatar((current) => randomBotFace(current))}
        >
          <ShuffleIcon data-icon="inline-start" />
          Shuffle
        </Button>
      </div>

      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="bot-name">Name</FieldLabel>
          <Input
            id="bot-name"
            placeholder="Ada"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={60}
            required
            autoFocus
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="bot-job">Job</FieldLabel>
          <Input
            id="bot-job"
            placeholder="Research assistant"
            value={job}
            onChange={(event) => setJob(event.target.value)}
            maxLength={100}
            required
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="bot-instructions">How it should work</FieldLabel>
          <Textarea
            id="bot-instructions"
            placeholder="Answer briefly, cite sources, and ask before running anything destructive."
            value={instructions}
            onChange={(event) => setInstructions(event.target.value)}
            maxLength={2000}
            className="min-h-24"
          />
        </Field>
        {error && <RefusalNote message={error} upgrade={upgrade} />}
      </FieldGroup>

      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>
          Cancel
        </DialogClose>
        <Button type="submit" disabled={pending}>
          {pending && <Spinner data-icon="inline-start" />}
          Create bot
        </Button>
      </DialogFooter>
    </form>
  )
}

function NewGroupForm({ onDone }: { onDone: () => void }) {
  const router = useRouter()
  const { bots } = useBotDialogs()
  const [name, setName] = React.useState("")
  const [selected, setSelected] = React.useState<string[]>([])
  const [error, setError] = React.useState<string | null>(null)
  // The group wasn't made because the plan doesn't cover one of the bots.
  const [upgrade, setUpgrade] = React.useState(false)
  const [pending, startTransition] = React.useTransition()

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)

    if (selected.length === 0) {
      setError("Pick at least one bot.")
      setUpgrade(false)
      return
    }

    startTransition(async () => {
      const result = await createGroupChat({ name, botIds: selected })

      if ("error" in result) {
        setError(result.error)
        setUpgrade(result.upgrade === true)
        return
      }

      onDone()
      router.push(`/chat/${result.id}`)
    })
  }

  return (
    <form onSubmit={onSubmit} className="contents">
      <DialogHeader>
        <DialogTitle>New group chat</DialogTitle>
        <DialogDescription>
          Name the group and pick which bots are in it.
        </DialogDescription>
      </DialogHeader>

      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="group-name">Name</FieldLabel>
          <Input
            id="group-name"
            placeholder="Weekend plans"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={60}
            required
            autoFocus
          />
        </Field>
        <Field>
          <FieldLabel>Bots</FieldLabel>
          <div className="flex flex-col gap-4">
            {bots.length === 0 && (
              <p className="text-sm text-muted-foreground">
                Create a bot first, then add it to a group.
              </p>
            )}
            {[...bots].reverse().map((bot) => (
              <label key={bot.id} className="flex items-center gap-3 text-sm">
                <Checkbox
                  checked={selected.includes(bot.id)}
                  onCheckedChange={(checked) =>
                    setSelected((current) =>
                      checked
                        ? [...current, bot.id]
                        : current.filter((id) => id !== bot.id)
                    )
                  }
                />
                <BotAvatar
                  name={bot.name}
                  seed={bot.avatar}
                  className="size-4.5"
                />
                {bot.name}
              </label>
            ))}
          </div>
        </Field>
        {error && <RefusalNote message={error} upgrade={upgrade} />}
      </FieldGroup>

      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>
          Cancel
        </DialogClose>
        <Button type="submit" disabled={pending}>
          {pending && <Spinner data-icon="inline-start" />}
          Create group
        </Button>
      </DialogFooter>
    </form>
  )
}
