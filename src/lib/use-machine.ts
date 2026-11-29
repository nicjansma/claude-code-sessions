"use client";

import { useEffect, useState } from "react";

/**
 * Global "which machine am I looking at" selection, shared by every page via
 * localStorage. `null` means all machines.
 */
const STORAGE_KEY = "ccs.machine";
const CHANGE_EVENT = "ccs:machine-change";

function readStored(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

export function getSelectedMachine(): string | null {
  return typeof window === "undefined" ? null : readStored();
}

export function setSelectedMachine(machine: string | null): void {
  try {
    if (machine) window.localStorage.setItem(STORAGE_KEY, machine);
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage unavailable — selection just won't persist */
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/**
 * Current machine selection. Returns `undefined` until it has been read from
 * localStorage on the client, so callers can hold off fetching and avoid an
 * "all machines" request racing the real one.
 */
export function useMachine(): string | null | undefined {
  const [machine, setMachine] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    const sync = () => setMachine(readStored());
    sync();
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) sync();
    };
    window.addEventListener(CHANGE_EVENT, sync);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  return machine;
}

/** Append `?machine=` to an API path when a machine is selected. */
export function withMachine(path: string, machine: string | null | undefined): string {
  if (!machine) return path;
  const sep = path.includes("?") ? "&" : "?";
  return `${path}${sep}machine=${encodeURIComponent(machine)}`;
}
