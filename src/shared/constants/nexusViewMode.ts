/**
 * nexusViewMode.ts — 3-way Layout / Appearance View Mode for NEXUS Router.
 *
 *   - "hybrid" (default): OmniRoute (3.8.57) base layout & tokens with all dropped 9Router (0.6.3)
 *     UI workflows restored in a compact quick bar + NEXUS P2P sidebar section.
 *   - "omniroute": Pure OmniRoute (3.8.57) layout and chrome (hides the 9Router restored bar).
 *   - "9router": Authentic 9Router (0.6.3) warm terracotta (#e56a4a) palette, warm cream/charcoal
 *     surfaces, frosted sidebar, and 9Router flat navigation bar (plus NEXUS P2P views).
 *
 * Combines independently with OmniRoute's Light / Dark / System theme toggle.
 */

export const NEXUS_VIEW_MODES = ["hybrid", "omniroute", "9router"] as const;
export type NexusViewMode = (typeof NEXUS_VIEW_MODES)[number];

export const DEFAULT_NEXUS_VIEW_MODE: NexusViewMode = "hybrid";
export const NEXUS_VIEW_MODE_STORAGE_KEY = "nexus-router-view-mode";
export const NEXUS_VIEW_MODE_ATTRIBUTE = "data-nexus-view";
export const NEXUS_VIEW_MODE_EVENT = "nexus-view-mode-change";

export interface NexusViewModeMeta {
  id: NexusViewMode;
  label: string;
  shortLabel: string;
  description: string;
}

export const NEXUS_VIEW_MODE_META: readonly NexusViewModeMeta[] = [
  {
    id: "hybrid",
    label: "Hybrid (Universal)",
    shortLabel: "Hybrid",
    description: "OmniRoute base UI with all dropped 9Router views & NEXUS P2P routes restored.",
  },
  {
    id: "omniroute",
    label: "OmniRoute View",
    shortLabel: "OmniRoute",
    description: "Pure OmniRoute (3.8.57) layout, grouped sidebar, and Editions/Classic palette.",
  },
  {
    id: "9router",
    label: "9Router View",
    shortLabel: "9Router",
    description: "Warm terracotta (#e56a4a) 9Router palette with flat navigation bar + NEXUS P2P.",
  },
] as const;

export interface RestoredNavItem {
  id: string;
  label: string;
  href: string;
  origin: "9router" | "nexus";
  restored?: boolean;
}

/**
 * Full 9Router (0.6.3) navigation items plus NEXUS P2P views.
 * Items marked `restored: true` are 9Router surfaces that OmniRoute moved, renamed, or omitted.
 */
export const NINE_ROUTER_NAV_ITEMS: readonly RestoredNavItem[] = [
  { id: "endpoint", label: "Endpoint & Key", href: "/dashboard/endpoint", origin: "9router" },
  { id: "providers", label: "Providers", href: "/dashboard/providers", origin: "9router" },
  { id: "basic-chat", label: "Basic Chat", href: "/dashboard/playground", origin: "9router", restored: true },
  { id: "combos", label: "Combos & Vision", href: "/dashboard/combos", origin: "9router" },
  { id: "nexus-models", label: "NEXUS Models", href: "/dashboard/nexus-models", origin: "nexus" },
  { id: "network-peers", label: "Network Peers", href: "/dashboard/network-peers", origin: "nexus" },
  { id: "usage", label: "Usage", href: "/dashboard/logs", origin: "9router" },
  { id: "quota", label: "Quota Tracker", href: "/dashboard/quota", origin: "9router" },
  { id: "token-saver", label: "Token Saver", href: "/dashboard/compression/studio", origin: "9router", restored: true },
  { id: "network-wallet", label: "Network Wallet", href: "/dashboard/network-wallet", origin: "9router", restored: true },
  { id: "pxpipe", label: "PXPIPE", href: "/dashboard/pxpipe", origin: "9router", restored: true },
  { id: "cli-tools", label: "CLI Tools", href: "/dashboard/cli-code", origin: "9router" },
  { id: "console-log", label: "Console Log", href: "/dashboard/logs/console", origin: "9router", restored: true },
  { id: "translator", label: "Translator", href: "/dashboard/translator", origin: "9router" },
  { id: "proxy-pools", label: "Proxy Pools", href: "/dashboard/system/proxy", origin: "9router", restored: true },
  { id: "mitm", label: "MITM Proxy", href: "/dashboard/system/mitm-proxy", origin: "9router", restored: true },
  { id: "skills", label: "Skills", href: "/dashboard/omni-skills", origin: "9router" },
] as const;

export function isNexusViewMode(value: unknown): value is NexusViewMode {
  return typeof value === "string" && (NEXUS_VIEW_MODES as readonly string[]).includes(value);
}

export function normalizeNexusViewMode(value: unknown): NexusViewMode {
  return isNexusViewMode(value) ? value : DEFAULT_NEXUS_VIEW_MODE;
}

export const NEXUS_VIEW_BOOT_SCRIPT = `try {
  var m = localStorage.getItem(${JSON.stringify(NEXUS_VIEW_MODE_STORAGE_KEY)});
  if (m !== "hybrid" && m !== "omniroute" && m !== "9router") m = ${JSON.stringify(DEFAULT_NEXUS_VIEW_MODE)};
  document.documentElement.setAttribute(${JSON.stringify(NEXUS_VIEW_MODE_ATTRIBUTE)}, m);
} catch (e) {}`;
