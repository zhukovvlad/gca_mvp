import { InflationControls } from "@/components/inflation/InflationControls";
import { VatModeControls } from "@/components/vat/VatModeControls";
import { Surface } from "@/components/ui-domain/Surface";
import { CONTROLS_ROW_CLASS } from "@/components/ui-domain/controlStyles";
import { compareDecimalStrings } from "@/lib/decimal";
import type { ComparisonVatMode, Decimal, InflationSeries } from "@/types/domain";

import { HINT_MONTH_LOCKED, PRICE_CONTROLS_LABEL } from "./ourPriceCopy";
import type { Position, UnavailableModes } from "./ourPriceScreen";

export interface PriceControlsProps {
  /** Выбранное положение: режим уже с поправкой на недоступность, ставка и ряд — действующие. */
  position: Position;
  /** `vat_options.rates` ответа; на файле подрядчику пусто. */
  rateOptions: Decimal[];
  unavailable: UnavailableModes;
  /** Месяц этапа ответа (`round.target_month`, на файле — `header.target_month`); `null` — поле пусто. */
  targetMonth: string | null;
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

/**
 * Блок управления ценами экранов тендера (спека tender-controls §3.2): карточка как на странице строки
 * договора — ряд «НДС» и «Единая ставка», под ним рамка «Поправка на инфляцию» — и строка подписи цен
 * под карточкой. Недоступное видно и объясняет себя подсказкой; поле «В ценах» — месяц этапа, не
 * правится. Единая ставка, выбранная в адресе иным написанием (`20` против `20.00`), в списке
 * сопоставляется числом.
 */
export function PriceControls({
  position,
  rateOptions,
  unavailable,
  targetMonth,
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
  return (
    <>
      <Surface role="region" aria-label={PRICE_CONTROLS_LABEL}>
        <div className={CONTROLS_ROW_CLASS}>
          <VatModeControls
            vatMode={position.vatMode}
            singleRate={listed ?? position.singleRate}
            rateOptions={rateOptions}
            unavailable={unavailable}
            onVatMode={onVatMode}
            onSingleRate={onSingleRate}
          />
        </div>
        <InflationControls
          series={series}
          selectedSeriesId={position.seriesId}
          selectedSeriesName={selectedSeriesName}
          listFailed={seriesListFailed}
          enabled={position.adjust}
          targetMonth=""
          lockedMonth={{ value: targetMonth, hint: HINT_MONTH_LOCKED }}
          // Без пункта «Выберите ряд»: ряд по умолчанию — первый активный, снять его нельзя.
          allowNoSeries={false}
          onSelectSeries={(id) => {
            if (id !== null) onSeries(id);
          }}
          onToggle={onAdjust}
          onChangeMonth={() => {}}
        />
      </Surface>
      <p
        data-testid="prices-caption"
        title={captionText}
        className="h-5 truncate text-[13px] leading-5 text-fg-secondary"
      >
        <b className="font-medium text-fg">{caption.vat}</b> · {caption.inflation}
      </p>
    </>
  );
}
