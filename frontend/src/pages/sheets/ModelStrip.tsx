import type { Ref } from "react";

import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { useRetrySheetModel } from "@/services/queries";
import { RecalcOverlay } from "@/pages/tenders/our-price/RecalcOverlay";
import type { SheetCheck } from "@/types/sheets";

import { stripLines } from "./modelStripModel";
import { priceSuffix } from "./sheetCopy";

/** Состояние проверки моделью. Всё готово — полосы нет. */
export function ModelStrip({
  sheet,
  onOpen,
  ref,
}: {
  sheet: SheetCheck;
  /** Открыть окно «Что уйдёт модели». */
  onOpen: () => void;
  ref?: Ref<HTMLElement>;
}) {
  const retry = useRetrySheetModel(sheet.id);
  const { model } = sheet;
  const lines = stripLines(model);
  if (lines.length === 0) return null;

  return (
    <div className="mb-3.5">
      <RecalcOverlay active={retry.isPending} label="Ставим части в очередь…" placement="center">
        <section
          ref={ref}
          tabIndex={-1}
          aria-label="Проверка моделью"
          className="rounded-lg border border-border-subtle bg-surface focus-ring"
        >
          {lines.map((line, index) => (
            <div
              key={line.title}
              className={cn(
                "flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5",
                index === 0 ? "py-3.5" : "border-t border-border-subtle py-2.5"
              )}
            >
              <div className="min-w-0 flex-[1_1_320px]">
                <h2 className={cn(index === 0 ? "text-base font-semibold" : "text-sm font-semibold")}>{line.title}</h2>
                {line.hint && <p className="text-sm text-fg-secondary">{line.hint}</p>}
                {line.disabledReason && <p className="text-sm text-warning-text">{line.disabledReason}</p>}
              </div>
              {index === 0 && line.action === null && !!model.total && (
                <Progress
                  value={model.done}
                  max={model.total}
                  aria-label={`Готово ${model.done} из ${model.total}`}
                  className="w-40"
                />
              )}
              {line.action === "send" && <Button onClick={onOpen}>Проверить моделью{priceSuffix(model.price_usd)}</Button>}
              {line.action === "review" && (
                <Button onClick={onOpen}>Посмотреть и отправить{priceSuffix(model.price_usd)}</Button>
              )}
              {line.action === "retry" && (
                <Button
                  variant="outline"
                  disabled={line.disabledReason !== null}
                  onClick={() => retry.mutate(model.failed_hashes)}
                >
                  Повторить{priceSuffix(model.retry_price_usd)}
                </Button>
              )}
            </div>
          ))}
        </section>
      </RecalcOverlay>
    </div>
  );
}
