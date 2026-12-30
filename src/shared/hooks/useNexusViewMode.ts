"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  DEFAULT_NEXUS_VIEW_MODE,
  NEXUS_VIEW_MODE_ATTRIBUTE,
  NEXUS_VIEW_MODE_EVENT,
  NEXUS_VIEW_MODE_STORAGE_KEY,
  normalizeNexusViewMode,
  type NexusViewMode,
} from "@/shared/constants/nexusViewMode";

function readStoredMode(): NexusViewMode {
  if (typeof window === "undefined") return DEFAULT_NEXUS_VIEW_MODE;
  try {
    return normalizeNexusViewMode(window.localStorage.getItem(NEXUS_VIEW_MODE_STORAGE_KEY));
  } catch {
    return DEFAULT_NEXUS_VIEW_MODE;
  }
}

function getServerSnapshot(): NexusViewMode {
  return DEFAULT_NEXUS_VIEW_MODE;
}

function subscribe(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (ev: StorageEvent) => {
    if (ev.key === null || ev.key === NEXUS_VIEW_MODE_STORAGE_KEY) callback();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(NEXUS_VIEW_MODE_EVENT, callback);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(NEXUS_VIEW_MODE_EVENT, callback);
  };
}

export function applyNexusViewMode(mode: NexusViewMode): void {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute(NEXUS_VIEW_MODE_ATTRIBUTE, mode);
}

export function useNexusViewMode() {
  const viewMode = useSyncExternalStore(subscribe, readStoredMode, getServerSnapshot);

  useEffect(() => {
    applyNexusViewMode(viewMode);
  }, [viewMode]);

  const setViewMode = useCallback((next: NexusViewMode) => {
    const normalized = normalizeNexusViewMode(next);
    try {
      window.localStorage.setItem(NEXUS_VIEW_MODE_STORAGE_KEY, normalized);
    } catch {
      // Ignore storage quota/privacy mode failures; DOM attribute still applies.
    }
    applyNexusViewMode(normalized);
    window.dispatchEvent(new Event(NEXUS_VIEW_MODE_EVENT));
  }, []);

  return { viewMode, setViewMode };
}
