"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import {
  MonitorIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react"

import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation"
import {
  Message,
  MessageContent,
  MessageResponse,
} from "@/components/ai-elements/message"
import {
  PromptInput,
  PromptInputBody,
  PromptInputButton,
  PromptInputFooter,
  PromptInputProvider,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
  usePromptInputController,
  type PromptInputMessage,
} from "@/components/ai-elements/prompt-input"
import { Shimmer } from "@/components/ai-elements/shimmer"
import { BotAvatar } from "@/components/bot-avatar"
import { RunFollower } from "@/components/run-follower"
import { ScreenViewer } from "@/components/screen-viewer"
import { ToolCard } from "@/components/tool-card"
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
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { toast } from "@/components/ui/toast"
import { attachRun, deleteChat, stopRun } from "@/lib/actions"
import { MAX_MESSAGE_LENGTH } from "@/lib/chat-limits"
import { UpgradeLink } from "@/components/upgrade-link"
import { READ_ONLY_BOT_MESSAGE } from "@/lib/plans"
import {
  applyRunProgress,
  applyRunSnapshot,
  placeholderReply,
} from "@/lib/chat-messages"
import {
  isActiveRunStatus,
  textOfParts,
  type ChatMessage,
  type MessagePart,
  type RunHandle,
  type RunSnapshot,
} from "@/lib/chat-types"
import { cn } from "@/lib/utils"

type ChatViewProps = {
  chat: { id: string; title: string; isGroup: boolean }
  bots: { id: string; name: string; job: string; avatar: string }[]
  initialMessages?: ChatMessage[]
  // A reply that was still being written when the page loaded.
  activeRunId?: string | null
  // The user's plan no longer covers this bot: the chat can be read, not added to.
  readOnly?: boolean
  // An upgrade would make a read-only bot usable again.
  canUpgrade?: boolean
}

const SEND_FAILED =
  "Couldn't reach the server. Check your connection and try again."

export function ChatView(props: ChatViewProps) {
  // The provider lets the view put text back in the box if a message is refused.
  return (
    <PromptInputProvider>
      <ChatViewInner {...props} />
    </PromptInputProvider>
  )
}

function ChatViewInner({
  chat,
  bots,
  initialMessages = [],
  activeRunId = null,
  readOnly = false,
  canUpgrade = false,
}: ChatViewProps) {
  const router = useRouter()
  const { textInput } = usePromptInputController()
  const [workspaceOpen, setWorkspaceOpen] = React.useState(false)
  const [deleteOpen, setDeleteOpen] = React.useState(false)
  const [deleting, setDeleting] = React.useState(false)

  const [messages, setMessages] = React.useState(initialMessages)
  // The reply being written right now, if any.
  const [run, setRun] = React.useState<RunHandle | null>(null)
  // True from pressing Send until the server has accepted the message.
  const [sending, setSending] = React.useState(false)
  const [stopping, setStopping] = React.useState(false)
  // Why the last message wasn't accepted; `upgrade` when the plan is why.
  const [notice, setNotice] = React.useState<{
    text: string
    upgrade?: boolean
  } | null>(null)

  // When the server sends a fresh copy of the chat (after router.refresh),
  // show it, so the list matches the database again. A copy that arrives
  // while a reply is being written is older than what's on screen, so it is
  // dropped; another one is requested as soon as the reply ends.
  const [serverMessages, setServerMessages] = React.useState(initialMessages)
  if (initialMessages !== serverMessages) {
    setServerMessages(initialMessages)
    if (!sending && run === null) {
      setMessages(initialMessages)
    }
  }

  // Puts refused text back in the box, unless the user has typed since.
  const restoreText = React.useRef<(text: string) => void>(() => {})
  React.useEffect(() => {
    restoreText.current = (text) => {
      if (!textInput.value) {
        textInput.setInput(text)
      }
    }
  })

  const applySnapshot = React.useCallback(
    (snapshot: RunSnapshot) => {
      setMessages((current) => applyRunSnapshot(current, snapshot))
      if (!isActiveRunStatus(snapshot.status)) {
        // Finished: the list now shows exactly what was saved.
        setRun((current) => (current?.runId === snapshot.id ? null : current))
        setStopping(false)
        // Reload the page's data too: the sidebar shows when the chat was
        // last active, and another tab may have added messages.
        router.refresh()
      }
    },
    [router]
  )

  // The run being followed, readable from effects without re-running them.
  const followedRunId = React.useRef<string | null>(null)
  React.useEffect(() => {
    followedRunId.current = run?.runId ?? null
  })

  // On load, pick up a reply that was still being written. The server action
  // checks that the run is in one of this user's chats.
  React.useEffect(() => {
    // Nothing to do if this screen started the run and is already following.
    if (!activeRunId || followedRunId.current === activeRunId) {
      return
    }

    let cancelled = false
    attachRun(activeRunId)
      .then((attached) => {
        if (cancelled || !attached || followedRunId.current === activeRunId) {
          return
        }
        if (attached.run) {
          setRun(attached.run)
        }
        applySnapshot(attached.snapshot)
      })
      // If this fails the reply is still being written; a reload shows it.
      .catch(() => {})

    return () => {
      cancelled = true
    }
  }, [activeRunId, applySnapshot])

  const busy = sending || run !== null

  function handleSubmit({ text }: PromptInputMessage) {
    const trimmed = text.trim()
    if (!trimmed || busy) {
      return
    }

    void send(trimmed)
  }

  // Asks the server to start a reply: to a new message, or (with `retryOf`) to
  // the last message again after a failed reply.
  async function startReply(
    payload: { text: string } | { retryOf: string }
  ): Promise<
    | { run: RunHandle; userMessageId: string }
    | { error: string; upgrade?: boolean }
  > {
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: chat.id, ...payload }),
      })
      const body = (await response.json().catch(() => null)) as {
        run?: RunHandle
        userMessageId?: string
        error?: string
        upgrade?: boolean
      } | null

      if (response.ok && body?.run && body.userMessageId) {
        return { run: body.run, userMessageId: body.userMessageId }
      }
      return {
        error: body?.error ?? "Something went wrong. Try again.",
        upgrade: body?.upgrade === true,
      }
    } catch {
      return { error: SEND_FAILED }
    }
  }

  async function send(text: string) {
    setNotice(null)
    setSending(true)

    // Shown at once; swapped for the saved message when the server answers.
    const pendingId = `pending-${Date.now()}`
    setMessages((current) => [
      ...current,
      {
        id: pendingId,
        role: "user",
        botId: null,
        parts: [{ type: "text", text }],
        status: "done",
      },
    ])

    const result = await startReply({ text })

    if ("error" in result) {
      // The message wasn't saved: take it back out and return the text.
      setMessages((current) =>
        current.filter((message) => message.id !== pendingId)
      )
      restoreText.current(text)
      setNotice({ text: result.error, upgrade: result.upgrade })
    } else {
      const { run: started, userMessageId } = result
      setMessages((current) => [
        ...current.map((message) =>
          message.id === pendingId ? { ...message, id: userMessageId } : message
        ),
        placeholderReply(started),
      ])
      setRun(started)
      // The sidebar shows the chat's title and time, which just changed.
      router.refresh()
    }
    setSending(false)
  }

  // "Try again" on a failed reply: the same message is answered again, and the
  // failed reply is replaced by the new one.
  async function retry(userMessageId: string, failedReplyId: string) {
    setNotice(null)
    setSending(true)

    const result = await startReply({ retryOf: userMessageId })

    if ("error" in result) {
      setNotice({ text: result.error, upgrade: result.upgrade })
    } else {
      setMessages((current) => [
        ...current.filter((message) => message.id !== failedReplyId),
        placeholderReply(result.run),
      ])
      setRun(result.run)
      router.refresh()
    }
    setSending(false)
  }

  async function stop() {
    if (!run || stopping) {
      return
    }

    setStopping(true)
    const result = await stopRun(run.runId)
    if ("error" in result) {
      setStopping(false)
      toast.add({ title: "Couldn't stop the reply", description: result.error })
      return
    }

    applySnapshot(result.run)
  }

  async function removeChat() {
    setDeleting(true)
    const result = await deleteChat(chat.id)
    setDeleting(false)

    if ("error" in result) {
      toast.add({
        title: "Couldn't delete the chat",
        description: result.error,
      })
      return
    }

    setDeleteOpen(false)
    router.push("/")
  }

  const bot = chat.isGroup ? null : bots[0]
  // The bot is using the screen in the reply being written: it has called the
  // computer tool in it.
  const usingScreen = Boolean(
    run &&
    messages
      .find((message) => message.id === run.assistantMessageId)
      ?.parts.some((part) => part.type === "tool" && part.name === "computer")
  )
  const heading = chat.isGroup ? chat.title : (bot?.name ?? chat.title)
  // A reply with nothing in it yet is shown as "Thinking…"; one that is over
  // and still empty has nothing to show.
  const visible = messages.filter(
    (message) =>
      message.role === "user" ||
      message.parts.length > 0 ||
      message.id === run?.assistantMessageId
  )
  const empty = visible.length === 0 && !notice

  return (
    <div className="flex min-h-0 flex-1">
      {run && (
        <RunFollower
          key={run.runId}
          run={run}
          onSnapshot={applySnapshot}
          onProgress={(parts: MessagePart[]) =>
            setMessages((current) => applyRunProgress(current, run, parts))
          }
          onGone={() => {
            setRun(null)
            setStopping(false)
            router.refresh()
          }}
        />
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center justify-between border-b px-4 max-md:pl-12">
          <div className="flex min-w-0 items-center gap-3">
            {bot ? (
              <BotAvatar name={bot.name} seed={bot.avatar} size="lg" />
            ) : (
              <UsersIcon className="size-5 text-muted-foreground" />
            )}
            <div className="flex min-w-0 flex-col leading-tight">
              <h1 className="truncate text-sm font-medium">{heading}</h1>
              {bot && (
                <span className="truncate text-xs text-muted-foreground">
                  {bot.job}
                </span>
              )}
            </div>
            {chat.isGroup && (
              <span className="shrink-0 text-xs text-muted-foreground">
                {bots.length} {bots.length === 1 ? "bot" : "bots"}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1">
            {bot && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`${bot.name}'s memory and settings`}
                nativeButton={false}
                render={<Link href={`/bot/${bot.id}/settings`} />}
              >
                <SlidersHorizontalIcon />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Delete chat"
              onClick={() => setDeleteOpen(true)}
            >
              <Trash2Icon />
            </Button>
            {bot && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`${workspaceOpen ? "Hide" : "Show"} ${bot.name}'s screen`}
                aria-pressed={workspaceOpen}
                className={cn(workspaceOpen && "bg-muted")}
                onClick={() => setWorkspaceOpen((open) => !open)}
              >
                <MonitorIcon />
              </Button>
            )}
          </div>
        </header>

        <div className="flex min-h-0 flex-1 flex-col">
          {empty ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia>
                  {bot ? (
                    <BotAvatar name={bot.name} seed={bot.avatar} />
                  ) : (
                    <UsersIcon className="size-6 text-muted-foreground" />
                  )}
                </EmptyMedia>
                <EmptyTitle>{heading}</EmptyTitle>
                <EmptyDescription>
                  {bot
                    ? bot.job
                    : `${bots.map((member) => member.name).join(", ")}. Start a message with @name to pick who answers.`}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <Conversation className="min-h-0">
              <ConversationContent className="mx-auto w-full max-w-3xl gap-6 px-6 py-6">
                {visible.map((message, index) => {
                  if (message.status === "error") {
                    // Only the last reply can be tried again, and only right
                    // after the message it answers.
                    const asked = visible[index - 1]
                    const canRetry =
                      !readOnly &&
                      !busy &&
                      index === visible.length - 1 &&
                      asked?.role === "user"

                    return (
                      <ErrorBubble
                        key={message.id}
                        text={textOfParts(message.parts)}
                        onRetry={
                          canRetry
                            ? () => void retry(asked.id, message.id)
                            : undefined
                        }
                      />
                    )
                  }

                  const text = textOfParts(message.parts)
                  const writing = message.id === run?.assistantMessageId
                  const speaker =
                    message.role === "assistant"
                      ? (bots.find((member) => member.id === message.botId) ??
                        bot)
                      : null

                  const bubble = (
                    <Message
                      key={message.id}
                      from={message.role}
                      className={speaker ? "max-w-full flex-1" : "max-w-[80%]"}
                    >
                      {chat.isGroup && speaker && (
                        <span className="px-1 text-xs text-muted-foreground">
                          {speaker.name}
                        </span>
                      )}
                      <MessageContent
                        className={cn(
                          "group-[.is-user]:rounded-2xl group-[.is-user]:bg-foreground/22 group-[.is-user]:px-3 group-[.is-user]:py-2",
                          "group-[.is-assistant]:rounded-2xl group-[.is-assistant]:bg-secondary group-[.is-assistant]:px-3 group-[.is-assistant]:py-2",
                          writing &&
                            message.parts.length === 0 &&
                            "group-[.is-assistant]:w-fit"
                        )}
                      >
                        {message.role === "user" ? (
                          <span className="whitespace-pre-wrap">{text}</span>
                        ) : message.parts.length === 0 ? (
                          <Shimmer>Thinking…</Shimmer>
                        ) : (
                          // Text and tool calls, in the order they happened.
                          message.parts.map((part, index) =>
                            part.type === "tool" ? (
                              <ToolCard
                                key={part.id}
                                part={part}
                                // A call still "running" in a reply that is
                                // over was cut short by Stop.
                                interrupted={!writing}
                              />
                            ) : (
                              <MessageResponse
                                key={index}
                                isAnimating={
                                  writing && index === message.parts.length - 1
                                }
                              >
                                {part.text}
                              </MessageResponse>
                            )
                          )
                        )}
                      </MessageContent>
                    </Message>
                  )

                  if (!speaker) {
                    return bubble
                  }

                  return (
                    <div
                      key={message.id}
                      className="flex max-w-[85%] items-start gap-2.5"
                    >
                      <BotAvatar
                        name={speaker.name}
                        seed={speaker.avatar}
                        className="mt-0.5 shrink-0"
                      />
                      {bubble}
                    </div>
                  )
                })}

                {notice && (
                  <ErrorBubble text={notice.text} upgrade={notice.upgrade} />
                )}
              </ConversationContent>
              <ConversationScrollButton />
            </Conversation>
          )}
        </div>

        {readOnly ? (
          <p
            role="note"
            className="mx-auto w-full max-w-3xl shrink-0 p-4 text-center text-sm text-muted-foreground"
          >
            {READ_ONLY_BOT_MESSAGE} {canUpgrade && <UpgradeLink />}
          </p>
        ) : (
          <PromptInput
            className="mx-auto w-full max-w-3xl shrink-0 p-4"
            groupClassName="rounded-xl bg-secondary dark:bg-secondary"
            onSubmit={handleSubmit}
          >
            <PromptInputBody>
              <PromptInputTextarea
                placeholder={
                  chat.isGroup
                    ? "Message, or @name to pick a bot"
                    : "What would you like to know?"
                }
                maxLength={MAX_MESSAGE_LENGTH}
                rows={1}
                className="min-h-0 px-3 pt-2.5 pb-1.5"
              />
            </PromptInputBody>
            <PromptInputFooter className="px-2.5 pb-2.5">
              <PromptInputTools>
                <PromptInputButton size="icon-sm" aria-label="Add attachment">
                  <PlusIcon />
                </PromptInputButton>
              </PromptInputTools>
              <PromptInputSubmit
                // "streaming" shows the Stop button; "submitted" a spinner.
                status={
                  run && !stopping ? "streaming" : busy ? "submitted" : "ready"
                }
                onStop={stop}
                // Not `disabled`: that would dim the whole composer.
                aria-disabled={!busy && !textInput.value.trim()}
                className="aria-disabled:opacity-50"
              />
            </PromptInputFooter>
          </PromptInput>
        )}
      </div>

      {bot && workspaceOpen && (
        // Beside the chat on a wide screen; over it on a phone, with its own
        // way to close it.
        <aside className="flex w-full shrink-0 flex-col border-l max-md:fixed max-md:inset-0 max-md:z-40 max-md:bg-background md:w-[26rem] xl:w-[34rem]">
          <div className="flex shrink-0 justify-end px-3 pt-2 md:hidden">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setWorkspaceOpen(false)}
            >
              Back to the chat
            </Button>
          </div>
          <ScreenViewer
            botId={bot.id}
            botName={bot.name}
            usingScreen={usingScreen}
            canStop={run !== null}
            stopping={stopping}
            onStop={stop}
          />
        </aside>
      )}

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this chat?</AlertDialogTitle>
            <AlertDialogDescription>
              The chat and all of its messages will be deleted. This can&apos;t
              be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={deleting}
              onClick={removeChat}
            >
              Delete
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

// A reply that failed, shown in the thread so it's never a silent failure. With
// `onRetry` it has one next action: answer the message again.
function ErrorBubble({
  text,
  upgrade,
  onRetry,
}: {
  text: string
  upgrade?: boolean
  onRetry?: () => void
}) {
  return (
    <Message from="assistant" className="max-w-[80%]">
      <MessageContent
        role="alert"
        className="group-[.is-assistant]:w-fit group-[.is-assistant]:rounded-2xl group-[.is-assistant]:bg-destructive/10 group-[.is-assistant]:px-3 group-[.is-assistant]:py-2 group-[.is-assistant]:text-destructive"
      >
        {text}
        {upgrade && (
          <>
            {" "}
            <UpgradeLink />
          </>
        )}
        {onRetry && (
          <Button
            variant="outline"
            size="sm"
            className="mt-2 block"
            onClick={onRetry}
          >
            Try again
          </Button>
        )}
      </MessageContent>
    </Message>
  )
}
