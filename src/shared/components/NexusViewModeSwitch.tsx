"use client";

import {
  NEXUS_VIEW_MODE_META,
  type NexusViewMode,
} from "@/shared/constants/nexusViewMode";
import { useNexusViewMode } from "@/shared/hooks/useNexusViewMode";

/**
 * Compact 3-way layout/appearance switch mounted in the dashboard Header next to ThemeToggle:
 * Hybrid (Universal, default) | OmniRoute | 9Router.
 */
export default function NexusViewModeSwitch({ className = "" }: { className?: string }) {
  const { viewMode, setViewMode } = useNexusViewMode();

  return (
    <div
      role="group"
      aria-label="Dashboard view style"
      className={`hidden items-center gap-0.5 rounded-lg border border-border bg-surface-secondary p-0.5 sm:inline-flex ${className}`}
    >
      {NEXUS_VIEW_MODE_META.map((opt) => {
        const active = viewMode === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            title={opt.description}
            aria-pressed={active}
            onClick={() => setViewMode(opt.id as NexusViewMode)}
            className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
              active
                ? "bg-primary text-accent-foreground shadow-sm"
                : "text-text-muted hover:text-text-main"
            }`}
          >
            {opt.shortLabel}
          </button>
        );
      })}
    </div>
  );
}
