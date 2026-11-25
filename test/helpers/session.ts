// Who the mocked Clerk says is signed in, and which Clerk Billing plans they
// hold. See test/setup.ts.
export const session: {
  userId: string | null
  plans: string[]
  // Clerk users the app asked Clerk to delete (account deletion).
  deletedClerkUsers: string[]
  // Makes Clerk's delete fail, like Clerk being unreachable.
  clerkDeleteFails: boolean
} = {
  userId: null,
  plans: [],
  deletedClerkUsers: [],
  clerkDeleteFails: false,
}

export function signInAs(userId: string, plans: string[] = []) {
  session.userId = userId
  session.plans = plans
}

export function signOut() {
  session.userId = null
  session.plans = []
}
