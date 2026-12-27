import type { CSSProperties, ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { TableCell, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { compareDecimalStrings } from "@/lib/decimal";
import { roundDecimal } from "@/lib/format";
import { cn } from "@/lib/utils";
import type {
  Decimal,
  MoneyPair,
  SectionConfirmSubject,
  SectionKindView,
  SectionRowView,
  VolumeVerdict,
} from "@/types/domain";

import {
  absDecimal,
  formatBelow,
  formatCellPrice,
  formatMoney,
  formatQuantity,
  formatShort,
  formatSigned,
  pick,
  type VatView,
} from "./money";
import {
  ROWS_CONFIRMED_SUFFIX,
  ROWS_NEED_HISTORY,
  ROWS_NOT_COMPARED,
  ROWS_OWN_NUMBER,
  ROWS_SUM_BASIS,
  rowsContractsCaption,
  rowsParts,
  rowsPeersVolume,
  rowsPriceWarning,
  rowsVolumeWarning,
  SECTION_ADMIN_CONFIRMS,
  SECTION_BY_LINES,
  SECTION_CHANGE,
  SECTION_CHANGE_PRICE_LABEL,
  SECTION_CHANGE_VOLUME_LABEL,
  SECTION_CHECK_VOLUME,
  SECTION_CONFIRMED_NO_HISTORY,
  SECTION_IN_TOTALS_LINES,
  SECTION_SHOW_PRICE,
  SECTION_NOT_FILLED,
  SECTION_ONE_CONTRACT_CAPTION,
  SECTION_ONE_OBJECT_CAPTION,
  SECTION_OTHER_CLASS,
  SECTION_PRICE_ELSEWHERE,
  SECTION_PRICE_INSIDE,
  SECTION_REASON_LABEL,
  SECTION_REQUEST_BUTTON,
  SECTION_TOOLTIP_TITLE,
  SECTION_VOLUME_STATE_NOTE,
  TABLE_PRICE_MEDIAN,
  sectionContractLine,
  sectionContractsCaption,
  forkRange,
  sectionNotComparedCaption,
  sectionPct,
  sectionPriceUnit,
  sectionPriceWarning,
  sectionRequestLabel,
  sectionVolumeUnit,
  sectionVolumeWarning,
  unitCodeLabel,
  VOLUME_PER_SQM_REFERENCE,
  VOLUME_SAME_VOLUMES,
  volumeInKp,
} from "./ourPriceCopy";
import { isRowsSection, sectionPrice, wholeQuantity } from "./sectionModel";
import { Missing, OtherUnits, ShortSum, Track } from "./offerTableUi";
import { formatCompact, pctSign, SIGN_TEXT_CLASS } from "./verdictModel";
import { volumeDeviation } from "./volumeVerdictModel";
import { GROUP_EDGE, NUM_CELL, OPT_CELL, TITLE_CELL, TRACK_CELL } from "./offerTableModel";

const DASH = "—";

/** Вторая строка под числом: единица, медиана, число договоров. */
export const SECTION_UNIT = "block text-sm leading-[1.35] font-normal whitespace-nowrap text-fg-secondary";
const SUB_TEXT = "mt-[3px] ml-5 block text-xs leading-[1.4] font-normal whitespace-normal";

/**
 * Две полосы «ниже · дороже» вокруг оси. Ширина — доля от наибольшей суммы по корневым статьям, делит CSS:
 * деньги в JS в число не переводятся.
 */
export function TwoBar({
  testKey,
  above,
  below,
  scale,
}: {
  testKey: string;
  above: Decimal | null;
  below: Decimal | null;
  scale: Decimal | null;
}) {
  if (scale === null) return null;
  const bar = (side: "above" | "below", value: Decimal | null) =>
    value === null || compareDecimalStrings(absDecimal(value), "0") !== 1 ? null : (
      <div
        data-testid={`art-bar-${side}-${testKey}`}
        style={{ "--v": absDecimal(value), "--max": scale } as CSSProperties}
        className={cn(
          "h-full w-[min(100%,calc(var(--v)/var(--max)*100%))] rounded-[2px]",
          side === "above" ? "bg-delta-up-bar" : "bg-delta-down-bar"
        )}
      />
    );
  return (
    <div aria-hidden="true" className="flex h-[18px] w-[150px] items-center">
      <div className="flex h-2 flex-1 justify-end">{bar("below", below)}</div>
      <span className="h-4 w-px bg-border-strong" />
      <div className="flex h-2 flex-1">{bar("above", above)}</div>
    </div>
  );
}

const DIFF = {
  above: { tone: "text-delta-up", full: formatSigned },
  below: { tone: "text-delta-down", full: formatBelow },
  none: { tone: "text-fg-secondary", full: (v: Decimal) => formatMoney(v) },
};

/**
 * Ячейка «Дороже», «Ниже» или «Не сравнено»: коротко, полная сумма — во всплывающей подписи.
 * `value = null` — такой разницы нет, ячейка пустая.
 */
export function DiffCell({
  testId,
  side,
  value,
  mismatch = 0,
}: {
  testId: string;
  side: keyof typeof DIFF;
  value: Decimal | null;
  mismatch?: number;
}) {
  const magnitude = value === null ? null : absDecimal(value);
  const zero = magnitude !== null && compareDecimalStrings(magnitude, "0") === 0;
  // Ноль «дороже» и «ниже» — это «строки есть, разницы нет»: печатается. «Не сравнено» ноль не печатает.
  const empty = magnitude === null || (zero && side === "none");
  return (
    <TableCell
      data-testid={testId}
      title={value === null || zero ? undefined : DIFF[side].full(value)}
      className={cn(side === "above" ? cn(NUM_CELL, GROUP_EDGE) : OPT_CELL, DIFF[side].tone)}
    >
      {value === null || magnitude === null || empty
        ? null
        : zero
          ? "0"
        : side === "none"
          ? formatShort(value)
          : side === "above"
            ? formatShort(magnitude, { plus: true })
            : formatShort(`-${magnitude}`)}
      <OtherUnits count={mismatch} />
    </TableCell>
  );
}

/** Сумма КП строки таблицы; без суммы — «нет». */
export function SumCell({
  testId,
  pair,
  vat,
  sum = false,
}: {
  testId: string;
  pair: MoneyPair | null;
  vat: VatView;
  /** Сумма самой КП: миллиарды с двумя знаками. */
  sum?: boolean;
}) {
  const value = pick(pair, vat);
  return (
    <TableCell data-testid={testId} className={cn(NUM_CELL, "font-medium")}>
      {value === null ? <Missing /> : <ShortSum value={value} sum={sum} />}
    </TableCell>
  );
}

/** «По нашим ценам», отрезок и отклонение при оценке по объёмам: суммы сравнимых работ. */
export function VolumeCells({
  rowKey,
  verdict,
  vat,
}: {
  rowKey: string;
  verdict: VolumeVerdict | null;
  vat: VatView;
}) {
  const ours = pick(verdict?.ours ?? null, vat);
  const amount = pick(verdict?.amount ?? null, vat);
  const deviation = verdict === null ? null : volumeDeviation(verdict);
  const sign = deviation?.sign ?? 0;
  return (
    <>
      <TableCell data-testid={`art-fork-${rowKey}`} className={cn(NUM_CELL, "text-fg-secondary")}>
        {ours === null ? <Missing /> : formatCompact(ours)}
        {ours !== null && <span className={SECTION_UNIT}>{VOLUME_SAME_VOLUMES}</span>}
        {ours !== null && amount !== null && <span className={SECTION_UNIT}>{volumeInKp(formatCompact(amount))}</span>}
      </TableCell>
      <TableCell className={TRACK_CELL}>
        <Track pct={sign === 0 ? null : (verdict?.pct ?? null)} />
      </TableCell>
      <TableCell
        data-testid={`art-pct-${rowKey}`}
        data-sign={sign}
        className={cn(NUM_CELL, sign === 0 ? "text-fg-secondary" : SIGN_TEXT_CLASS[sign])}
      >
        {deviation === null ? null : deviation.text}
        {deviation?.compared != null && <span className={SECTION_UNIT}>{deviation.compared}</span>}
      </TableCell>
    </>
  );
}

/** «КП за единицу» статьи при оценке по объёмам: ₽/м² здания справочно; неположительная сумма — «нет». */
export function VolumePerSqmCell({ rowKey, perSqm, vat }: { rowKey: string; perSqm: MoneyPair | null; vat: VatView }) {
  const value = perSqm !== null && pctSign(perSqm.net) > 0 ? pick(perSqm, vat) : null;
  return (
    <TableCell data-testid={`art-persqm-${rowKey}`} className={NUM_CELL}>
      {value === null ? <Missing /> : <span title={formatMoney(value)}>{formatCellPrice(value)}</span>}
      <span className={SECTION_UNIT}>{VOLUME_PER_SQM_REFERENCE}</span>
    </TableCell>
  );
}

/** Ячейки «Дороже», «Ниже» и «Не сравнено» из итогов по строкам узла. */
function DifferenceCells({ row, vat }: { row: SectionRowView; vat: VatView }) {
  const totals = row.lines_totals;
  const above = totals?.over_lowest ?? null;
  const below = totals?.below ?? null;
  const hasAbove = above !== null && compareDecimalStrings(above.net, "0") === 1;
  const hasBelow =
    totals !== null && (totals.below_lines > 0 || (below !== null && compareDecimalStrings(below.net, "0") === -1));
  const mismatch = totals?.unit_mismatch_lines ?? 0;
  return (
    <>
      <DiffCell testId={`art-above-${row.key}`} side="above" value={hasAbove ? pick(above, vat) : null} />
      <DiffCell testId={`art-below-${row.key}`} side="below" value={hasBelow ? pick(below, vat) : null} />
      <DiffCell
        testId={`art-none-${row.key}`}
        side="none"
        value={pick(totals?.not_comparable.total ?? null, vat)}
        mismatch={mismatch}
      />
    </>
  );
}

/** Раздел не заполнен подрядчиком (шаблонные строки без цен): сумма ровно ноль, объёма нет. */
function isNotFilled(row: SectionKindView): boolean {
  return (
    !row.compared &&
    row.volume === null &&
    row.net_total !== null &&
    compareDecimalStrings(row.net_total.net, "0") === 0
  );
}

/** Подпись объёма под названием раздела; у сверенной площади — откуда она получена. */
function volumeCaption(row: SectionKindView): string | null {
  const note = SECTION_VOLUME_STATE_NOTE[row.volume_state];
  if (row.volume === null) return note;
  const volume = `${formatQuantity(row.volume)} ${sectionVolumeUnit(row.unit_label)}`;
  const [source] = row.basis;
  if (
    row.volume_state === "confirmed" &&
    row.basis.length === 1 &&
    source.thickness_mm !== null &&
    source.volume !== null
  ) {
    return `${volume} — ${formatQuantity(source.volume)} ${unitCodeLabel(source.unit_code)} ÷ ${formatQuantity(String(source.thickness_mm))} мм, сверено`;
  }
  return note === null ? volume : `${volume} — ${note}`;
}

/** Объём суммы строк под названием: из чего сложен делитель и кто его подтвердил. */
function rowsVolumeCaption(row: SectionKindView, quantity: (value: Decimal) => string): string | null {
  if (row.volume === null) return null;
  const confirmed = row.volume_state === "confirmed_by_admin";
  const missing = row.missing_volume ?? null;
  const added =
    row.price_state === "inside" &&
    row.volume_source !== "manual" &&
    row.check_volume !== null &&
    missing !== null &&
    compareDecimalStrings(missing, "0") === 1;
  const source =
    row.volume_source === "manual"
      ? ROWS_OWN_NUMBER
      : added
        ? rowsParts(quantity(row.check_volume!), quantity(missing))
        : ROWS_SUM_BASIS;
  return `${wholeQuantity(row.volume)} ${row.unit_label} — ${source}${confirmed ? ROWS_CONFIRMED_SUFFIX : ""}`;
}

/** «Проверьте объём» и «проверьте состав цены» раздела суммы строк — числами из ответа. */
function rowsWarnings(row: SectionKindView, quantity: (value: Decimal) => string) {
  const facts = row.volume_facts ?? null;
  const percent = (share: string) => `${roundDecimal(share, 0)} %`;
  const missing = row.missing_volume ?? null;
  const short = missing !== null && compareDecimalStrings(missing, "0") === 1 ? quantity(missing) : null;
  const peers = row.peers_median_volume === null ? null : quantity(row.peers_median_volume);
  return {
    volume: rowsVolumeWarning(
      row.volume_reasons,
      facts === null
        ? null
        : {
            lumpShare: percent(facts.lump_share),
            noVolumeShare: percent(facts.no_volume_share),
            otherVolume: quantity(facts.other_volume),
          }
    ),
    price: rowsPriceWarning(row.unpriced, short, peers),
    peers,
  };
}

/** Почему раздел не сравнён. У суммы строк причину называют предупреждения и колонка договоров рядом. */
function notComparedCaption(row: SectionKindView, reason: NonNullable<SectionKindView["reason"]>): string {
  if (isRowsSection(row)) {
    return reason === "unknown_vat_base" || reason === "price_none"
      ? `${SECTION_REASON_LABEL[reason]}, ${ROWS_NOT_COMPARED}`
      : ROWS_NOT_COMPARED;
  }
  return reason === "no_history" && row.volume_state === "confirmed_by_admin"
    ? `${SECTION_CONFIRMED_NO_HISTORY}, ${SECTION_IN_TOTALS_LINES}`
    : sectionNotComparedCaption(reason);
}

/** Кнопка под предупреждением; не администратору на её месте — кто подтверждает. */
function CheckAction({ label, onClick }: { label: string; onClick?: () => void }) {
  return (
    <span className="mt-[5px] mb-0.5 ml-5 block text-xs font-normal">
      {onClick === undefined ? (
        <span className="text-fg-tertiary">{SECTION_ADMIN_CONFIRMS}</span>
      ) : (
        <Button type="button" variant="outline" size="sm" className="text-xs" onClick={onClick}>
          {label}
        </Button>
      )}
    </span>
  );
}

/** «Изменить» рядом с подтверждённым администратором. */
function ChangeAction({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button
      type="button"
      variant="link"
      size="sm"
      aria-label={label}
      className="ml-1.5 h-auto p-0 align-baseline text-xs text-accent-text dark:text-accent"
      onClick={onClick}
    >
      {SECTION_CHANGE}
    </Button>
  );
}

/** Всё под названием раздела: объём, «проверьте объём», состав цены, кнопки и почему не сравнён. */
function KindNotes({ row, onConfirm }: { row: SectionKindView; onConfirm?: (subject: SectionConfirmSubject) => void }) {
  const unit = sectionVolumeUnit(row.unit_label);
  const quantity = (value: Decimal | null) => (value === null ? null : `${formatQuantity(value)} ${unit}`);
  const amount = (value: Decimal) => `${wholeQuantity(value)} ${unit}`;
  const rows = isRowsSection(row) ? rowsWarnings(row, amount) : null;
  const caption = rows === null ? volumeCaption(row) : rowsVolumeCaption(row, amount);
  if (isNotFilled(row)) return <span className={cn(SUB_TEXT, "text-fg-tertiary")}>{SECTION_NOT_FILLED}</span>;
  // Подтверждать можно, пока есть ответ модели и раздел участником оценён.
  const askVolume =
    row.volume_state === "check" && row.price_state !== "none" && !row.volume_reasons.includes("model_failed");
  const askPrice = row.price_state === "check" && row.price_place === null && row.unpriced.length > 0;
  const changeVolume =
    onConfirm !== undefined && row.volume_state === "confirmed_by_admin" && row.price_state !== "none";
  const changePrice = onConfirm !== undefined && row.price_place !== null;
  const price = onConfirm === undefined ? undefined : () => onConfirm("price");
  return (
    <>
      {caption !== null && (
        <span className={cn(SUB_TEXT, "text-fg-secondary")}>
          {caption}
          {changeVolume && <ChangeAction label={SECTION_CHANGE_VOLUME_LABEL} onClick={() => onConfirm("volume")} />}
        </span>
      )}
      {row.volume_state === "check" && (
        <span className={cn(SUB_TEXT, "text-warning-text dark:text-warning")}>
          {rows?.volume ??
            sectionVolumeWarning(quantity(row.model_volume), quantity(row.check_volume), row.volume_reasons)}
        </span>
      )}
      {askVolume && (
        <CheckAction
          label={SECTION_CHECK_VOLUME}
          onClick={onConfirm === undefined ? undefined : () => onConfirm("volume")}
        />
      )}
      {row.volume_state === "check" && rows !== null && rows.peers !== null && (
        <span className={cn(SUB_TEXT, "text-fg-tertiary")}>{rowsPeersVolume(rows.peers)}</span>
      )}
      {row.price_state === "check" && (
        <span className={cn(SUB_TEXT, "text-warning-text dark:text-warning")}>
          {row.price_place === "elsewhere"
            ? SECTION_PRICE_ELSEWHERE
            : (rows?.price ?? sectionPriceWarning(row.unpriced))}
          {changePrice && <ChangeAction label={SECTION_CHANGE_PRICE_LABEL} onClick={price!} />}
        </span>
      )}
      {askPrice && <CheckAction label={SECTION_SHOW_PRICE} onClick={price} />}
      {row.price_state === "inside" && (
        <span className={cn(SUB_TEXT, "text-fg-tertiary")}>
          {SECTION_PRICE_INSIDE}
          {changePrice && <ChangeAction label={SECTION_CHANGE_PRICE_LABEL} onClick={price!} />}
        </span>
      )}
      {!row.compared && row.reason !== null && (
        <span className={cn(SUB_TEXT, "text-fg-tertiary")}>
          {notComparedCaption(row, row.reason)}
        </span>
      )}
    </>
  );
}

/** «Наша цена» раздела: медиана (или единственная расценка); договоры — во всплывающей подсказке. */
function HistoryCell({ row, vat }: { row: SectionKindView; vat: VatView }) {
  const { history } = row;
  const median = history === null ? null : pick(history.median, vat);
  const rows = isRowsSection(row);
  if (history === null || median === null) {
    return rows && history === null ? (
      <>
        <Missing />
        <span className={cn(SECTION_UNIT, "whitespace-normal")}>{ROWS_NEED_HISTORY}</span>
      </>
    ) : (
      <Missing />
    );
  }
  const one = history.contracts.length === 1;
  return (
    <Tooltip>
      <TooltipTrigger
        data-testid={`section-history-${row.key}`}
        className="cursor-pointer rounded-sm border-0 bg-transparent p-0 text-right font-[inherit] text-inherit hover:bg-surface-hover"
      >
        {sectionPrice(median)}
        {!one && <span className={SECTION_UNIT}>{TABLE_PRICE_MEDIAN}</span>}
      </TooltipTrigger>
      <TooltipContent className="flex-col items-start gap-0.5">
        <b className="font-semibold">{SECTION_TOOLTIP_TITLE}</b>
        {history.contracts.map((contract) => {
          const rate = pick(contract.rate, vat);
          return (
            <span key={contract.contract_id}>
              {sectionContractLine(
                contract.number,
                contract.object_title,
                contract.year,
                rate === null ? DASH : sectionPrice(rate)
              )}
            </span>
          );
        })}
      </TooltipContent>
    </Tooltip>
  );
}

/** Под отрезком раздела: по скольким договорам и в какой вилке. */
function HistoryCaption({ row, vat }: { row: SectionKindView; vat: VatView }) {
  const { history } = row;
  const min = history === null ? null : pick(history.min, vat);
  const max = history === null ? null : pick(history.max, vat);
  if (history === null || min === null || max === null) return null;
  const count = history.contracts.length;
  const rows = isRowsSection(row);
  return (
    <span data-testid={`section-contracts-${row.key}`} className={cn(SECTION_UNIT, "whitespace-normal")}>
      {rows
        ? rowsContractsCaption(count, history.scope === "class" ? history.contracts[0].rate_class.title : null)
        : sectionContractsCaption(count)}
      {count > 1 && `, ${forkRange(sectionPrice(min), sectionPrice(max))}`}
      {!rows && history.scope === "other_class" && ` · ${SECTION_OTHER_CLASS}`}
    </span>
  );
}

/** Колонки «КП», «Наша цена», отрезок и разница: у остатка и статьи без вида их нет. */
function PriceCells({ row, vat, byVolume }: { row: SectionRowView; vat: VatView; byVolume: boolean }) {
  // При оценке по объёмам у всего, что не сравнено целиком, — суммы вместо цены за единицу.
  if (byVolume && (row.type !== "kind" || !row.compared)) {
    return (
      <>
        <TableCell data-testid={`art-persqm-${row.key}`} className={NUM_CELL}>
          <Missing />
        </TableCell>
        <VolumeCells rowKey={row.key} verdict={row.volume_verdict ?? null} vat={vat} />
      </>
    );
  }
  if (row.type !== "kind") {
    return (
      <>
        <TableCell data-testid={`art-persqm-${row.key}`} className={NUM_CELL} />
        <TableCell data-testid={`art-fork-${row.key}`} className={NUM_CELL} />
        <TableCell className={TRACK_CELL}>
          <Track pct={null} />
        </TableCell>
        <TableCell data-testid={`art-pct-${row.key}`} className={NUM_CELL} />
      </>
    );
  }
  const notFilled = isNotFilled(row);
  const unitPrice = pick(row.unit_price, vat);
  const { history, median_pct: pct } = row;
  const oneObject = history !== null && history.objects === 1;
  const sign = pct === null || oneObject ? 0 : pctSign(pct);
  const pctCaption =
    pct === null || history === null
      ? null
      : history.contracts.length === 1
        ? SECTION_ONE_CONTRACT_CAPTION
        : oneObject
          ? SECTION_ONE_OBJECT_CAPTION
          : null;
  return (
    <>
      <TableCell data-testid={`art-persqm-${row.key}`} className={NUM_CELL}>
        {unitPrice === null ? <Missing /> : sectionPrice(unitPrice)}
        {/* Сумма строк без цены за куб — только «нет»: деньги раздела стоят в колонках по строкам. */}
        {!notFilled && unitPrice !== null && <span className={SECTION_UNIT}>{sectionPriceUnit(row.unit_label)}</span>}
      </TableCell>
      <TableCell data-testid={`art-fork-${row.key}`} className={cn(NUM_CELL, "text-fg-secondary")}>
        <HistoryCell row={row} vat={vat} />
      </TableCell>
      <TableCell className={TRACK_CELL}>
        <Track pct={unitPrice === null ? null : pct}>
          <HistoryCaption row={row} vat={vat} />
        </Track>
      </TableCell>
      <TableCell
        data-testid={`art-pct-${row.key}`}
        data-sign={sign}
        className={cn(NUM_CELL, "font-medium", sign === 0 ? "text-fg-secondary" : SIGN_TEXT_CLASS[sign])}
      >
        {pct === null ? null : sectionPct(pct)}
        {pctCaption !== null && <span className={SECTION_UNIT}>{pctCaption}</span>}
      </TableCell>
    </>
  );
}

export interface SectionKindRowProps {
  row: SectionRowView;
  vat: VatView;
  /** Тендер с оценкой по объёмам работ. */
  byVolume?: boolean;
  /** Включён ли поток запросов главного объёма. */
  workerOn: boolean;
  open: boolean;
  onToggle: () => void;
  /** Окно проверки объёма или места цены; задаётся администратору. */
  onConfirm?: (subject: SectionConfirmSubject) => void;
  /** «Что с запросом» у статьи с задержанным или неудавшимся запросом; задаётся администратору. */
  onOpenRequest?: (requestId: number) => void;
  /** Раскрытие строками той же таблицы: у раздела — его состав и строки, у остатка и статьи — строки. */
  children: ReactNode;
}

/**
 * Строка второго уровня под корневой статьёй: раздел своего вида, остаток статьи или статья без вида.
 * Деньги, проценты и состояния — только из ответа.
 */
export function SectionKindRow({ row, vat, byVolume = false, workerOn, open, onToggle, onConfirm, onOpenRequest, children }: SectionKindRowProps) {
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <>
      <TableRow
        data-testid={`section-row-${row.key}`}
        className={cn("hover:bg-surface-hover", open && "border-transparent bg-surface-hover")}
      >
        <TableCell className={cn(TITLE_CELL, "pl-[26px] max-[1340px]:pl-[26px]")}>
          <button
            type="button"
            data-testid={`section-toggle-${row.key}`}
            aria-expanded={open}
            className="flex cursor-pointer items-start gap-1.5 text-left font-medium"
            onClick={onToggle}
          >
            <Chevron className="mt-[3px] size-3.5 shrink-0 text-fg-tertiary" aria-hidden />
            <span>
              {row.code !== null && !(row.type === "rest" && row.work_category_id === row.root_id) && <span className="mr-1 font-normal text-fg-tertiary">{row.code}</span>}
              {row.title}
            </span>
          </button>
          {row.type === "kind" ? (
            <KindNotes row={row} onConfirm={onConfirm} />
          ) : (
            <span className={cn(SUB_TEXT, "text-fg-tertiary")}>
              {row.type === "article" && row.request_status !== null
                ? sectionRequestLabel(row.request_status, workerOn)
                : SECTION_BY_LINES}
            </span>
          )}
          {row.type === "article" &&
            onOpenRequest !== undefined &&
            row.request_id !== null &&
            (row.request_status === "privacy_hold" || row.request_status === "failed") && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid={`section-request-${row.key}`}
                className="mt-1.5 ml-5"
                onClick={() => onOpenRequest(row.request_id as number)}
              >
                {SECTION_REQUEST_BUTTON}
              </Button>
            )}
        </TableCell>
        <SumCell testId={`art-sum-${row.key}`} pair={row.net_total} vat={vat} />
        <PriceCells row={row} vat={vat} byVolume={byVolume} />
        <DifferenceCells row={row} vat={vat} />
      </TableRow>
      {open && children}
    </>
  );
}
