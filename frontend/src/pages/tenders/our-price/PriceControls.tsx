import { ChevronDown } from "lucide-react";

import { InflationControls } from "@/components/inflation/InflationControls";
import { VatModeControls } from "@/components/vat/VatModeControls";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Surface } from "@/components/ui-domain/Surface";
import { CONTROLS_ROW_CLASS } from "@/components/ui-domain/controlStyles";
import { compareDecimalStrings } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import type { ComparisonVatMode, Decimal, InflationSeries } from "@/types/domain";

import {
  HINT_MONTH_LOCKED,
  PILL_INFL_LABEL,
  PILL_INFL_NOMINAL,
  PILL_INFL_NOMINAL_TAIL,
  PILL_INFL_REFUSED,
  PILL_INFL_REFUSED_KEY,
  PILL_VAT,
  PILL_VAT_LABEL,
  pillInflAdjusted,
  pillVatSingle,
  PRICE_CONTROLS_LABEL,
} from "./ourPriceCopy";
import type { Position, UnavailableModes } from "./ourPriceScreen";

/** Режим цифр, которые сейчас на экране (показанный кадр), а не запрошенного положения. */
export interface ShownPricesMode {
  vatMode: ComparisonVatMode;
  /** Единая ставка показанного ответа как есть; `null`, когда режим не единый. */
  singleRate: string | null;
  /** Показанные цифры приведены к месяцу (ряд показанного ответа задан). */
  adjusted: boolean;
}

export interface PriceControlsProps {
  /**
   * `inline` — прежний блок: карточка с рядом «НДС» и рамкой приведения (экран этапа, файл подрядчику);
   * `menus` — две пилюли с меню (страница участника, решение плана 6, макет `prices()`).
   */
  variant?: "inline" | "menus";
  /** Только `menus`: `end` — пилюли и подпись под ними прижаты к правому краю шапки экрана. */
  align?: "start" | "end";
  /** Только `menus`: подпись цен повторяет пилюли и остаётся только для чтения с экрана. */
  captionHidden?: boolean;
  /** Только `menus`: приведение запрошено, но ответ отказал — пилюля так и говорит. */
  inflationRefused?: boolean;
  /** Только `menus`: месяц приведения ответа (`inflation.target_month`) для пилюли «Приведено к …». */
  adjustedMonth?: string | null;
  /** Только `menus`: текст пилюли НДС вместо названия режима — у файла подрядчику ставка из КП названа числом. */
  vatPillText?: string;
  /**
   * Только `menus`: режим показанных цифр. Текст пилюли НДС и тон пилюли приведения называют его (спека
   * tender-controls §3.1а: утверждение о видимых ценах — по показанному кадру); состояние выбора внутри меню
   * по-прежнему по `position`. Не задан — пилюли берут запрошенное положение.
   */
  shown?: ShownPricesMode;
  /** Выбранное положение: режим уже с поправкой на недоступность, ставка и ряд — действующие. */
  position: Position;
  /** `vat_options.rates` ответа; на файле подрядчику пусто. */
  rateOptions: Decimal[];
  unavailable: UnavailableModes;
  /**
   * Месяц поля «В ценах». `locked` (по умолчанию, экраны тендера) — месяц этапа ответа (`round.target_month`, на
   * файле — `header.target_month`), поле не правится; `free` («Цены работ», у раздела нет этапа) — месяц
   * приведения, который выбирает человек, поле правится, `onMonth` получает `YYYY-MM` или пустую строку.
   * `null` — поле пусто.
   */
  targetMonth: string | null;
  monthMode?: "locked" | "free";
  onMonth?: (month: string) => void;
  series: InflationSeries[];
  seriesListFailed: boolean;
  /** Название выбранного ряда из ответа: запасное, когда список рядов не загрузился. */
  selectedSeriesName?: string;
  /** Подпись цен: жирная первая часть и подпись приведения; одна строка фиксированной высоты. */
  caption: { vat: string; inflation: string };
  onVatMode: (mode: ComparisonVatMode) => void;
  onSingleRate: (rate: string) => void;
  onSeries: (id: number) => void;
  onAdjust: (adjust: boolean) => void;
}

const PILL_CLASS =
  "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border px-3 text-base font-medium whitespace-nowrap " +
  "aria-expanded:shadow-[var(--shadow-focus)]";
const PILL_PLAIN =
  "border-border-default bg-surface text-fg hover:border-border-strong aria-expanded:border-border-strong";
const PILL_ADJUSTED = "border-accent-border bg-accent-soft text-accent-text";
const PILL_REFUSED = "border-warning-border bg-warning-soft text-warning-text";
const CHEVRON_CLASS = "size-2.5 text-fg-tertiary transition-transform in-aria-expanded:rotate-180";

/**
 * Блок управления ценами экранов тендера (спека tender-controls §3.2): карточка как на странице строки
 * договора — ряд «НДС» и «Единая ставка», под ним рамка «Поправка на инфляцию» — и строка подписи цен
 * под карточкой. Недоступное видно и объясняет себя подсказкой; поле «В ценах» — месяц этапа, не
 * правится. Единая ставка, выбранная в адресе иным написанием (`20` против `20.00`), в списке
 * сопоставляется числом.
 *
 * Вариант `menus` (только страница участника) собирает те же `VatModeControls` и `InflationControls`
 * в два меню-пилюли: «НДС» и «Поправка на инфляцию»; подпись цен остаётся справа от них. Меню не шире
 * экрана без 12 px с каждой стороны (`collisionPadding`).
 */
export function PriceControls({
  variant = "inline",
  align = "start",
  captionHidden = false,
  inflationRefused = false,
  adjustedMonth = null,
  vatPillText,
  shown,
  position,
  rateOptions,
  unavailable,
  targetMonth,
  monthMode = "locked",
  onMonth,
  series,
  seriesListFailed,
  selectedSeriesName,
  caption,
  onVatMode,
  onSingleRate,
  onSeries,
  onAdjust,
}: PriceControlsProps) {
  const listed =
    position.singleRate === null
      ? undefined
      : rateOptions.find((rate) => compareDecimalStrings(rate, position.singleRate as string) === 0);
  const captionText = `${caption.vat} · ${caption.inflation}`;
  const vatControls = (
    <VatModeControls
      vatMode={position.vatMode}
      singleRate={listed ?? position.singleRate}
      rateOptions={rateOptions}
      unavailable={unavailable}
      onVatMode={onVatMode}
      onSingleRate={onSingleRate}
    />
  );
  const inflationControls = (
    <InflationControls
      series={series}
      selectedSeriesId={position.seriesId}
      selectedSeriesName={selectedSeriesName}
      listFailed={seriesListFailed}
      enabled={position.adjust}
      targetMonth={monthMode === "free" ? (targetMonth ?? "") : ""}
      lockedMonth={monthMode === "free" ? undefined : { value: targetMonth, hint: HINT_MONTH_LOCKED }}
      // Без пункта «Выберите ряд»: ряд по умолчанию — первый активный, снять его нельзя.
      allowNoSeries={false}
      onSelectSeries={(id) => {
        if (id !== null) onSeries(id);
      }}
      onToggle={onAdjust}
      onChangeMonth={(month) => onMonth?.(month)}
    />
  );
  const captionPlace =
    variant !== "menus"
      ? "h-5"
      : align === "end"
        ? // Вне потока: длинная подпись не должна расширять блок и сбрасывать пилюли под заголовок.
          "absolute top-full right-0 mt-0.5 h-5 whitespace-nowrap"
        : "ml-1.5 h-5 min-w-0 flex-1 basis-48";
  const captionLine = (
    <p
      data-testid="prices-caption"
      title={captionText}
      className={cn(align === "start" && "truncate", "text-sm leading-5 text-fg-secondary", captionPlace, captionHidden && "sr-only")}
    >
      <b className="font-medium text-fg">{caption.vat}</b> · {caption.inflation}
    </p>
  );

  if (variant === "menus") {
    const pill = shown ?? { vatMode: position.vatMode, singleRate: position.singleRate, adjusted: position.adjust };
    const pillListed =
      pill.singleRate === null
        ? undefined
        : rateOptions.find((rate) => compareDecimalStrings(rate, pill.singleRate as string) === 0);
    const vatText =
      vatPillText ??
      (pill.vatMode === "own"
        ? PILL_VAT.own
        : pill.vatMode === "single"
          ? pillVatSingle(pillListed ?? pill.singleRate)
          : PILL_VAT.net);
    const tone = inflationRefused ? "refused" : pill.adjusted ? "adjusted" : "plain";
    return (
      <div
        role="region"
        aria-label={PRICE_CONTROLS_LABEL}
        className={cn(
          "flex min-h-8 flex-wrap items-center gap-2",
          align === "end" && "relative justify-end",
          // Место под подпись, стоящую вне потока.
          align === "end" && !captionHidden && "mb-4"
        )}
      >
        <Popover>
          <PopoverTrigger className={cn(PILL_CLASS, PILL_PLAIN)} data-testid="pill-vat">
            {vatText}
            <ChevronDown className={CHEVRON_CLASS} aria-hidden="true" />
          </PopoverTrigger>
          <PopoverContent
            align="start"
            sideOffset={6}
            collisionPadding={12}
            data-testid="menu-vat"
            aria-label={PILL_VAT_LABEL}
            className="w-[min(380px,calc(100vw-24px))] gap-0 rounded-xl bg-surface p-3.5"
          >
            {vatControls}
          </PopoverContent>
        </Popover>
        <Popover>
          <PopoverTrigger
            className={cn(PILL_CLASS, tone === "adjusted" ? PILL_ADJUSTED : tone === "refused" ? PILL_REFUSED : PILL_PLAIN)}
            data-testid="pill-inflation"
            data-tone={tone}
          >
            {inflationRefused ? (
              <>
                <span className="font-normal opacity-80">{PILL_INFL_REFUSED_KEY}</span> {PILL_INFL_REFUSED}
              </>
            ) : pill.adjusted ? (
              pillInflAdjusted(adjustedMonth)
            ) : (
              <>
                {PILL_INFL_NOMINAL}
                <span className="-ml-1.5 font-normal text-fg-secondary">{PILL_INFL_NOMINAL_TAIL}</span>
              </>
            )}
            <ChevronDown className={CHEVRON_CLASS} aria-hidden="true" />
          </PopoverTrigger>
          <PopoverContent
            align="start"
            sideOffset={6}
            collisionPadding={12}
            data-testid="menu-inflation"
            aria-label={PILL_INFL_LABEL}
            className="w-[min(400px,calc(100vw-24px))] gap-0 rounded-xl bg-surface p-3.5"
          >
            {inflationControls}
          </PopoverContent>
        </Popover>
        {captionLine}
      </div>
    );
  }

  return (
    <>
      <Surface role="region" aria-label={PRICE_CONTROLS_LABEL}>
        <div className={CONTROLS_ROW_CLASS}>{vatControls}</div>
        {inflationControls}
      </Surface>
      {captionLine}
    </>
  );
}
