import {
  Briefcase,
  Building2,
  Car,
  Clock,
  CloudDownload,
  Coins,
  FolderOpen,
  FileSpreadsheet,
  FileText,
  Gauge,
  History,
  Home,
  Landmark,
  Receipt,
  UserCircle2,
} from "lucide-react";

/** Id of the page's one main landmark: the skip link and the nav sheet send focus there. */
export const MAIN_ID = "main-content";

// The one place a route gets its name: the sidebar and the header bar both
// read it from here.
export const NAV_GROUPS = [
  {
    label: "Overview",
    items: [{ to: "/", label: "Dashboard", icon: Gauge, exact: true }],
  },
  {
    label: "Track",
    items: [
      { to: "/income", label: "Income", icon: Coins },
      { to: "/invoices", label: "Invoices", icon: FileText },
      { to: "/expenses", label: "Expenses", icon: Receipt },
      { to: "/mileage", label: "Mileage", icon: Car },
      { to: "/time", label: "Time", icon: Clock },
      { to: "/w2-jobs", label: "W-2 jobs", icon: Building2 },
      { to: "/payments", label: "Payments", icon: Landmark },
      { to: "/documents", label: "Documents", icon: FolderOpen },
    ],
  },
  {
    label: "Configure",
    items: [
      { to: "/clients", label: "Clients", icon: Briefcase },
      { to: "/vehicles", label: "Vehicles", icon: Car },
      { to: "/home-office", label: "Home office", icon: Home },
      { to: "/profile", label: "Profile", icon: UserCircle2 },
    ],
  },
  {
    label: "Reports",
    items: [
      { to: "/year-end", label: "Year-end", icon: FileSpreadsheet },
      { to: "/history", label: "History", icon: History },
    ],
  },
  {
    label: "Settings",
    items: [{ to: "/tax-data", label: "Tax data", icon: CloudDownload }],
  },
] as const;

type NavItem = (typeof NAV_GROUPS)[number]["items"][number];

export function isNavItemActive(item: NavItem, pathname: string): boolean {
  if ("exact" in item && item.exact) return pathname === item.to;
  // Whole segments only: /time must not claim a later /timeline.
  return pathname === item.to || pathname.startsWith(`${item.to}/`);
}

// Screens that are reachable but not listed in the sidebar.
const UNLISTED_LABELS: Record<string, string> = { "/setup": "Setup" };

/** The name of the screen at `pathname`; never empty. */
export function routeLabel(pathname: string): string {
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      if (isNavItemActive(item, pathname)) return item.label;
    }
  }
  return UNLISTED_LABELS[pathname.replace(/\/$/, "")] ?? "fiscode";
}
