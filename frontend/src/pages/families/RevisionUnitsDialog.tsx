import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { RevisionUnitInfo } from "@/types/domain";

import { dayMonthOf } from "./clock";

interface RevisionUnitsDialogProps {
  open: boolean;
  units: RevisionUnitInfo[];
  /** Подпись единицы (`м²`) по коду; `null` — «без единицы». */
  unitLabel: (code: string | null) => string;
  /** Единица выбрана: открывается её предпросмотр (деньги не тратятся до подтверждения там). */
  onSelect: (unit: RevisionUnitInfo) => void;
  onClose: () => void;
}

const numberText = (n: number) => n.toLocaleString("ru-RU");

/** «без ответа N · оставлены волнами M · без ответа модели K · полный проход ДД.ММ»; нулевые части, кроме первой, скрыты. */
function unitStatsText(unit: RevisionUnitInfo): string {
  const parts = [`без ответа ${numberText(unit.unanswered)}`];
  if (unit.kept > 0) parts.push(`оставлены волнами ${numberText(unit.kept)}`);
  if (unit.no_model_answer > 0) parts.push(`без ответа модели ${numberText(unit.no_model_answer)}`);
  parts.push(unit.last_full_pass_at === null ? "полного прохода не было" : `полный проход ${dayMonthOf(unit.last_full_pass_at)}`);
  return parts.join(" · ");
}

/**
 * Окно «Ревизия единицы» (спека пересмотра семей §6.6, §8): единицы, у которых есть контексты без
 * ответа на текущий список семей, — строка «<ед.> — без ответа N · оставлены волнами M · …»
 * (спека охвата волны §6.3). Выбор строки открывает предпросмотр ревизии этой единицы; само окно ничего не ставит.
 */
export function RevisionUnitsDialog({ open, units, unitLabel, onSelect, onClose }: RevisionUnitsDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Ревизия единицы</DialogTitle>
          <DialogDescription>
            Модель заново ответит о семье для контекстов, у которых нет ответа на текущий список семей. Выберите
            единицу: цену вы увидите до подтверждения.
          </DialogDescription>
        </DialogHeader>

        {units.length === 0 ? (
          <p className="text-sm text-fg-secondary">Единиц без точного ответа нет.</p>
        ) : (
          <ul className="grid gap-1.5">
            {units.map((unit) => (
              <li key={unit.unit_id ?? "none"}>
                <Button variant="outline" className="h-auto w-full justify-start py-2 text-left whitespace-normal" onClick={() => onSelect(unit)}>
                  {unitLabel(unit.unit_code)} — {unitStatsText(unit)}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
