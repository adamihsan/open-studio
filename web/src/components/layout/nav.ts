/** Primary navigation (owner: foundation). Every feature's routes are already listed. */
export interface NavItem {
  to: "/" | "/launch" | "/studio" | "/missions" | "/creator" | "/admin"
  label: string
  /** Exact-match active state (for "/"). */
  exact?: boolean
}

export const NAV_ITEMS: ReadonlyArray<NavItem> = [
  { to: "/", label: "Explore", exact: true }, // C
  { to: "/launch", label: "Launch" }, // C
  { to: "/studio", label: "Studio" }, // D
  { to: "/missions", label: "Missions" }, // E
  { to: "/creator", label: "Creator" }, // E
]
