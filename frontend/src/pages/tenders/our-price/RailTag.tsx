import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/** Метка станции линии договоров: серая, у цели — в тоне выделения. */
export function RailTag({ children, kind, testId }: { children: ReactNode; kind?: string; testId?: string }) {
  return (
    <span
      data-testid={testId}
      data-target={kind}
      className={cn(
        "inline-block rounded-[3px] px-[7px] py-px text-[12.5px] leading-[1.45] font-medium whitespace-nowrap",
        kind === "target" ? "bg-key text-key-fg" : "bg-surface-sunken text-fg-secondary"
      )}
    >
      {children}
    </span>
  );
}
