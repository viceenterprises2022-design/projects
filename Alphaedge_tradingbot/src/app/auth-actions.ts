"use server"

import { signIn, signOut } from "@/auth"

export async function handleGoogleSignIn(formData?: FormData) {
  // Fixed destinations only: never redirect to an address taken from the form.
  await signIn("google", { redirectTo: formData?.get("next") === "/admin" ? "/admin" : "/demo" })
}

export async function handleSignOut() {
  await signOut({ redirectTo: "/demo" })
}
