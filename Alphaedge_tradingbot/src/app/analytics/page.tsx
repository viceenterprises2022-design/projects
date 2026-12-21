import { permanentRedirect } from "next/navigation"

// Renamed to /console. Permanent redirect keeps old bookmarks and links working.
export default function AnalyticsPage() {
  permanentRedirect("/console")
}
