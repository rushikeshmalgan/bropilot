import type { Metadata } from "next"

import { LegalPage } from "@/components/legal-page"

// Not in effect until reviewed, so search engines are asked not to index it.
export const metadata: Metadata = {
  title: "Privacy policy (draft) · Bro Pilot",
  robots: { index: false, follow: false },
}

export default function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy policy"
      intro="How Bro Pilot handles personal data. Draft for legal review."
      sections={[
        {
          heading: "Who is responsible",
          paragraphs: [
            "[Name of the business, address, and a contact for privacy questions: to be provided.]",
          ],
        },
        {
          heading: "What the app stores",
          paragraphs: [
            "Your account: the sign-in details Clerk holds for you (such as your email address, name and profile picture).",
            "What you write: your messages, the names, jobs and instructions you give your bots, and the notes in their memory.",
            "What your bots produce: their replies, and the tools they used with what those tools returned. Pictures of a bot's screen are shown to you live and are never saved.",
            "Usage: how many replies you started, how many model tokens they used and how many sandbox minutes, per month, to apply your plan's limits.",
            "Your subscription, if you have one: Razorpay's customer and subscription IDs, its status and the dates it is paid for. Never card, bank or UPI details.",
            "Error reports, when error tracking is switched on: what went wrong and where, with message text, notes, tool output and anything that looks like a key or password removed before it is sent.",
          ],
        },
        {
          heading: "Who else handles it",
          paragraphs: [
            "Clerk (sign-in); Razorpay (payments for the Pro plan: you enter card, bank or UPI details in Razorpay's own checkout window, and Bro Pilot never receives them); Neon (the database, hosted on AWS in the United States); Vercel (hosting the app); Trigger.dev (running replies in the background); Google (the Gemini model: your conversation is sent to it to write each reply); Firecrawl (web search and page reading, when a bot uses them: the search or address is sent); Daytona (a bot's sandbox computer, when it uses one); Sentry (error reports, when switched on).",
            "[Each provider's role, location, data-processing terms and transfer safeguards: to be confirmed and written by counsel.]",
          ],
        },
        {
          heading: "Why",
          paragraphs: ["[The legal basis for each use of data: to be written by counsel.]"],
        },
        {
          heading: "How long it is kept, and deleting it",
          paragraphs: [
            "Your data is kept until you delete it. On the Account page you can download all of it as a file, or delete your account, which cancels any subscription and removes your bots, their memory and sandboxes, every chat and message, your usage history, your subscription record and your sign-in. Razorpay keeps its own records of payments.",
            "[How long backups and the database's restore history keep deleted data, and how long logs are kept: to be confirmed and written by counsel.]",
          ],
        },
        {
          heading: "Your rights",
          paragraphs: [
            "[The rights that apply to users (for example under India's Digital Personal Data Protection Act and the EU's GDPR), how to use them, and how to complain to a regulator: to be written by counsel.]",
          ],
        },
        {
          heading: "Children",
          paragraphs: ["[Minimum age and how it is handled: to be written by counsel.]"],
        },
        {
          heading: "Changes and contact",
          paragraphs: ["[How changes are announced, and who to contact: to be written by counsel.]"],
        },
      ]}
    />
  )
}
