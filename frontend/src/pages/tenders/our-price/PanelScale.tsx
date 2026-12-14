import { compareDecimalStrings } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import type { Decimal, OurPriceAnalog, OurPriceLine, OurPriceRungContract } from "@/types/domain";

import { comparedKpPrice, formatUnitPrice, pick, type VatView } from "./money";
import {
  PANEL_SCALE,
  panelScaleAria,
  panelScaleEqualMany,
  panelScaleOutlier,
} from "./ourPriceCopy";
import { placePoints, scaleRange } from "./scaleGeometry";
import { targetAnalogId } from "./targetSelection";
import { equalToKopeck, pctSign } from "./verdictModel";

export interface PanelScaleProps {
  line: OurPriceLine;
  /** Аналоги показанного ответа панели: точки шкалы работы. */
  analogs: OurPriceAnalog[];
  /** Договоры ступени показанного ответа: точки шкалы системы (ставка `rate` за м² объекта). */
  contracts: OurPriceRungContract[];
  vat: VatView;
}

type PointKind = "lowest" | "freshest" | "contractor" | "other";

interface Point {
  id: string;
  value: Decimal;
  kind: PointKind;
  target: boolean;
  /** Кратность выброса: точка вне оси, она только называется под шкалой. */
  outlier: Decimal | null;
}

const DOT_CLASS: Record<PointKind, string> = {
  lowest: "bg-mark-lowest",
  freshest: "bg-mark-freshest",
  contractor: "bg-mark-contractor",
  other: "bg-fg-tertiary",
};

/** Строка с меньшим значением из двух, большим — без чисел: сравнение десятичных строк. */
function lowest(values: Decimal[]): Decimal | null {
  return values.reduce<Decimal | null>((best, v) => (best === null || (compareDecimalStrings(v, best) ?? 0) < 0 ? v : best), null);
}
function highest(values: Decimal[]): Decimal | null {
  return values.reduce<Decimal | null>((best, v) => (best === null || (compareDecimalStrings(v, best) ?? 0) > 0 ? v : best), null);
}

function pointsOf(
  line: OurPriceLine,
  analogs: OurPriceAnalog[],
  contracts: OurPriceRungContract[],
  vat: VatView
): Point[] {
  if (line.kind === "system") {
    return contracts.flatMap((c): Point[] => {
      const value = pick(c.rate, vat);
      if (value === null) return [];
      return [
        {
          id: `contract-${c.contract_id}`,
          value,
          kind: c.is_lower_bound ? "lowest" : c.with_this_contractor ? "contractor" : "other",
          target: false,
          outlier: c.ratio,
        },
      ];
    });
  }
  const target = targetAnalogId(line);
  const contractor = line.contractor?.analog_id ?? null;
  return analogs.flatMap((a): Point[] => {
    const value = pick(a.price, vat);
    if (value === null) return [];
    return [
      {
        id: `analog-${a.analog_id}`,
        value,
        kind: a.is_lowest ? "lowest" : a.is_freshest ? "freshest" : a.analog_id === contractor ? "contractor" : "other",
        target: a.analog_id === target,
        outlier: a.outlier_ratio,
      },
    ];
  });
}

/**
 * Шкала «Наши цены и КП» панели (дизайн §4.4, макет `scaleHtml`): точки — аналоги работы или ставки договоров
 * ступени системы (`contracts` показанного ответа), полоса вилки, черта медианы и черта КП. У системы КП — цена
 * группы за м² объекта. Положение считает `scaleGeometry` над `Number()` строк ответа; подписи денег — сами строки.
 * Все цены совпали (один аналог, равный КП) — шкала получает ширину вокруг цены, точка и КП стоят общей отметкой
 * «вровень с аналогом», под шкалой одна подпись «единственная цена». Аналогов нет, а вилка есть — шкала остаётся
 * по вилке и КП; нет и её — одна черта КП.
 * Выброс (точка с `outlier`, у системы и у работы одинаково) на оси не рисуется, а серверная вилка его включает:
 * пока выбросы есть, края шкалы и их подписи — наименьшая и наибольшая из точек на оси, а выброс называется
 * только подписью «правее шкалы». Серверная медиана, выпавшая за эти края, черты не получает. Выбросами помечены
 * все точки — шкала пустая, как без аналогов: черта КП и под ней подписи выбросов, серверной вилки не рисуем.
 */
export function PanelScale({ line, analogs, contracts, vat }: PanelScaleProps) {
  const system = line.kind === "system";
  const kp = comparedKpPrice(line, vat);
  const all = pointsOf(line, analogs, contracts, vat);
  const onAxis = all.filter((p) => p.outlier === null);
  const outliers = all.filter((p) => p.outlier !== null);
  const rangeMin = pick(line.range?.min ?? null, vat);
  const rangeMax = pick(line.range?.max ?? null, vat);
  const serverMedian = pick(line.range?.median ?? null, vat);
  const ownValues = onAxis.map((p) => p.value);
  // Серверный диапазон считан и по выбросу: при выбросах края шкалы — по точкам на оси, выброс только называется.
  // Выбросы все (ядро помечает оба договора из двух) — точек на оси нет, шкала пустая: КП и подписи выбросов.
  const trimmed = outliers.length > 0;
  const min = trimmed ? lowest(ownValues) : (rangeMin ?? lowest(ownValues));
  const max = trimmed ? highest(ownValues) : (rangeMax ?? highest(ownValues));
  // Серверная медиана вне видимых краёв (её тянет выброс) черты не получает: медиану на клиенте не считаем.
  const median =
    serverMedian !== null &&
    trimmed &&
    (min === null ||
      max === null ||
      (compareDecimalStrings(serverMedian, min) ?? 0) < 0 ||
      (compareDecimalStrings(serverMedian, max) ?? 0) > 0)
      ? null
      : serverMedian;
  const sign = line.to_lowest_pct === null ? 0 : pctSign(line.to_lowest_pct);
  const tone = sign > 0 ? "up" : sign < 0 ? "down" : "eq";
  const unitLabel = system ? PANEL_SCALE.unitSystem : line.unit === null ? null : PANEL_SCALE.unitWork(line.unit);

  if (kp === null) return null;

  const hasAxis = onAxis.length > 0 || (min !== null && max !== null);
  if (!hasAxis) {
    return (
      <section data-testid="panel-scale" data-empty="true" className="grid gap-3 border-t border-border-subtle px-7 py-5">
        <ScaleHead unitLabel={null} />
        <div role="img" aria-label={PANEL_SCALE.ariaEmpty} className="relative mx-1.5 mt-0.5 h-16">
          <span className="absolute inset-x-0 top-10 h-1.5 rounded-[3px] bg-track" />
          <span className="absolute top-6 left-1/2 -ml-0.5 h-[38px] w-1 rounded-sm bg-fg-tertiary" />
          <span
            data-testid="panel-scale-kp-label"
            className="absolute top-0 left-1/2 -translate-x-1/2 text-[12.5px] font-semibold whitespace-nowrap text-fg-secondary tabular-nums"
          >
            {PANEL_SCALE.kp} {formatUnitPrice(kp)}
          </span>
        </div>
        {outliers.length > 0 && (
          <p className="flex flex-wrap gap-x-3.5 gap-y-1 text-xs text-fg-secondary">
            {outliers.map((p) => (
              <span key={p.id} data-testid="panel-scale-outlier">
                {p.outlier === null ? "" : panelScaleOutlier(p.outlier, system)}
              </span>
            ))}
          </p>
        )}
      </section>
    );
  }

  const axisValues = [
    ...ownValues,
    ...(min === null ? [] : [min]),
    ...(max === null ? [] : [max]),
    ...(median === null ? [] : [median]),
    kp,
  ];
  const range = scaleRange(axisValues.map(Number));
  const placed = placePoints(
    onAxis.map((p) => ({ id: p.id, value: Number(p.value), equalToKp: equalToKopeck(p.value, kp) })),
    range
  );
  const at = (value: Decimal) => placePoints([{ id: "x", value: Number(value) }], range)[0].x * 100;
  const kpPos = at(kp);
  const kpAnchor = kpPos < 12 ? "-15%" : kpPos > 88 ? "-85%" : "-50%";
  const nSame = placed.filter((p) => p.coincidesWithKp).length;
  const one = min !== null && max !== null && equalToKopeck(min, max);
  const minP = min === null ? 0 : at(min);
  const maxP = max === null ? 0 : at(max);
  const has = (kind: PointKind) => onAxis.some((p) => p.kind === kind);
  const dirText = tone === "up" ? "text-delta-up" : tone === "down" ? "text-delta-down" : "text-fg";
  const dirBar = tone === "up" ? "bg-delta-up-bar" : tone === "down" ? "bg-delta-down-bar" : "bg-fg";
  const equalText =
    nSame === 0
      ? null
      : nSame === 1
        ? system
          ? PANEL_SCALE.equalOneSystem
          : PANEL_SCALE.equalOneWork
        : panelScaleEqualMany(nSame, system);

  return (
    <section data-testid="panel-scale" className="grid gap-3 border-t border-border-subtle px-7 py-5">
      <ScaleHead unitLabel={unitLabel} />
      <div
        role="img"
        aria-label={panelScaleAria(formatUnitPrice(kp), min === null ? null : formatUnitPrice(min), max === null ? null : formatUnitPrice(max))}
        className="relative mx-1.5 mt-0.5 h-[92px]"
      >
        <span className="absolute inset-x-0 top-10 h-1.5 rounded-[3px] bg-track" />
        {min !== null && max !== null && (
          <span
            data-testid="panel-scale-band"
            className="absolute top-10 h-1.5 rounded-[3px] bg-neutral-border"
            style={{ left: `${minP}%`, width: `${Math.max(maxP - minP, 0)}%` }}
          />
        )}
        {median !== null && (
          <span
            data-testid="panel-scale-median"
            title={formatUnitPrice(median)}
            className="absolute top-[34px] -ml-px h-[18px] w-0.5 rounded-[1px] bg-fg-tertiary"
            style={{ left: `${at(median)}%` }}
          />
        )}
        {onAxis.map((p, i) => (
          <span
            key={p.id}
            data-testid="panel-scale-dot"
            data-kind={p.kind}
            data-same={placed[i].coincidesWithKp || undefined}
            className={cn(
              "absolute top-9 -ml-[7px] size-3.5 rounded-full border-2 border-surface",
              DOT_CLASS[p.kind],
              p.target && "shadow-[0_0_0_2px_var(--action-primary)]",
              placed[i].coincidesWithKp && "shadow-[0_0_0_2px_var(--bg-surface),0_0_0_4px_var(--text-primary)]"
            )}
            style={{ left: `${placed[i].x * 100}%` }}
          />
        ))}
        <span
          data-testid="panel-scale-kp"
          className={cn("absolute top-6 -ml-0.5 h-[38px] w-1 rounded-sm", dirBar)}
          style={{ left: `${kpPos}%` }}
        />
        <span
          data-testid="panel-scale-kp-label"
          className={cn("absolute top-0 text-[12.5px] font-semibold whitespace-nowrap tabular-nums", dirText)}
          style={{ left: `${kpPos}%`, transform: `translateX(${kpAnchor})` }}
        >
          {PANEL_SCALE.kp} {formatUnitPrice(kp)}
          {equalText !== null && ` · ${equalText}`}
        </span>
        {min !== null && (
          <span
            data-testid="panel-scale-min"
            className="absolute top-[60px] text-xs leading-[1.3] whitespace-nowrap text-fg tabular-nums"
            style={{ left: `${minP}%`, transform: `translateX(-${minP < 8 ? 10 : 50}%)` }}
          >
            {formatUnitPrice(min)}
            <span className="block text-[11.5px] text-fg-secondary">
              {one ? PANEL_SCALE.single : system ? PANEL_SCALE.lowerBound : PANEL_SCALE.lowest}
            </span>
          </span>
        )}
        {!one && max !== null && (
          <span
            data-testid="panel-scale-max"
            className="absolute top-[60px] text-right text-xs leading-[1.3] whitespace-nowrap text-fg tabular-nums"
            style={{ left: `${maxP}%`, transform: `translateX(-${maxP > 92 ? 90 : 50}%)` }}
          >
            {formatUnitPrice(max)}
            <span className="block text-[11.5px] text-fg-secondary">{PANEL_SCALE.upper}</span>
          </span>
        )}
      </div>
      <p className="flex flex-wrap gap-x-3.5 gap-y-1 text-xs text-fg-secondary">
        <LegendItem dot="bg-mark-lowest" label={system ? PANEL_SCALE.lowerBound : PANEL_SCALE.lowest} />
        {has("freshest") && <LegendItem dot="bg-mark-freshest" label={PANEL_SCALE.freshest} />}
        {has("contractor") && (
          <LegendItem dot="bg-mark-contractor" label={system ? PANEL_SCALE.contractorSystem : PANEL_SCALE.contractor} />
        )}
        {has("other") && <LegendItem dot="bg-fg-tertiary" label={system ? PANEL_SCALE.otherSystem : PANEL_SCALE.otherWork} />}
        {median !== null && (
          <span>
            <i className="mr-[5px] inline-block h-3 w-0.5 rounded-[1px] bg-fg-tertiary align-[-2px]" />
            {PANEL_SCALE.median}
          </span>
        )}
        <span>
          <i className={cn("mr-[5px] inline-block h-3 w-[3px] rounded-[1px] align-[-2px]", dirBar)} />
          {PANEL_SCALE.kp}
        </span>
        {outliers.map((p) => (
          <span key={p.id} data-testid="panel-scale-outlier">
            {p.outlier === null ? "" : panelScaleOutlier(p.outlier, system)}
          </span>
        ))}
      </p>
    </section>
  );
}

function ScaleHead({ unitLabel }: { unitLabel: string | null }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <h4 className="text-[15px] leading-[1.35] font-semibold text-fg">{PANEL_SCALE.title}</h4>
      {unitLabel !== null && <span className="text-[12.5px] text-fg-secondary">{unitLabel}</span>}
    </div>
  );
}

function LegendItem({ dot, label }: { dot: string; label: string }) {
  return (
    <span>
      <i className={cn("mr-[5px] inline-block size-[9px] rounded-full align-baseline", dot)} />
      {label}
    </span>
  );
}
