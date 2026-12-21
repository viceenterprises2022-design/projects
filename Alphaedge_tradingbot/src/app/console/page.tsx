import { getSessionInfo } from "@/lib/authz"
import { redirect } from "next/navigation"
import AnalyticsClient from "../admin/analytics/AnalyticsClient"
import "../demo/demo.css"

export const dynamic = "force-dynamic"

// Console: daily P&L calendar plus strategy analytics, for every signed-in
// user (pending approval included; blocked accounts excluded). It shows desk
// aggregates only, never another client's account. Owners additionally get the Withdraw and Ledger Explorer links.
// (Previously served at /analytics, which now redirects here.)
export default async function ConsolePage() {
  const { user, isOwner, role } = await getSessionInfo()
  if (!user) redirect("/login")
  if (role === "blocked") redirect("/demo")
  return <AnalyticsClient isOwner={isOwner} />
}
