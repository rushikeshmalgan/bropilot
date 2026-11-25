import { SignIn } from "@clerk/nextjs"

import { LegalLinks } from "@/components/legal-page"

export default function SignInPage() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-6">
      <SignIn />
      <LegalLinks />
    </div>
  )
}
