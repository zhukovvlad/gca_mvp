import { compareDecimalStrings } from "@/lib/decimal";
import type { WorkPriceCloudPoint, WorkPriceFamilyResponse, WorkPriceTypeKey, WorkPriceTypeStats } from "@/types/domain";

import { PriceCloud } from "./PriceCloud";
import { rub } from "./workPriceFormat";
import {
  contractsAndContractors,
  dominantFlag,
  MIDDLE_HALF,
  pricePerUnit,
  rangeCaption,
  SPREAD_BIG,
  usualLabel,
} from "./workPricesCopy";
import { workTypeColor } from "./workTypeColor";

/** Вилка строк «от – до»; равные края — одно число. */
function rangeText(stats: WorkPriceTypeStats): string {
  return compareDecimalStrings(stats.low, stats.high) === 0 ? rub(stats.low) : `${rub(stats.low)}–${rub(stats.high)}`;
}

/**
 * Блок одного вида (дизайн §6.3): три договора и больше — обычная цена с числом договоров, подрядчиков и
 * средней половиной; меньше — вилка всех строк и подпись «цены всех строк; обычная цена — от трёх договоров».
 * Общей цены по видам нет: каждый выбранный вид — свой блок. Второй и следующие блоки мельче.
 */
function TypeBlock({
  stats,
  unit,
  typeOrder,
  secondary,
}: {
  stats: WorkPriceTypeStats;
  unit: string | null;
  typeOrder: readonly WorkPriceTypeKey[];
  secondary: boolean;
}) {
  const color = workTypeColor(stats.work_type_id, typeOrder);
  const usual = stats.usual !== null;
  return (
    <div
      data-testid="plate-type"
      data-type={String(stats.work_type_id)}
      className={secondary ? "mt-[18px] border-t border-border-subtle pt-3.5" : undefined}
    >
      <div className="flex items-center gap-[7px] text-[13px] font-medium text-fg">
        <span aria-hidden className="size-2.5 flex-none rounded-full" style={{ background: color }} />
        {usual ? usualLabel(stats.title) : stats.title}
      </div>
      <div
        data-testid="plate-value"
        className={
          usual
            ? secondary
              ? "mt-1.5 text-[44px] leading-[.95] font-semibold tracking-[-0.035em] whitespace-nowrap"
              : "mt-3.5 text-[72px] leading-[.95] font-semibold tracking-[-0.035em] whitespace-nowrap"
            : "mt-2.5 text-[30px] leading-none font-semibold tracking-[-0.02em] whitespace-nowrap"
        }
      >
        {usual ? rub(stats.usual) : rangeText(stats)}
        <span className="ml-1.5 text-base font-medium tracking-normal text-fg-secondary">{pricePerUnit(unit)}</span>
      </div>
      <div className="mt-2.5 text-[13px] leading-normal text-fg-secondary">
        {usual ? (
          <>
            <b className="font-medium text-fg">{contractsAndContractors(stats.contracts, stats.contractors)}</b>
            {!secondary && stats.q1 !== null && stats.q3 !== null && (
              <>
                <br />
                {MIDDLE_HALF}{" "}
                <span className="whitespace-nowrap tabular-nums" data-testid="plate-middle">
                  {rub(stats.q1)}–{rub(stats.q3)}&nbsp;₽
                </span>
              </>
            )}
            {!stats.homogeneous && (
              <>
                <br />
                <span data-testid="plate-spread" style={{ color: "var(--warning-text)" }}>
                  {SPREAD_BIG}
                </span>
              </>
            )}
          </>
        ) : (
          <span data-testid="plate-range-caption">{rangeCaption(stats.contracts, stats.lines)}</span>
        )}
      </div>
      {usual && stats.dominant !== null && (
        <div
          data-testid="plate-dominant"
          className="mt-3 inline-flex items-center rounded-md px-2 py-[3px] text-xs leading-snug"
          style={{ background: "var(--warning-soft)", color: "var(--warning-text)" }}
        >
          {dominantFlag(stats.dominant.contracts, stats.contracts, stats.dominant.contractor_title)}
        </div>
      )}
    </div>
  );
}

/**
 * Плита цены карточки — единственное тёмное место страницы (дизайн §6.6): слева блоки видов, справа облако
 * точек. Блоков видов нет — плита говорит почему (текст от страницы).
 */
export function PricePlate({
  card,
  typeOrder,
  emptyText,
  onPick,
  facetOn = false,
}: {
  card: WorkPriceFamilyResponse;
  typeOrder: readonly WorkPriceTypeKey[];
  /** Что сказать, когда блоков видов нет: семья пуста или выбор ничего не оставил (страница знает, какой случай). */
  emptyText: string;
  onPick: (point: WorkPriceCloudPoint) => void;
  /** Выбран хоть один фасет состава (адрес `values`). */
  facetOn?: boolean;
}) {
  const unit = card.family.unit;
  return (
    <section data-testid="price-plate" className="work-plate grid gap-x-9 gap-y-2 rounded-xl px-7 pt-[26px] pb-5 md:grid-cols-[330px_1fr]">
      <div>
        {card.types.length === 0 ? (
          <div data-testid="plate-empty" className="text-[13px] text-fg-secondary">
            {emptyText}
          </div>
        ) : (
          card.types.map((stats, index) => (
            <TypeBlock
              key={String(stats.work_type_id)}
              stats={stats}
              unit={unit}
              typeOrder={typeOrder}
              secondary={index > 0}
            />
          ))
        )}
      </div>
      {card.cloud.length > 0 && (
        <PriceCloud
          points={card.cloud}
          types={card.types}
          refs={card.contract_refs}
          unit={unit}
          typeOrder={typeOrder}
          onPick={onPick}
          facetOn={facetOn}
        />
      )}
    </section>
  );
}
