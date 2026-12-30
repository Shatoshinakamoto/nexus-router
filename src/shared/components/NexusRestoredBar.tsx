"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { NINE_ROUTER_NAV_ITEMS } from "@/shared/constants/nexusViewMode";
import { useNexusViewMode } from "@/shared/hooks/useNexusViewMode";

/**
 * Restored 9Router + NEXUS P2P navigation bar rendered right below the Header:
 *   - "hybrid" (default): OmniRoute base UI + restores every dropped/renamed 9Router view 1 click away.
 *   - "9router": Shows the full 9Router flat navigation bar (plus NEXUS Models & Peers).
 *   - "omniroute": Hidden completely for pure OmniRoute chrome.
 */
export default function NexusRestoredBar() {
  const pathname = usePathname() || "";
  const { viewMode } = useNexusViewMode();

  if (viewMode === "omniroute") return null;

  const items =
    viewMode === "9router"
      ? NINE_ROUTER_NAV_ITEMS
      : NINE_ROUTER_NAV_ITEMS.filter((item) => item.restored || item.origin === "nexus");

  return (
    <nav
      aria-label={viewMode === "9router" ? "9Router navigation bar" : "Restored 9Router and NEXUS views"}
      className="nexus-restored-bar flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-border bg-bg-alt px-4 py-1.5 text-xs"
    >
      <span className="me-1 shrink-0 font-semibold tracking-wide text-text-muted uppercase text-[10px]">
        {viewMode === "9router" ? "9Router View" : "Hybrid · 9Router Restored"}
      </span>
      {items.map((item) => {
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        return (
          <Link
            key={item.id}
            href={item.href}
            className={`shrink-0 rounded-full border px-2.5 py-0.5 whitespace-nowrap transition-colors ${
              active
                ? "nexus-restored-pill-active font-medium"
                : "border-border bg-surface text-text-muted hover:border-primary hover:text-text-main"
            }`}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
