import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useSetSheetTarget } from "@/services/queries";
import type { SheetHead } from "@/types/sheets";

import { TargetFields } from "./TargetFields";
import { formatArea } from "./sheetCopy";
import { EMPTY_TARGET, type TargetValue } from "./targetValue";

function initial(sheet: SheetHead): TargetValue {
  if (sheet.object) {
    const { id, title, area } = sheet.object;
    return { object: { id, label: area ? `${title}, ${formatArea(area)}` : title }, area: "" };
  }
  return sheet.area ? { ...EMPTY_TARGET, area: sheet.area } : EMPTY_TARGET;
}

function TargetForm({ sheet, onClose }: { sheet: SheetHead; onClose: () => void }) {
  const setTarget = useSetSheetTarget(sheet.id);
  const [value, setValue] = useState(() => initial(sheet));

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        const area = value.area.trim();
        setTarget.mutate(value.object ? { object_id: value.object.id } : area ? { area } : {}, {
          onSuccess: onClose,
        });
      }}
    >
      <TargetFields value={value} onChange={setValue} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>Отмена</Button>
        <Button type="submit" loading={setTarget.isPending}>Сохранить</Button>
      </div>
    </form>
  );
}

/** Объект или площадь уже загруженной ведомости. */
export function SheetTargetDialog({ sheet, onClose }: { sheet: SheetHead | null; onClose: () => void }) {
  return (
    <Dialog open={sheet !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-2xl" showCloseButton={false}>
        <DialogTitle>Объект или площадь</DialogTitle>
        <DialogDescription className="break-words">
          {sheet?.filename}. По площади считается ориентир стоимости.
        </DialogDescription>
        {sheet && <TargetForm sheet={sheet} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}
