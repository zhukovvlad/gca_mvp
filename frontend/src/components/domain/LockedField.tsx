import type { ReactNode } from "react";

import { Label } from "@/components/ui/label";

/**
 * Значение, которое показано, но не редактируется: его берёт отметка победителя,
 * запертый объект либо тендер основания (форма договора и тендера). Серый блок
 * вместо поля — «заперто», а не «пока пусто».
 */
export function LockedField({
  testId,
  label,
  children,
}: {
  testId: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-2">
      <Label>{label}</Label>
      <div
        data-testid={testId}
        className="rounded-md border border-border-subtle bg-neutral-soft px-3 py-2 text-sm text-fg"
      >
        {children}
      </div>
    </div>
  );
}
