import { auth } from "@clerk/nextjs/server"

import { AccountData } from "@/components/account-data"
import { AppShell } from "@/components/app-shell"

// The signed-in person's own data: download it all, or delete the account.
export default async function AccountPage() {
  await auth.protect()

  return (
    <AppShell>
      <AccountData />
    </AppShell>
  )
}
