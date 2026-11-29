"use client";

import { useEffect, useState } from "react";
import { Monitor } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatNumber } from "@/lib/utils";
import { setSelectedMachine, useMachine } from "@/lib/use-machine";
import type { MachineInfo, MachinesResponse } from "@/lib/types";

const ALL = "__all__";

/**
 * Top-level machine switch. Hidden unless sessions come from more than one
 * machine (CLAUDE_MACHINES_DIR with 2+ subfolders).
 */
export function MachineSelector() {
  const machine = useMachine();
  const [machines, setMachines] = useState<MachineInfo[] | null>(null);

  useEffect(() => {
    fetch("/api/machines")
      .then((r) => r.json())
      .then((j: MachinesResponse) => setMachines(j.machines ?? []))
      .catch(() => setMachines([]));
  }, []);

  // Drop a stale selection (machine folder removed, or mode switched off).
  useEffect(() => {
    if (machines == null || machine == null) return;
    if (machines.length <= 1 || !machines.some((m) => m.name === machine)) {
      setSelectedMachine(null);
    }
  }, [machines, machine]);

  if (!machines || machines.length <= 1 || machine === undefined) return null;

  const total = machines.reduce((a, m) => a + m.sessionCount, 0);

  return (
    <div className="px-3 pb-3">
      <Select
        value={machine ?? ALL}
        onValueChange={(v) => setSelectedMachine(v === ALL ? null : v)}
      >
        <SelectTrigger className="h-9 border-border/60 bg-card/50 text-sm">
          {/* div, not span: the trigger's `[&>span]:line-clamp-1` would override flex */}
          <div className="flex min-w-0 items-center gap-2 whitespace-nowrap">
            <Monitor className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">
              <SelectValue />
            </span>
          </div>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>
            All machines <span className="ml-1 font-mono text-xs text-muted-foreground">{formatNumber(total)}</span>
          </SelectItem>
          {machines.map((m) => (
            <SelectItem key={m.name} value={m.name}>
              {m.name}{" "}
              <span className="ml-1 font-mono text-xs text-muted-foreground">
                {formatNumber(m.sessionCount)}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
