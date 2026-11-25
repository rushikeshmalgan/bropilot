// Who the mocked Clerk says is signed in. See test/setup.ts.
export const session: {
  userId: string | null
  // Clerk users the app asked Clerk to delete (account deletion).
  deletedClerkUsers: string[]
  // Makes Clerk's delete fail, like Clerk being unreachable.
  clerkDeleteFails: boolean
} = {
  userId: null,
  deletedClerkUsers: [],
  clerkDeleteFails: false,
}

export function signInAs(userId: string) {
  session.userId = userId
}

export function signOut() {
  session.userId = null
}
