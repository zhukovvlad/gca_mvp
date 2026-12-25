import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { ChevronDown, ListFilter } from "lucide-react";

import { Card } from "@/components/ui/card";
import { compareDecimalStrings } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import type { MoneyPair, OurPriceOffer } from "@/types/domain";

import {
  addPairs,
  breakdownGroups,
  shareOf,
  stripParts,
  stripShareMode,
  type BreakdownGroup,
  type ReasonKey,
  type StripPart,
  type StripPartKey,
} from "./breakdownModel";
import { GROUP_BG, HATCH_OUTSIDE, HATCH_UNITS, widthPct } from "./breakdownUi";
import { absDecimal, pick, type VatView } from "./money";
import { matchesFilter, type OfferFilter } from "./offerFilter";
import {
  BREAKDOWN_COPY,
  COMPOSITION_COMPARED_NOTE,
  COMPOSITION_FILTER_ON,
  COMPOSITION_STRIP_LABEL,
  COMPOSITION_TITLE,
  compositionTotal,
  FILTER_HINT,
  FILTER_LABEL,
  freshestCoverageNote,
  linesCount,
  comparedSectionsCaption,
  VOLUME_COMPOSITION_NOTE,
  VOLUME_CORRECTIONS_NOTE,
  VOLUME_CORRECTIONS_ROW,
  WHY_CTA_CLOSED,
  WHY_CTA_OPEN,
  whyCtaSummary,
} from "./ourPriceCopy";
import { formatCompact, formatWholeSigned } from "./verdictModel";
import { hasCorrections } from "./volumeVerdictModel";

export type { OfferFilter } from "./offerFilter";

export interface OfferCompositionProps {
  offer: OurPriceOffer;
  vat: VatView;
  filter: OfferFilter;
  onFilter: (f: OfferFilter) => void;
  /** Плашка «Разобрать по причинам»: открывает разбор, а открытый — сворачивает. */
  onOpenWhy: () => void;
  whyOpen: boolean;
  /** Подсветка групп разбора («Пока не умеет сравнить»); без обработчика действие — открытие разбора. */
  highlight?: boolean;
  onHighlight?: () => void;
  /** «Спросить подрядчика»: первая причина группы «Вопрос подрядчику». */
  onAsk?: (reason: ReasonKey) => void;
}

type FilterTile = Exclude<OfferFilter, "all">;

const ZERO: MoneyPair = { net: "0", shown: "0" };

/** Сумма «ниже»: сервер отдаёт её отрицательной; знак «−» стоит у любой ненулевой, нуль — «0 ₽». */
function belowText(value: string): string {
  return compareDecimalStrings(value, "0") === 0 ? formatWholeSigned(value) : formatWholeSigned(`-${absDecimal(value)}`);
}

const PART_GRID = "grid w-full grid-cols-[16px_minmax(0,1fr)_120px] items-baseline gap-x-2.5 rounded-md p-2 text-left text-[13px]";
const KID_GRID =
  "grid w-full grid-cols-[minmax(0,1fr)_auto_108px] items-baseline gap-x-2.5 rounded-md px-2 py-1.5 text-left text-[13px] max-sm:grid-cols-[minmax(0,1fr)_auto]";
const FILTER_BUTTON =
  "relative cursor-pointer border-0 bg-transparent text-inherit transition-colors hover:bg-surface-hover aria-pressed:bg-surface-sunken aria-pressed:shadow-[inset_0_0_0_1px_var(--border-strong)]";

function Swatch({ className, style }: { className?: string; style?: CSSProperties }) {
  return <span aria-hidden="true" style={style} className={cn("inline-block size-2.5 flex-none self-center rounded-[3px]", className)} />;
}

/**
 * «Из чего состоит КП» (дизайн §4.3): полоса долей суммы КП и те же части строками с суммой, числом строк и
 * пояснением; три строки «КП выше самых низких / выше самых свежих / ниже самой низкой», «Разные единицы» и
 * «Не с чем сравнить» — фильтры строк (повторный щелчок снимает). Суммы — строки ответа, «млн / млрд» —
 * сдвигом запятой по строке; сумма групп плашки — точное `addPairs`. Деньги на клиенте не считаются.
 */
export function OfferComposition({
  offer,
  vat,
  filter,
  onFilter,
  onOpenWhy,
  whyOpen,
  highlight = false,
  onHighlight,
  onAsk,
}: OfferCompositionProps) {
  const totals = offer.participants[0].totals;
  const groups = totals === null ? [] : breakdownGroups(totals);
  const kp = totals?.kp_total ?? null;
  const parts = totals !== null && kp !== null ? stripParts(totals, groups) : [];
  const mode = kp === null ? null : stripShareMode(kp, parts, groups);
  const shares = mode === null || mode.kind === "shares";
  const byVolume = offer.tender.price_basis === "volume";
  const verdict = byVolume ? (offer.participants[0].volume_verdict ?? null) : null;
  // Корректировки со знаком минус: ни полосы, ни процентов, суммы частей печатаются как обычно.
  const corrections = verdict !== null && hasCorrections(verdict) ? verdict.negative : null;
  const partOf = (key: StripPartKey): StripPart | undefined => parts.find((p) => p.key === key);

  const count = (key: OfferFilter) => offer.lines.filter((line) => matchesFilter(line, key)).length;
  const text = (pair: MoneyPair | null): string => {
    const value = pick(pair, vat);
    if (value === null) return "—";
    return shares || corrections !== null ? formatCompact(value) : formatWholeSigned(value);
  };
  const share = (pair: MoneyPair | null): string =>
    shares && corrections === null && kp !== null && pair !== null ? `${BREAKDOWN_COPY.shareOfKp(shareOf(pair, kp))} · ` : "";

  // Возврат фокуса: разбор закрыт «Свернуть» — кнопка исчезла вместе с ним, фокус уходит на плашку.
  const whyButton = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(whyOpen);
  useEffect(() => {
    if (wasOpen.current && !whyOpen && document.activeElement === document.body) whyButton.current?.focus();
    wasOpen.current = whyOpen;
  }, [whyOpen]);

  const amountOf = (key: FilterTile): MoneyPair | null => {
    if (totals === null) return null;
    switch (key) {
      case "above_lowest":
        return totals.over_lowest;
      case "above_freshest":
        // `null` при пустом покрытии: «—», а не ноль (спека лестницы аналогов §2.12).
        return totals.over_freshest;
      case "below_lowest":
        return totals.below;
      case "unit_mismatch":
        return totals.unit_mismatch_amount;
      case "not_comparable":
        return totals.not_comparable.total;
    }
  };

  const filterText = (key: FilterTile): string => {
    const value = pick(amountOf(key), vat);
    if (value === null) return "—";
    if (key === "above_lowest" || key === "above_freshest") return formatWholeSigned(value);
    if (key === "below_lowest") return belowText(value);
    return text(amountOf(key));
  };

  // Не вложенные компоненты, а функции: у вложенного компонента на каждый рендер новая идентичность, и фокус терялся бы.
  const filterKid = (id: "above_lowest" | "above_freshest" | "below_lowest") => {
    const pressed = filter === id;
    const n = count(id);
    const cover = id === "above_freshest" && totals !== null ? freshestCoverageNote(totals) : null;
    const meta = [linesCount(n), FILTER_HINT[id]].filter((part): part is string => part !== undefined);
    return (
      <button
        key={id}
        type="button"
        data-testid={`tile-${id}`}
        data-count={n}
        aria-pressed={pressed}
        onClick={() => onFilter(pressed ? "all" : id)}
        className={cn(KID_GRID, FILTER_BUTTON)}
      >
        <span className="font-medium">
          {FILTER_LABEL[id]}
          {pressed && <PressedMark />}
        </span>
        <span className="col-start-2 row-start-1 text-right text-xs text-fg-secondary max-sm:col-start-1 max-sm:row-start-2 max-sm:col-span-2 max-sm:text-left">
          {meta.join(" · ")}
          {cover !== null && (
            <>
              {" · "}
              <span data-testid="freshest-coverage">{cover}</span>
            </>
          )}
        </span>
        <span
          className={cn(
            "col-start-3 row-start-1 text-right font-semibold tabular-nums max-sm:col-start-2",
            id === "below_lowest" ? "text-delta-down" : "text-delta-up"
          )}
        >
          {filterText(id)}
        </span>
      </button>
    );
  };

  const filterPart = (id: "unit_mismatch" | "not_comparable", swatch: ReactNode) => {
    const pressed = filter === id;
    const n = count(id);
    const pair = amountOf(id);
    const meta = `${share(pair)}${linesCount(n)} · ${FILTER_HINT[id]}`;
    return (
      <button
        key={id}
        type="button"
        data-testid={`tile-${id}`}
        data-count={n}
        aria-pressed={pressed}
        onClick={() => onFilter(pressed ? "all" : id)}
        className={cn(PART_GRID, FILTER_BUTTON)}
      >
        {swatch}
        <span className="font-medium">
          {FILTER_LABEL[id]}
          {pressed && <PressedMark />}
        </span>
        <span className="text-right font-semibold tabular-nums">{filterText(id)}</span>
        <span className="col-span-2 col-start-2 text-xs leading-[1.4] text-fg-secondary">{meta}</span>
      </button>
    );
  };

  const cannotGroups: BreakdownGroup[] = groups.filter((g) => g.key !== "contractor");
  const askGroup = groups.find((g) => g.key === "contractor");
  const cannot = partOf("cannot");
  const ask = partOf("ask");
  const outside = partOf("outside");
  const moveCatalog = groups
    .filter((g) => g.key === "waiting" || g.key === "catalog")
    .reduce<MoneyPair>((sum, g) => addPairs(sum, g.amount), ZERO);
  const objectGroup = groups.find((g) => g.key === "object");
  const compared = partOf("compared");
  const comparedPair = compared?.amount ?? totals?.comparable_amount ?? null;
  const comparedLines = totals?.comparable_lines ?? 0;

  const pickAsk = () => {
    if (askGroup === undefined) return onOpenWhy();
    if (onAsk !== undefined) onAsk(askGroup.reasons[0].key);
    else onOpenWhy();
  };
  const toggleHighlight = onHighlight ?? onOpenWhy;

  const whyAmount = (pair: MoneyPair): string => {
    const value = pick(pair, vat);
    return value === null ? "—" : formatCompact(value);
  };

  return (
    <Card
      role="region"
      aria-label={COMPOSITION_TITLE}
      data-testid="composition"
      className="gap-3.5 rounded-2xl border border-border-subtle bg-surface px-6 pt-[22px] pb-[18px] ring-0 max-sm:min-w-0 max-sm:px-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="text-[15px] font-semibold leading-[1.35]">{COMPOSITION_TITLE}</h2>
        <span data-testid="strip-total" className="text-xs text-fg-secondary tabular-nums">
          {kp === null ? "Сумма КП —" : compositionTotal(text(kp), offer.lines.length)}
        </span>
      </div>

      {kp !== null && mode !== null && corrections === null && (
        <div data-testid="breakdown-strip" className="space-y-2">
          {mode.kind === "list" && (
            <p data-testid="strip-plaque" className="rounded-md bg-warning-soft px-3 py-2 text-[13px] text-warning-text">
              {BREAKDOWN_COPY.plaque[mode.why]}
            </p>
          )}
          {mode.kind === "shares" && (
            <div
              data-testid="strip-bar"
              role="img"
              aria-label={COMPOSITION_STRIP_LABEL}
              className="flex h-3.5 gap-0.5 overflow-hidden rounded bg-track"
            >
              {parts.map((part) => {
                const style = { width: widthPct(shareOf(part.amount, kp)) };
                // Сегмент нулевой ширины не виден — в порядок Tab не входит; действие остаётся у строки части.
                const tabIndex = style.width === "0%" ? -1 : undefined;
                const label = BREAKDOWN_COPY.parts[part.key];
                if (part.key === "cannot") {
                  return (
                    <button
                      key={part.key}
                      type="button"
                      data-testid="seg-cannot"
                      tabIndex={tabIndex}
                      aria-pressed={highlight}
                      aria-label={label}
                      title={label}
                      style={style}
                      onClick={toggleHighlight}
                      className={cn("flex h-full min-w-0 cursor-pointer gap-px", highlight && "outline-2 -outline-offset-2 outline-fg")}
                    >
                      {cannotGroups.map((group) => (
                        <i
                          key={group.key}
                          data-testid={`sub-${group.key}`}
                          title={BREAKDOWN_COPY.groups[group.key]}
                          style={{ width: widthPct(cannot === undefined ? 0 : shareOf(group.amount, cannot.amount)) }}
                          className={cn("block h-full", GROUP_BG[group.key])}
                        />
                      ))}
                    </button>
                  );
                }
                if (part.key === "ask") {
                  return (
                    <button
                      key={part.key}
                      type="button"
                      data-testid="seg-ask"
                      tabIndex={tabIndex}
                      aria-label={label}
                      title={label}
                      style={style}
                      onClick={pickAsk}
                      className="h-full min-w-0 cursor-pointer bg-mark-contractor"
                    />
                  );
                }
                return (
                  <span
                    key={part.key}
                    data-testid={`seg-${part.key}`}
                    title={label}
                    style={style}
                    className={cn(
                      "block h-full min-w-0",
                      part.key === "compared" && "bg-accent",
                      part.key === "unit_mismatch" && HATCH_UNITS,
                      part.key === "outside" && HATCH_OUTSIDE
                    )}
                  />
                );
              })}
            </div>
          )}
        </div>
      )}

      <div className="flex flex-col [&>*+*]:border-t [&>*+*]:border-border-subtle">
        <div data-testid="part-compared" className={PART_GRID}>
          <Swatch className="bg-accent" />
          <span className="font-medium">{BREAKDOWN_COPY.parts.compared}</span>
          <span className="text-right font-semibold tabular-nums">{text(comparedPair)}</span>
          <span className="col-span-2 col-start-2 text-xs leading-[1.4] text-fg-secondary">
            {share(comparedPair)}
            {totals !== null ? `${linesCount(comparedLines)} ` : ""}
            {(totals?.compared_sections ?? 0) > 0 && `и ${comparedSectionsCaption(totals?.compared_sections ?? 0)}. `}
            {byVolume ? VOLUME_COMPOSITION_NOTE : COMPOSITION_COMPARED_NOTE}
          </span>
        </div>
        <div className="mb-1 ml-[26px] flex flex-col gap-0.5 !border-t-0">
          {filterKid("above_lowest")}
          {filterKid("above_freshest")}
          {filterKid("below_lowest")}
        </div>
        {filterPart("unit_mismatch", <Swatch className="bg-neutral-soft" style={{ backgroundImage: HATCH_PREVIEW_UNITS }} />)}
        {filterPart("not_comparable", <Swatch className="bg-fg-muted" />)}
        {cannot !== undefined && ask !== undefined && (
          <div className="mb-1 ml-[26px] flex flex-col !border-t-0">
            <button
              type="button"
              data-testid="part-cannot"
              aria-pressed={highlight}
              onClick={toggleHighlight}
              className={cn(PART_GRID, FILTER_BUTTON, "py-[5px] pl-2")}
            >
              <Swatch className="bg-[linear-gradient(90deg,var(--catalog-wait)_0_33%,var(--warning)_33%_66%,var(--text-muted)_66%)]" />
              <span>{BREAKDOWN_COPY.parts.cannot}</span>
              <span className="text-right font-medium tabular-nums">{text(cannot.amount)}</span>
              <span className="col-span-2 col-start-2 text-xs leading-[1.4] text-fg-secondary">
                {share(cannot.amount)}
                {linesCount(cannot.lines ?? 0)}{" "}
                <span data-testid="cannot-caption" className="text-fg-tertiary">
                  {BREAKDOWN_COPY.caption.prefix}
                  {cannotGroups.map((group, index) => (
                    <span key={group.key}>
                      {index > 0 && BREAKDOWN_COPY.caption.join}
                      <i className={cn("mr-1 inline-block size-2 rounded-[3px]", GROUP_BG[group.key])} aria-hidden="true" />
                      {BREAKDOWN_COPY.groupsShort[group.key]}
                    </span>
                  ))}
                </span>
              </span>
            </button>
            <button type="button" data-testid="part-ask" onClick={pickAsk} className={cn(PART_GRID, FILTER_BUTTON, "py-[5px] pl-2")}>
              <Swatch className="bg-mark-contractor" />
              <span>{BREAKDOWN_COPY.parts.ask}</span>
              <span className="text-right font-medium tabular-nums">{text(ask.amount)}</span>
              <span className="col-span-2 col-start-2 text-xs leading-[1.4] text-fg-secondary">
                {share(ask.amount)}
                {linesCount(ask.lines ?? 0)}
              </span>
            </button>
          </div>
        )}
        {totals !== null && groups.length > 0 && (
          <button
            ref={whyButton}
            type="button"
            data-testid="why-cta"
            aria-expanded={whyOpen}
            aria-controls={whyOpen ? "why-block" : undefined}
            onClick={onOpenWhy}
            className="!border-t-0 my-1.5 ml-[26px] flex w-[calc(100%-26px)] cursor-pointer items-center gap-3 rounded-md border border-info-border bg-info-soft p-[10px_12px] text-left text-[13px] text-info-text transition-colors hover:border-info aria-expanded:bg-surface"
          >
            <span className="grid size-7 flex-none place-items-center rounded-full bg-surface text-info">
              <ListFilter className="size-[15px]" aria-hidden="true" />
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-px">
              <b className="font-semibold">{whyOpen ? WHY_CTA_OPEN : WHY_CTA_CLOSED}</b>
              <span data-testid="why-cta-sums" className="text-xs text-fg-secondary">
                {whyCtaSummary({
                  catalog: whyAmount(moveCatalog),
                  ask: askGroup === undefined ? null : whyAmount(askGroup.amount),
                  object: objectGroup === undefined ? null : whyAmount(objectGroup.amount),
                })}
              </span>
            </span>
            <ChevronDown className={cn("size-3 flex-none transition-transform", whyOpen && "rotate-180")} aria-hidden="true" />
          </button>
        )}
        {outside !== undefined && (
          <div data-testid="part-outside" className={PART_GRID}>
            <Swatch className="bg-neutral-soft" style={{ backgroundImage: HATCH_PREVIEW_OUTSIDE }} />
            <span className="font-medium">{BREAKDOWN_COPY.parts.outside}</span>
            <span className="text-right font-semibold tabular-nums">{text(outside.amount)}</span>
            <span className="col-span-2 col-start-2 text-xs leading-[1.4] text-fg-secondary">
              {kp !== null && shares && corrections === null ? BREAKDOWN_COPY.shareOfKp(shareOf(outside.amount, kp)) : ""}
            </span>
          </div>
        )}
        {corrections !== null && (
          <div data-testid="part-corrections" className={PART_GRID}>
            <Swatch className="bg-delta-down" />
            <span className="font-medium">{VOLUME_CORRECTIONS_ROW}</span>
            <span className="text-right font-semibold tabular-nums">
              {pick(corrections, vat) === null ? "—" : formatWholeSigned(pick(corrections, vat) as string)}
            </span>
            <span className="col-span-2 col-start-2 text-xs leading-[1.4] text-fg-secondary">
              {VOLUME_CORRECTIONS_NOTE}
            </span>
          </div>
        )}
      </div>
    </Card>
  );
}

const HATCH_PREVIEW_UNITS =
  "repeating-linear-gradient(45deg, var(--neutral-border) 0 4px, var(--neutral-soft) 4px 8px)";
const HATCH_PREVIEW_OUTSIDE =
  "repeating-linear-gradient(-45deg, var(--neutral-dot) 0 1px, var(--neutral-soft) 1px 5px)";

function PressedMark() {
  return (
    <span className="ml-2 rounded-full border border-border-default px-1.5 text-[11px] font-medium text-fg-secondary">
      {COMPOSITION_FILTER_ON}
    </span>
  );
}
