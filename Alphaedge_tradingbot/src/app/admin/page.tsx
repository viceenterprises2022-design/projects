import type { Metadata } from "next"
import { redirect } from "next/navigation"
import { getSessionInfo } from "@/lib/authz"
import { handleSignOut } from "@/app/auth-actions"
import AdminPortal from "./AdminPortal"
import "../demo/demo.css"
import "./admin.css"

export const dynamic = "force-dynamic"
export const metadata: Metadata = {
  title: "AlphaEdge Admin", description: "Owner-only operations portal.", robots: { index: false, follow: false },
}

// www.alphaedgeai.io/admin. Owners only.
export default async function AdminPage() {
  const { user, isOwner } = await getSessionInfo()
  if (!user) redirect("/login?next=/admin")
  if (!isOwner) {
    return (
      <div className="fable">
        <div className="f-loading-shell">
          <div className="f-panel" style={{ width: "min(420px, 92vw)", padding: 28, textAlign: "center" }}>
            <h1 style={{ fontSize: 20, margin: "0 0 10px" }}>Owner access only</h1>
            <p style={{ fontSize: 13, lineHeight: 1.6, color: "var(--ivory-dim)", margin: "0 0 20px" }}>
              {user.email} does not have owner access to this portal.
            </p>
            <form action={handleSignOut}><button type="submit" className="f-btn">SIGN OUT</button></form>
          </div>
        </div>
      </div>
    )
  }
  return <AdminPortal email={user.email ?? ""} signOut={handleSignOut} />
}
