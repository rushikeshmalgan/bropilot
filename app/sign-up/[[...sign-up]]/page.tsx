import { SignUp } from "@clerk/nextjs"

import { LegalLinks } from "@/components/legal-page"

export default function SignUpPage() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-6">
      <SignUp />
      <LegalLinks />
    </div>
  )
}
