/** Общая шкала ориентира: сумма ставок каждого договора, середина и вилка. */
import { cn } from "@/lib/utils";
import { pluralRu } from "@/pages/families/labels";
import type { SheetEstimate } from "@/types/sheets";

import { labelLevels, scaleOf } from "./estimateScale";
import { thousands } from "./sheetCopy";

/** Высота подписи и отступ от оси, px. */
const LABEL = 36;
const GAP = 16;
/** Ширина подписи в процентах самой узкой шкалы с подписями у точек (около 900px). */
const labelWidth = (label: string) => Math.max(label.length * 8 + 16, 110) / 9;

export function ContractScale({ estimate, hot }: { estimate: SheetEstimate; hot: number | null }) {
  const area = Number(estimate.area);
  // Вилка и середина приходят суммой на объект; на шкале они нужны за м² — только положение.
  const perSqm = (value: string) => Number(value) / area;
  const points = [...estimate.points].sort((a, b) => Number(a.per_sqm.shown) - Number(b.per_sqm.shown));
  const low = perSqm(estimate.low!.shown);
  const high = perSqm(estimate.high!.shown);
  const middle = Number(estimate.middle_per_sqm!.shown);
  const x = scaleOf([low, high, middle, ...points.map((p) => Number(p.per_sqm.shown))]);
  const positions = points.map((p) => x(Number(p.per_sqm.shown)));
  // Чётные уровни — над осью, нечётные — под ней.
  const levels = labelLevels(positions, points.map((p) => labelWidth(p.label)));
  const count = Math.max(1, ...levels.map((l) => l + 1));
  const step = LABEL + (points.some((p) => p.missing.length > 0) ? 16 : 0);
  const axis = Math.ceil(count / 2) * step + GAP;
  const height = axis + GAP + Math.floor(count / 2) * step;

  return (
    <div className="relative mx-2 mt-6 lg:mx-16 lg:h-[var(--h)]" style={{ "--h": `${height}px` } as React.CSSProperties}>
      <div aria-hidden className="max-lg:hidden">
        <span className="absolute inset-x-0 h-1.5 rounded-full bg-our" style={{ top: axis - 3 }} />
        <span
          className="absolute h-8 rounded-full border-2 border-our bg-key"
          style={{ top: axis - 16, left: `${x(low)}%`, width: `${x(high) - x(low)}%` }}
        />
        <span className="absolute -ml-px h-11 w-0.5 bg-fg" style={{ top: axis - 22, left: `${x(middle)}%` }} />
      </div>
      <ul aria-label="Договоры по цене за м²" className="max-lg:grid max-lg:gap-1">
        {points.map((point, i) => {
          const at = positions[i];
          const hollow = point.missing.length > 0;
          const level = levels[i];
          const row = Math.floor(level / 2);
          const top = level % 2 === 0 ? axis - GAP - (row + 1) * step : axis + GAP + row * step;
          const tick = level % 2 === 0 ? { top: top + step - 2, height: axis - 8 - (top + step - 2) } : { top: axis + 8, height: top - axis - 8 };
          return (
            <li key={point.contract_id} className="flex items-center gap-2 lg:contents">
              <span aria-hidden className="absolute w-px bg-border-default max-lg:hidden" style={{ left: `${at}%`, ...tick }} />
              <span
                aria-hidden
                data-dot
                data-hollow={hollow}
                title={point.label}
                className={cn(
                  "size-4 shrink-0 rounded-full border-4 border-our lg:absolute lg:z-10 lg:-ml-2",
                  hollow ? "bg-surface lg:border-[3px]" : "bg-our",
                  hot === point.contract_id && "lg:scale-150 border-fg bg-fg"
                )}
                style={{ left: `${at}%`, top: axis - 8 }}
              />
              <span
                className={cn(
                  "min-w-0 text-sm leading-tight lg:absolute lg:z-[1] lg:bg-surface lg:px-1 lg:text-center lg:whitespace-nowrap",
                  at < 8 ? "lg:-translate-x-2 lg:text-left" : at > 92 ? "lg:-translate-x-[calc(100%-8px)] lg:text-right" : "lg:-translate-x-1/2",
                  hot === point.contract_id && "font-semibold"
                )}
                style={{ left: `${at}%`, top }}
              >
                <b className="font-semibold lg:block">{point.label}</b>{" "}
                <span>{thousands(point.per_sqm.shown, 0)} тыс. ₽/м²</span>
                {hollow && (
                  <span className="text-fg-secondary lg:block">
                    {" "}
                    без {point.missing.length} {pluralRu(point.missing.length, "статьи", "статей", "статей")}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
