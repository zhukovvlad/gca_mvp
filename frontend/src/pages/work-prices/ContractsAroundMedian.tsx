import { aroundMedianPosition } from "@/lib/scaleGeometry";
import type { WorkPriceFamilyRow, WorkPriceTypeKey } from "@/types/domain";

import { ringStyle } from "./outlierRing";
import { NO_MEDIAN_EACH, outlierNote, RING_LEGEND } from "./workPricesCopy";
import { workTypeColor } from "./workTypeColor";

/**
 * «Договоры вокруг медианы» (дизайн §6.2): точки договоров на логарифмической оси ⅓× … 3×, каждая — от
 * обычной цены своего вида; заливка — цвет вида, выброс (от двух раз) — кольцо в две ступени. Виды без обычной цены
 * точек не дают; если её нет ни у одного вида — подпись «медианы нет…». Отношения приходят с сервера
 * (`dots`), здесь они только становятся положением на оси.
 */
export function ContractsAroundMedian({
  row,
  typeOrder,
}: {
  row: WorkPriceFamilyRow;
  typeOrder: readonly WorkPriceTypeKey[];
}) {
  const points = row.dots.flatMap((dot) =>
    dot.ratios.map((ratio, i) => ({
      type: dot.work_type_id,
      ratio: Number(ratio),
      step: dot.outliers[i] ?? 0,
      above: dot.outliers_above[i] ?? null,
    }))
  );
  if (points.length === 0) {
    return (
      <span data-testid="no-median" className="text-xs text-fg-tertiary">
        {NO_MEDIAN_EACH}
      </span>
    );
  }
  const positions = points.map((p) => aroundMedianPosition(p.ratio));
  const left = Math.min(...positions);
  const right = Math.max(...positions);
  return (
    <div
      data-testid="around-median"
      role="img"
      aria-label={`Договоры вокруг медианы: ${points.length}`}
      title={RING_LEGEND}
      className="relative h-[18px] w-[180px]"
    >
      <span className="absolute top-0.5 bottom-0.5 left-1/2 w-px bg-border-strong" />
      <span
        className="absolute top-2 h-0.5 bg-border-default"
        style={{ left: `${left}%`, width: `${right - left}%` }}
      />
      {points.map((point, index) => {
        const step = point.step;
        return (
          <i
            key={index}
            data-testid="around-dot"
            data-ring={step === 0 ? undefined : step}
            title={step === 0 ? undefined : outlierNote(step, point.above === true)}
            className="absolute top-[5px] size-2 -translate-x-1/2 rounded-full shadow-[0_0_0_1.5px_var(--bg-surface)]"
            style={{
              left: `${positions[index]}%`,
              background: workTypeColor(point.type, typeOrder),
              ...ringStyle(step),
            }}
          />
        );
      })}
    </div>
  );
}
