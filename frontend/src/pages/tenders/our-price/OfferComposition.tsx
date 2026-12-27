import { useEffect, useRef } from "react";

import { CompositionStrip, type CompositionPart } from "@/components/ui-domain/CompositionStrip";
import { compositionToneClass, type CompositionTone } from "@/components/ui-domain/compositionTones";
import { Button } from "@/components/ui/button";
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
  type GroupKey,
  type ReasonKey,
  type StripPartKey,
} from "./breakdownModel";
import { absDecimal, formatMoney, formatShort, pick, type VatView } from "./money";
import { matchesFilter, type OfferFilter } from "./offerFilter";
import {
  BREAKDOWN_COPY,
  COMPOSITION_COMPARED_NOTE,
  COMPOSITION_FILTER_ON,
  COMPOSITION_TITLE,
  comparedSectionsCaption,
  FILTER_HINT,
  formatShareNumber,
  freshestCoverageNote,
  LEGEND_OUTSIDE,
  legendShare,
  linesCount,
  rowsLabel,
  TILE_ALL_CAPTION,
  TILE_BY_SECTIONS,
  TILE_HINT,
  TILE_LABEL,
  tileNoPrice,
  VOLUME_COMPOSITION_NOTE,
  VOLUME_CORRECTIONS_NOTE,
  VOLUME_CORRECTIONS_ROW,
  WHY_HIDE_LABEL,
  WHY_OPEN_LABEL,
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
  /** «Почему не с чем сравнить»: открывает разбор, а открытый — сворачивает. */
  onOpenWhy: () => void;
  whyOpen: boolean;
  /** Подсветка групп разбора, которые двигает не подрядчик; без обработчика действие — открытие разбора. */
  highlight?: boolean;
  onHighlight?: () => void;
  /** Часть «вопрос подрядчику»: первая причина этой группы. */
  onAsk?: (reason: ReasonKey) => void;
}

type Tile = OfferFilter;

const TILES: Tile[] = ["all", "above_lowest", "above_freshest", "below_lowest", "unit_mismatch", "not_comparable"];

/** Тон части полосы: часть разбора либо группа причин. */
const PART_TONE: Record<"compared" | "unit_mismatch" | "outside" | GroupKey, CompositionTone> = {
  compared: "our",
  unit_mismatch: "hatch",
  waiting: "catalog-wait",
  catalog: "group-catalog",
  contractor: "group-contractor",
  object: "object-data",
  no_analog: "muted",
  outside: "group-outside",
};

interface Part {
  key: keyof typeof PART_TONE;
  testId: string;
  label: string;
  amount: MoneyPair;
  lines: number | null;
  onClick?: () => void;
}

/**
 * «Из чего состоит КП»: полоса долей суммы КП, шесть плиток-отборов строк (повторный щелчок снимает) и подписи
 * долей. Суммы — строки ответа, «млн / млрд» — сдвигом запятой по строке; деньги на клиенте не считаются.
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
  const strip = totals !== null && kp !== null ? stripParts(totals, groups) : [];
  const mode = kp === null ? null : stripShareMode(kp, strip, groups);
  const byVolume = offer.tender.price_basis === "volume";
  const verdict = byVolume ? (offer.participants[0].volume_verdict ?? null) : null;
  // Корректировки со знаком минус: ни полосы, ни процентов, суммы частей печатаются как обычно.
  const corrections = verdict !== null && hasCorrections(verdict) ? verdict.negative : null;
  const shared = mode?.kind === "shares" && corrections === null;

  const count = (key: OfferFilter) => offer.lines.filter((line) => matchesFilter(line, key)).length;

  // Возврат фокуса: разбор закрыт «Свернуть» — кнопка исчезла вместе с ним, фокус уходит на кнопку разбора.
  const whyButton = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(whyOpen);
  useEffect(() => {
    if (wasOpen.current && !whyOpen && document.activeElement === document.body) whyButton.current?.focus();
    wasOpen.current = whyOpen;
  }, [whyOpen]);

  const askGroup = groups.find((g) => g.key === "contractor");
  const pickAsk = () => {
    if (askGroup === undefined || onAsk === undefined) return onOpenWhy();
    onAsk(askGroup.reasons[0].key);
  };
  const toggleHighlight = onHighlight ?? onOpenWhy;

  const stripPart = (key: StripPartKey) => strip.find((p) => p.key === key);
  const parts: Part[] = [];
  const addStripPart = (key: "compared" | "unit_mismatch" | "outside", label: string) => {
    const found = stripPart(key);
    if (found === undefined) return;
    parts.push({ key, testId: `part-${key}`, label, amount: found.amount, lines: found.lines });
  };
  addStripPart("compared", BREAKDOWN_COPY.parts.compared);
  addStripPart("unit_mismatch", BREAKDOWN_COPY.parts.unit_mismatch);
  for (const group of groups) {
    const ask = group.key === "contractor";
    parts.push({
      key: group.key,
      testId: ask ? "part-ask" : `part-${group.key}`,
      label: BREAKDOWN_COPY.groups[group.key],
      amount: group.amount,
      lines: group.lines,
      onClick: ask ? pickAsk : toggleHighlight,
    });
  }
  addStripPart("outside", LEGEND_OUTSIDE);
  const visibleParts = parts.filter((part) => part.lines === null || part.lines > 0 || part.key === "compared");

  const percentOf = (amount: MoneyPair): string | null =>
    shared && kp !== null ? formatShareNumber(shareOf(amount, kp)) : null;

  const bar: CompositionPart[] = visibleParts.map((part) => ({
    key: part.key,
    share: kp === null ? 0 : shareOf(part.amount, kp),
    tone: PART_TONE[part.key],
    label: part.label,
    clickable: part.onClick !== undefined,
  }));

  const amountText = (pair: MoneyPair): string => {
    const value = pick(pair, vat);
    return value === null ? "—" : formatCompact(value);
  };

  // Списком (без долей) суммы печатаются со знаком: по нему видно, какая часть отрицательна.
  const listText = (pair: MoneyPair): string => {
    const value = pick(pair, vat);
    if (value === null) return "—";
    return corrections === null ? formatWholeSigned(value) : formatCompact(value);
  };

  /** Что под названием части во всплывающей подписи: сумма и строки, у сравнённой — как она посчитана. */
  const partTitle = (part: Part): string => {
    const lines = part.lines === null ? null : linesCount(part.lines);
    const sections = totals?.compared_sections ?? 0;
    const note =
      part.key === "compared"
        ? [
            sections > 0 ? `и ${comparedSectionsCaption(sections)}.` : null,
            byVolume ? VOLUME_COMPOSITION_NOTE : COMPOSITION_COMPARED_NOTE,
          ]
            .filter((item) => item !== null)
            .join(" ")
        : null;
    return [amountText(part.amount), lines, note].filter((item) => item !== null).join(" · ");
  };

  const tileAmount = (tile: Tile): MoneyPair | null => {
    if (totals === null) return null;
    switch (tile) {
      case "all":
        return totals.kp_total;
      case "above_lowest":
        return totals.over_lowest;
      case "above_freshest":
        // `null` при пустом покрытии: «нет суммы», а не ноль.
        return totals.over_freshest;
      case "below_lowest":
        return totals.below;
      case "unit_mismatch":
        return totals.unit_mismatch_amount;
      case "not_comparable":
        return totals.not_comparable.total;
    }
  };

  const tileText = (tile: Tile): { text: string; title?: string } => {
    const value = pick(tileAmount(tile), vat);
    if (value === null) return { text: "—" };
    // «Ниже» сервер отдаёт отрицательной суммой; знак «−» стоит у любой ненулевой.
    const signed =
      tile === "below_lowest" && compareDecimalStrings(value, "0") !== 0 ? `-${absDecimal(value)}` : value;
    const plus = tile === "above_lowest" || tile === "above_freshest" || tile === "below_lowest";
    return {
      text: `${formatShort(signed, { plus, sum: tile === "all" })} ₽`,
      title: plus ? formatWholeSigned(signed) : formatMoney(signed),
    };
  };

  const noPrice = count("all") === 0 ? 0 : offer.lines.filter((line) => line.state === "no_price").length;

  const tile = (id: Tile) => {
    const pressed = filter === id;
    const n = count(id);
    const amount = tileText(id);
    const cover = id === "above_freshest" && totals !== null ? freshestCoverageNote(totals) : null;
    const hint = id === "below_lowest" || id === "unit_mismatch" ? TILE_HINT[id] : null;
    // Строк нет, а сумма есть: её дали разделы.
    const value = pick(tileAmount(id), vat);
    const bySections =
      (id === "above_lowest" || id === "above_freshest" || id === "below_lowest") &&
      n === 0 &&
      value !== null &&
      compareDecimalStrings(value, "0") !== 0;
    const caption =
      id === "all"
        ? TILE_ALL_CAPTION
        : [bySections ? TILE_BY_SECTIONS : rowsLabel(n), hint, id === "not_comparable" && noPrice > 0 ? tileNoPrice(noPrice) : null]
            .filter((item) => item !== null)
            .join(", ");
    return (
      <Button
        key={id}
        type="button"
        variant="ghost"
        data-testid={`tile-${id}`}
        data-count={n}
        aria-pressed={pressed}
        title={id === "all" ? undefined : FILTER_HINT[id]}
        onClick={() => onFilter(pressed && id !== "all" ? "all" : id)}
        className="grid h-auto min-w-0 cursor-pointer content-start justify-start justify-items-start gap-0 rounded-sm border border-transparent px-2.5 py-1.5 text-left text-base font-normal whitespace-normal hover:bg-surface-hover aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:hover:bg-accent-soft dark:hover:bg-surface-hover dark:aria-pressed:hover:bg-accent-soft"
      >
        <span>{TILE_LABEL[id]}</span>
        <b
          className={cn(
            "text-[19px] font-medium whitespace-nowrap",
            (id === "above_lowest" || id === "above_freshest") && "text-delta-up",
            id === "below_lowest" && "text-delta-down"
          )}
          title={amount.title}
        >
          {amount.text}
        </b>
        <span className="text-sm leading-[1.35] text-fg-secondary">
          {caption}
          {cover !== null && (
            <>
              {", "}
              <span data-testid="freshest-coverage">{cover}</span>
            </>
          )}
          {pressed && id !== "all" && <span className="sr-only">, {COMPOSITION_FILTER_ON}</span>}
        </span>
      </Button>
    );
  };

  const whyAmount = (pair: MoneyPair | undefined): string | null => (pair === undefined ? null : amountText(pair));
  const moveCatalog = groups.filter((g) => g.key === "waiting" || g.key === "catalog");
  const whyTitle =
    totals === null
      ? undefined
      : whyCtaSummary({
          catalog: amountText(moveCatalog.reduce<MoneyPair>((sum, g) => addPairs(sum, g.amount), { net: "0", shown: "0" })),
          ask: whyAmount(askGroup?.amount),
          object: whyAmount(groups.find((g) => g.key === "object")?.amount),
        });

  const swatch = (part: Part) => (
    <i
      aria-hidden="true"
      className={cn("mr-1.5 inline-block h-3 w-[18px] flex-none rounded-[2px] align-[-1px]", compositionToneClass(PART_TONE[part.key]))}
    />
  );

  return (
    <Card
      role="region"
      aria-label={COMPOSITION_TITLE}
      data-testid="composition"
      className="gap-0 rounded-md border border-border-subtle bg-surface px-[22px] py-3.5 ring-0 max-sm:min-w-0 max-sm:px-4"
    >
      {kp !== null && mode !== null && corrections === null && (
        <div data-testid="breakdown-strip" className="space-y-2">
          {mode.kind === "list" && (
            <p data-testid="strip-plaque" className="rounded-md bg-warning-soft px-3 py-2 text-warning-text">
              {BREAKDOWN_COPY.plaque[mode.why]}
            </p>
          )}
          {mode.kind === "shares" && (
            <CompositionStrip
              parts={bar}
              selected={highlight ? "catalog" : null}
              onSelect={(key) => parts.find((part) => part.key === key)?.onClick?.()}
            />
          )}
        </div>
      )}

      <div className="-mx-2.5 mt-3 grid grid-cols-6 gap-2 max-lg:grid-cols-3 max-sm:grid-cols-2">{TILES.map(tile)}</div>

      <div className="mt-2.5 flex items-center justify-between gap-x-4 gap-y-2 max-sm:flex-wrap border-t border-border-subtle pt-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3.5 gap-y-1.5 text-sm text-fg-secondary">
          {visibleParts.map((part) => {
            const share = percentOf(part.amount);
            const content = (
              <>
                {swatch(part)}
                {legendShare(part.label, share === null ? null : `${share} %`)}
                {!shared && ` — ${listText(part.amount)}`}
              </>
            );
            return part.onClick === undefined ? (
              <span key={part.key} data-testid={part.testId} title={partTitle(part)}>
                {content}
              </span>
            ) : (
              <button
                key={part.key}
                type="button"
                data-testid={part.testId}
                title={partTitle(part)}
                onClick={part.onClick}
                className="cursor-pointer border-0 bg-transparent p-0 text-left text-inherit hover:underline"
              >
                {content}
              </button>
            );
          })}
          {corrections !== null && (
            <span data-testid="part-corrections" title={VOLUME_CORRECTIONS_NOTE}>
              <i aria-hidden="true" className="mr-1.5 inline-block h-3 w-[18px] rounded-[2px] bg-delta-down align-[-1px]" />
              {VOLUME_CORRECTIONS_ROW} —{" "}
              {pick(corrections, vat) === null ? "—" : formatWholeSigned(pick(corrections, vat) as string)}
              {". "}
              {VOLUME_CORRECTIONS_NOTE}
            </span>
          )}
        </div>
        {totals !== null && groups.length > 0 && (
          <Button
            ref={whyButton}
            type="button"
            variant="outline"
            data-testid="why-cta"
            aria-expanded={whyOpen}
            aria-controls={whyOpen ? "why-block" : undefined}
            title={whyTitle}
            onClick={onOpenWhy}
            className="flex-none cursor-pointer bg-surface hover:bg-surface-hover dark:bg-surface dark:hover:bg-surface-hover"
          >
            {whyOpen ? WHY_HIDE_LABEL : WHY_OPEN_LABEL}
          </Button>
        )}
      </div>
    </Card>
  );
}
