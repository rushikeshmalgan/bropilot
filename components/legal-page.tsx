import Link from "next/link"

// The words every draft legal page starts with. Tests look for them, and they
// come off only after a lawyer has reviewed the page.
export const LEGAL_DRAFT_BANNER = "DRAFT, LEGAL REVIEW REQUIRED"

export type LegalSection = {
  heading: string
  // Plain paragraphs. A paragraph in [square brackets] is a placeholder for
  // counsel to write; the others are facts about how the app works, for
  // counsel to build on.
  paragraphs: string[]
}

// A legal page that is not in effect yet: a banner that says so, then the
// sections, with placeholders clearly marked.
export function LegalPage({
  title,
  intro,
  sections,
}: {
  title: string
  intro: string
  sections: LegalSection[]
}) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 py-10">
      <div
        role="note"
        className="rounded-md border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive"
      >
        <p className="font-semibold">{LEGAL_DRAFT_BANNER}</p>
        <p className="mt-1">
          This page is a placeholder. It is not in effect and is not legal
          advice. Text in [square brackets] is still to be written by a lawyer;
          the rest describes how the app works today, for them to build on.
        </p>
      </div>

      <header className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold">{title}</h1>
        <p className="text-sm text-muted-foreground">{intro}</p>
      </header>

      {sections.map((section) => (
        <section key={section.heading} className="flex flex-col gap-2">
          <h2 className="text-base font-medium">{section.heading}</h2>
          {section.paragraphs.map((paragraph) => (
            <p
              key={paragraph}
              className={
                paragraph.startsWith("[")
                  ? "text-sm italic text-muted-foreground"
                  : "text-sm"
              }
            >
              {paragraph}
            </p>
          ))}
        </section>
      ))}

      <LegalLinks />
    </main>
  )
}

// Links to the three legal pages, for page footers.
export function LegalLinks() {
  return (
    <nav
      aria-label="Legal"
      className="flex justify-center gap-4 text-xs text-muted-foreground"
    >
      <Link href="/terms" className="hover:text-foreground">
        Terms
      </Link>
      <Link href="/privacy" className="hover:text-foreground">
        Privacy
      </Link>
      <Link href="/refunds" className="hover:text-foreground">
        Refunds
      </Link>
    </nav>
  )
}
