import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  CONTROL_CELL_CLASS,
  CONTROL_LABEL_CLASS,
  SEGMENTED_GROUP_CLASS,
  SEGMENTED_ITEM_ACTIVE_CLASS,
  SEGMENTED_ITEM_CLASS,
} from "@/components/ui-domain/controlStyles";
import { VAT_MODE_LABELS } from "@/pages/compare/labels";
import { formatSharePercent } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ComparisonVatMode, Decimal } from "@/types/domain";

interface VatModeControlsProps {
  vatMode: ComparisonVatMode;
  /** Ставка показа в адресе или в ответе; `null` — ставка не выбрана. */
  singleRate: string | null;
  rateOptions: Decimal[];
  /**
   * Недоступные режимы: режим → подсказка в `title`. Такой сегмент стоит `disabled`.
   * Строка договора при неизвестной базе НДС запирает «Единую» и «Без НДС» (спека
   * «Строка в смете договора» §3.2), экраны тендера — режимы без своих данных.
   */
  unavailable?: Partial<Record<ComparisonVatMode, string>>;
  onVatMode: (mode: ComparisonVatMode) => void;
  onSingleRate: (rate: string) => void;
}

/**
 * Группа «НДС» и ячейка «Единая ставка» — вынесены из `ComparePage` без изменения
 * разметки, чтобы страница сравнения и страница строки в смете договора собирались
 * из одних и тех же частей (спека «Строка в смете договора» §3.2). Два соседних узла
 * без обёртки: ряд ячеек (`CONTROLS_ROW_CLASS`) принадлежит странице.
 */
export function VatModeControls({
  vatMode,
  singleRate,
  rateOptions,
  unavailable,
  onVatMode,
  onSingleRate,
}: VatModeControlsProps) {
  return (
    <>
      <div className={CONTROL_CELL_CLASS}>
        <span className={CONTROL_LABEL_CLASS}>НДС</span>
        <div role="group" aria-label="Режим НДС" className={SEGMENTED_GROUP_CLASS}>
          {(Object.keys(VAT_MODE_LABELS) as ComparisonVatMode[]).map((mode) => {
            const hint = unavailable?.[mode];
            const locked = hint !== undefined;
            return (
              <Button
                key={mode}
                type="button"
                variant="ghost"
                size="sm"
                aria-pressed={vatMode === mode}
                data-label={VAT_MODE_LABELS[mode]}
                disabled={locked}
                title={hint}
                className={cn(
                  SEGMENTED_ITEM_CLASS,
                  vatMode === mode && SEGMENTED_ITEM_ACTIVE_CLASS
                )}
                onClick={() => onVatMode(mode)}
              >
                {VAT_MODE_LABELS[mode]}
              </Button>
            );
          })}
        </div>
      </div>

      {/*
        Своя ячейка с ВИДИМОЙ подписью, а не селектор, приставленный к
        группе «НДС». Приставленный, он читался как четвёртая кнопка
        режима: имя у него было только в `aria-label`, то есть экран
        называл его слепым, а глазам не называл никак. Связка —
        `Label htmlFor` (идиома «Ряда индексов» в `InflationControls`), а
        не `aria-label` рядом с подписью: два источника имени на один
        узел однажды разойдутся.
      */}
      <div className={CONTROL_CELL_CLASS}>
        <Label htmlFor="compare-single-rate" className={CONTROL_LABEL_CLASS}>
          Единая ставка
        </Label>
        <Select
          value={vatMode === "single" ? (singleRate ?? "") : ""}
          onValueChange={(value) => {
            if (value) onSingleRate(value);
          }}
        >
          <SelectTrigger
            id="compare-single-rate"
            disabled={vatMode !== "single"}
            className="w-28"
          >
            <SelectValue>{(raw) => (raw ? formatSharePercent(raw) : "ставка")}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {rateOptions.map((rate) => (
              <SelectItem key={rate} value={rate}>
                {formatSharePercent(rate)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </>
  );
}
