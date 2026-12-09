import { type ReactNode, useEffect, useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { Link, useParams, useSearchParams } from "react-router-dom";

import { InflationControls } from "@/components/inflation/InflationControls";
import { VatModeControls } from "@/components/vat/VatModeControls";
import { Breadcrumbs } from "@/components/ui-domain/Breadcrumbs";
import { CONTROLS_ROW_CLASS } from "@/components/ui-domain/controlStyles";
import { EmptyState } from "@/components/ui-domain/EmptyState";
import { MoneyCell } from "@/components/ui-domain/MoneyCell";
import { PageHeader } from "@/components/ui-domain/PageHeader";
import { Skeleton } from "@/components/ui-domain/Skeleton";
import { Surface } from "@/components/ui-domain/Surface";
import { Button, buttonVariants } from "@/components/ui/button";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { compareDecimalStrings } from "@/lib/decimal";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { RecalcOverlay } from "@/pages/tenders/our-price/RecalcOverlay";
import { formatMoney, formatQuantity } from "@/pages/tenders/our-price/money";
import {
  apiErrorCode,
  apiErrorContext,
  apiErrorStatus,
  useContractLine,
  useDownloadJobFile,
  useInflationSeries,
} from "@/services/queries";
import type {
  ComparisonVatMode,
  ContractLine,
  ContractLineChapterRow,
  ContractLineItemRow,
  ContractLineParams,
  ReturnTo,
} from "@/types/domain";

import {
  BACK_TO_PANEL,
  CRUMB_LINE,
  ERROR_KP_LINE_GONE,
  ERROR_LINE_GONE_BACK,
  ERROR_LINE_GONE_LEAD,
  ERROR_LOAD_FAILED,
  ERROR_NOT_FOUND,
  ERROR_NOT_FOUND_HINT,
  NOTE_SAME_AS_PANEL,
  OPEN_WITHOUT_PANEL,
  ORIGIN_LEAD,
  OWN_ONLY_HINT,
  TO_CONTRACTS_LIST,
  TO_CONTRACT_CARD,
  contractLineTitle,
  downloadHint,
  downloadLabel,
  notLatestNote,
  panelHref,
  panelNote,
  type PanelPosition,
  pricesCaption,
  rateText,
} from "./contractLineCopy";

/** Отступ по уровню вложенности раздела, px. */
const INDENT_PX = 18;
const NO_VALUE = "—";

function parseId(raw: string | null): number | null {
  if (raw === null || !/^\d+$/.test(raw)) return null;
  return Number(raw);
}

/**
 * Страница «Строка в смете договора» (спека 2026-12-04-contract-estimate-line §3):
 * ветка строки — путь разделов и записи её раздела в порядке файла, цены считает сервер.
 *
 * Состояние — только в адресе (`vat_mode`, `single_rate`, `inflation_series_id`,
 * `target_month`, `kp_line`, `panel_vat`, `panel_inflation`); ряд до включения «Привести» —
 * состояние страницы, как на сравнении.
 *
 * **Предпосылка эффектов записи в адрес:** `useContractLine` держит прошлый ответ на время
 * запроса (`placeholderData`), поэтому `line` может описывать ПРОШЛЫЙ адрес. Эффекты,
 * пишущие разрешённые сервером месяц, ставку и режим НДС, молчат, пока `isPlaceholderData`
 * истинно: кадр прошлого адреса, записанный в новый, откатить уже нечем
 * (`docs/TECH_DEBT.md`, запись 16).
 */
export default function ContractLinePage() {
  const { contractId, positionItemId } = useParams();
  const contractIdNum = Number(contractId);
  const positionIdNum = Number(positionItemId);
  const [searchParams, setSearchParams] = useSearchParams();

  const vatMode = (searchParams.get("vat_mode") as ComparisonVatMode | null) ?? "own";
  const singleRateParam = searchParams.get("single_rate");
  const seriesIdParam = searchParams.get("inflation_series_id");
  const targetMonthParam = searchParams.get("target_month");
  const kpLineParam = parseId(searchParams.get("kp_line"));
  const panel = readPanelPosition(searchParams);

  const [selectedSeriesId, setSelectedSeriesId] = useState<number | null>(parseId(seriesIdParam));

  const params: ContractLineParams = {
    vat_mode: vatMode,
    ...(vatMode === "single" && singleRateParam ? { single_rate: singleRateParam } : {}),
    ...(seriesIdParam ? { inflation_series_id: Number(seriesIdParam) } : {}),
    ...(seriesIdParam && targetMonthParam ? { target_month: targetMonthParam } : {}),
    ...(kpLineParam !== null ? { kp_line: kpLineParam } : {}),
  };
  const lineQ = useContractLine(contractIdNum, positionIdNum, params);
  const line = lineQ.data;
  const download = useDownloadJobFile();
  const isPlaceholder = lineQ.isPlaceholderData;
  // Список рядов — и архивные: выбранным по ссылке может оказаться архивный.
  const seriesListQ = useInflationSeries(true);

  function updateVatMode(nextMode: ComparisonVatMode) {
    const next = new URLSearchParams(searchParams);
    next.set("vat_mode", nextMode);
    if (nextMode !== "single") next.delete("single_rate");
    setSearchParams(next, { replace: true });
  }

  function updateSingleRate(rate: string) {
    const next = new URLSearchParams(searchParams);
    next.set("vat_mode", "single");
    next.set("single_rate", rate);
    setSearchParams(next, { replace: true });
  }

  function toggleInflation(enabled: boolean) {
    const next = new URLSearchParams(searchParams);
    if (enabled && selectedSeriesId !== null) {
      next.set("inflation_series_id", String(selectedSeriesId));
    } else {
      next.delete("inflation_series_id");
      next.delete("target_month");
    }
    setSearchParams(next, { replace: true });
  }

  function selectSeries(id: number | null) {
    setSelectedSeriesId(id);
    const next = new URLSearchParams(searchParams);
    if (id === null) {
      // Сброс ряда выключает приведение: приводить стало нечем.
      next.delete("inflation_series_id");
      next.delete("target_month");
      setSearchParams(next, { replace: true });
      return;
    }
    // При включённом приведении смена ряда применяется сразу; месяц сохраняется.
    if (seriesIdParam) {
      next.set("inflation_series_id", String(id));
      setSearchParams(next, { replace: true });
    }
  }

  function updateTargetMonth(month: string) {
    const next = new URLSearchParams(searchParams);
    if (month) next.set("target_month", month);
    else next.delete("target_month");
    if (selectedSeriesId !== null) next.set("inflation_series_id", String(selectedSeriesId));
    setSearchParams(next, { replace: true });
  }

  // Разрешённые сервером значения пишутся в адрес — но только из ответа на ТЕКУЩИЙ адрес.
  const resolvedMonth = line?.inflation?.target_month;
  useEffect(() => {
    if (isPlaceholder || !resolvedMonth || targetMonthParam === resolvedMonth) return;
    const next = new URLSearchParams(searchParams);
    next.set("target_month", resolvedMonth);
    setSearchParams(next, { replace: true });
  }, [isPlaceholder, resolvedMonth, targetMonthParam, searchParams, setSearchParams]);

  const resolvedSingleRate = line?.prices.vat_mode === "single" ? line.prices.single_rate : null;
  useEffect(() => {
    if (isPlaceholder || !resolvedSingleRate || singleRateParam === resolvedSingleRate) return;
    const next = new URLSearchParams(searchParams);
    next.set("single_rate", resolvedSingleRate);
    setSearchParams(next, { replace: true });
  }, [isPlaceholder, resolvedSingleRate, singleRateParam, searchParams, setSearchParams]);

  // База НДС строки неизвестна: сервер ответил «как в файле» — действующий режим в адрес.
  const answeredOwnOnly = line?.prices.own_only === true && line.prices.vat_mode !== vatMode;
  useEffect(() => {
    if (isPlaceholder || !answeredOwnOnly) return;
    const next = new URLSearchParams(searchParams);
    next.set("vat_mode", "own");
    next.delete("single_rate");
    setSearchParams(next, { replace: true });
  }, [isPlaceholder, answeredOwnOnly, searchParams, setSearchParams]);

  if (lineQ.isPending) {
    return (
      <div className="container-page py-8" data-testid="line-skeleton">
        <Skeleton className="h-8 w-96" />
        <Skeleton className="mt-4 h-24 w-full" />
        <Skeleton className="mt-4 h-40 w-full" />
      </div>
    );
  }

  if (lineQ.isError || !line) {
    return (
      <LineError
        error={lineQ.error}
        contractId={contractIdNum}
        positionItemId={positionIdNum}
        searchParams={searchParams}
        panel={panel}
      />
    );
  }

  const { contract, estimate, origin, prices, inflation } = line;
  const seriesList = seriesListQ.data ?? [];
  const seriesNameOf = (id: number | null): string | undefined =>
    id === null ? undefined : seriesList.find((row) => row.id === id)?.name;

  const isKpRate =
    origin?.kp_rate != null &&
    prices.single_rate !== null &&
    compareDecimalStrings(origin.kp_rate, prices.single_rate) === 0;
  const caption = pricesCaption(
    prices,
    inflation,
    line.inflation_refusal,
    seriesNameOf(inflation?.series_id ?? null),
    isKpRate
  );

  return (
    <div className="container-page py-8">
      <Breadcrumbs
        items={[
          { label: "Договоры", to: "/contracts" },
          { label: contract.number, to: `/contracts/${contract.id}` },
          { label: CRUMB_LINE },
        ]}
      />

      <div className="mt-4">
        <PageHeader
          serif
          title={contractLineTitle(contract.number)}
          actions={
            estimate.file === null ? undefined : (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="outline"
                      aria-busy={download.isPending}
                      className={cn(
                        "cursor-pointer bg-surface dark:bg-surface",
                        download.isPending && "cursor-progress text-fg-secondary"
                      )}
                      onClick={() => {
                        // Не `disabled`: у нативно отключённой кнопки пропала бы подсказка.
                        if (download.isPending || estimate.file === null) return;
                        download.mutate({
                          jobId: estimate.file.import_job_id,
                          filename: estimate.file.filename,
                        });
                      }}
                    >
                      {download.isPending ? (
                        <Loader2 className="size-[15px] animate-spin text-fg-secondary" aria-hidden />
                      ) : (
                        <Download className="size-[15px] text-fg-secondary" aria-hidden />
                      )}
                      {downloadLabel(estimate.file.from_kp)}
                    </Button>
                  }
                />
                <TooltipContent>
                  {downloadHint(estimate.file.from_kp, estimate.file.filename)}
                </TooltipContent>
              </Tooltip>
            )
          }
        />
      </div>

      <Surface role="region" aria-label="О договоре" padding="none" className="mt-6 px-6 py-5">
        <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-[1.1fr_1.2fr_.9fr_.7fr_1fr_1.3fr]">
          <Fact label="Объект">
            <Link
              to={`/objects/${contract.object_id}`}
              className="text-accent-text hover:underline"
            >
              {contract.object_title}
            </Link>
          </Fact>
          <Fact label="Подрядчик">{contract.contractor_title}</Fact>
          <Fact label="Класс объекта">{contract.rate_class_title ?? NO_VALUE}</Fact>
          <Fact label="Подписан">
            <span className="font-mono tabular-nums">{formatDate(contract.signed_date)}</span>
          </Fact>
          <Fact label="Версия сметы">
            {estimate.amendment_no === null ? "Основная смета" : `ДС № ${estimate.amendment_no}`}
            <div className="text-xs text-fg-tertiary">
              {`загружена ${formatDate(estimate.loaded_on)}`}
            </div>
          </Fact>
          <Fact label="Итого с НДС">
            <MoneyCell
              value={estimate.total_with_vat}
              currency="₽"
              className="text-[17px] font-semibold whitespace-nowrap"
            />
            <div className="min-h-4 text-xs text-fg-tertiary">
              {estimate.vat_rate === null ? "" : `ставка НДС ${rateText(estimate.vat_rate)}`}
            </div>
          </Fact>
        </dl>
        {/* Пустая у последней сметы — скрыта, как в макете. Высота плашки от этого не прыгает:
            страница меняет только параметры цен своей строки, смета при этом та же. */}
        <p
          data-testid="line-estimate-not-latest"
          className="mt-3 text-xs text-warning-text empty:hidden"
        >
          {estimate.latest || estimate.latest_estimate === null
            ? null
            : notLatestNote(estimate.latest_estimate)}
        </p>
      </Surface>

      {origin !== null && (
        <section
          aria-label="Откуда пришли"
          className="mt-4 grid grid-cols-[1fr_auto] items-center gap-x-8 gap-y-3 rounded-xl border border-l-[3px] border-accent-border border-l-action bg-accent-soft pt-4 pr-6 pb-3.5 pl-[21px]"
        >
          <div className="min-w-0">
            <p className="text-xs text-accent-text">{ORIGIN_LEAD}</p>
            <p className="mt-0.5 font-serif text-[25px] leading-[1.2] font-medium tracking-[-0.01em]">
              {origin.title}
            </p>
            <p className="mt-1 flex flex-wrap items-baseline gap-x-3.5 gap-y-0.5 text-[13px] text-accent-text">
              <b className="font-mono text-[15px] font-semibold text-fg tabular-nums">
                {formatMoney(origin.price)}
                {origin.unit ? ` / ${origin.unit}` : ""}
              </b>
              {origin.contractor_title !== null && <span>{origin.contractor_title}</span>}
              <span>
                {origin.tender.tender_number
                  ? `Тендер № ${origin.tender.tender_number} «${origin.tender.title}»`
                  : `Тендер «${origin.tender.title}»`}
                {`, этап ${origin.round.stage_no}`}
              </span>
              <Link
                to={`/objects/${origin.tender.object.id}`}
                className="text-accent-text underline underline-offset-2 hover:text-fg"
              >
                {origin.tender.object.title}
              </Link>
            </p>
          </div>
          <div className="self-start">
            <Link
              to={panelHref(
                {
                  tender_id: origin.tender.id,
                  round_id: origin.round.id,
                  offer_id: origin.offer_id,
                  kp_line_id: origin.kp_line_id,
                },
                panel
              )}
              // Фон — `surface`, как `.btn` макета: у `outline` фон страницы, и на зелёной
              // полосе светлой темы кнопка терялась.
              className={cn(buttonVariants({ variant: "outline" }), "bg-surface dark:bg-surface")}
            >
              {BACK_TO_PANEL}
            </Link>
          </div>
          <p
            data-testid="line-origin-note"
            className="col-span-full min-h-[21px] truncate border-t border-accent-border pt-2.5 text-[12.5px] text-fg-secondary"
          >
            {isSameAsPanel(line, panel)
              ? NOTE_SAME_AS_PANEL
              : panelNote(
                  panel.vat,
                  origin,
                  panel.inflation === null
                    ? null
                    : (seriesNameOf(panel.inflation) ?? `ряд № ${panel.inflation}`),
                  panel.rate
                )}
          </p>
        </section>
      )}

      <Surface role="region" aria-label="Параметры цен" className="mt-4">
        <div className={CONTROLS_ROW_CLASS}>
          <VatModeControls
            vatMode={vatMode}
            singleRate={singleRateParam ?? prices.single_rate}
            rateOptions={prices.rate_options}
            unavailable={
              prices.own_only ? { single: OWN_ONLY_HINT, net: OWN_ONLY_HINT } : undefined
            }
            onVatMode={updateVatMode}
            onSingleRate={updateSingleRate}
          />
        </div>
        <InflationControls
          series={seriesList}
          selectedSeriesId={selectedSeriesId}
          selectedSeriesName={inflation?.series_name}
          listFailed={seriesListQ.isError}
          enabled={Boolean(seriesIdParam)}
          targetMonth={targetMonthParam ?? ""}
          onSelectSeries={selectSeries}
          onToggle={toggleInflation}
          onChangeMonth={updateTargetMonth}
        />
      </Surface>

      <RecalcOverlay active={isPlaceholder} label="Пересчитываем цены…">
        <p
          data-testid="line-prices-caption"
          title={caption}
          className="mt-4 h-5 truncate text-xs text-fg-secondary"
        >
          {caption}
        </p>
        <LineTable path={line.path} rows={line.rows} />
      </RecalcOverlay>
    </div>
  );
}

const PANEL_RATE_RE = /^\d+(\.\d+)?$/;

/**
 * Положение панели из `panel_*` адреса (спека tender-controls §3.5): `panel_vat` — `own` / `single` / `net`
 * (старое `shown` — это `own`), `panel_rate` — единая ставка адреса панели, `panel_series` — выбранный ряд
 * (у старой ссылки без него — ряд из `panel_inflation`), `panel_inflation` — ряд при «Привести».
 */
function readPanelPosition(searchParams: URLSearchParams): PanelPosition {
  const vatRaw = searchParams.get("panel_vat");
  const vat: PanelPosition["vat"] =
    vatRaw === "shown" || vatRaw === "own" ? "own" : vatRaw === "single" || vatRaw === "net" ? vatRaw : null;
  const rateRaw = searchParams.get("panel_rate");
  const inflation = parseId(searchParams.get("panel_inflation"));
  return {
    vat,
    rate: rateRaw !== null && PANEL_RATE_RE.test(rateRaw) ? rateRaw : null,
    series: parseId(searchParams.get("panel_series")) ?? inflation,
    inflation,
  };
}

/**
 * Положение страницы совпадает с положением панели (спека §3.4, tender-controls §3.5): `own` — страница в
 * `single` со ставкой КП, `single` — страница в `single` с той же ставкой, иначе — «Без НДС»; ряд и месяц
 * те же. Ставки сравниваются числом: `20` и `20.00` — одна ставка.
 */
function isSameAsPanel(line: ContractLine, panel: PanelPosition): boolean {
  const { origin, prices, inflation } = line;
  if (origin === null) return false;
  const sameRate = (rate: string | null) =>
    prices.vat_mode === "single" &&
    rate !== null &&
    prices.single_rate !== null &&
    compareDecimalStrings(rate, prices.single_rate) === 0;
  const vatSame =
    panel.vat === "own"
      ? sameRate(origin.kp_rate)
      : panel.vat === "single"
        ? sameRate(panel.rate)
        : prices.vat_mode === "net";
  const inflationSame =
    panel.inflation === null
      ? inflation === null
      : inflation !== null &&
        inflation.series_id === panel.inflation &&
        origin.target_month === inflation.target_month;
  return vatSame && inflationSame;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-fg-secondary">{label}</dt>
      <dd className="mt-0.5 text-sm text-fg">{children}</dd>
    </div>
  );
}

const NUM_CELL = "text-right font-mono tabular-nums";
/** Заголовок по макету: 12px, отступы 8px; у `TableHead` своя высота `h-10`, она снята. */
const TH = "h-auto py-2 text-xs font-medium text-fg-secondary";

/**
 * Таблица ветки: строки пути (разделы сверху вниз) и записи раздела строки. Колонки —
 * фиксированной ширины: длина цифр не двигает раскладку (спека §3.3).
 */
function LineTable({
  path,
  rows,
}: {
  path: ContractLineChapterRow[];
  rows: Array<ContractLineChapterRow | ContractLineItemRow>;
}) {
  return (
    <Surface padding="none" className="mt-2 overflow-hidden" data-testid="line-table">
      <Table className="min-w-[980px] table-fixed">
        <colgroup>
          <col data-fixed className="w-16" />
          <col />
          <col data-fixed className="w-24" />
          <col data-fixed className="w-28" />
          <col data-fixed className="w-32" />
          <col data-fixed className="w-32" />
          <col data-fixed className="w-32" />
          <col data-fixed className="w-40" />
        </colgroup>
        <TableHeader>
          <TableRow>
            <TableHead rowSpan={2} className={cn(TH, "pb-1 align-bottom")}>
              №
            </TableHead>
            <TableHead rowSpan={2} className={cn(TH, "pb-1 align-bottom")}>
              Наименование
            </TableHead>
            <TableHead rowSpan={2} className={cn(TH, "pb-1 align-bottom")}>
              Ед.
            </TableHead>
            <TableHead rowSpan={2} className={cn(TH, "pb-1 text-right align-bottom")}>
              Объём
            </TableHead>
            <TableHead colSpan={3} className={cn(TH, "border-b border-border-subtle pb-1 text-center")}>
              Цена за ед., ₽
            </TableHead>
            <TableHead rowSpan={2} className={cn(TH, "pb-1 text-right align-bottom")}>
              Сумма, ₽
            </TableHead>
          </TableRow>
          <TableRow>
            <TableHead className={cn(TH, "pt-1 text-right font-normal")}>материалы</TableHead>
            <TableHead className={cn(TH, "pt-1 text-right font-normal")}>работы</TableHead>
            <TableHead className={cn(TH, "pt-1 text-right font-normal")}>всего</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {path.map((chapter, depth) => (
            <ChapterLine key={chapter.position_item_id} row={chapter} depth={depth} />
          ))}
          {rows.map((row) =>
            row.kind === "chapter" ? (
              <ChapterLine key={row.position_item_id} row={row} depth={path.length} />
            ) : (
              <ItemLine key={row.position_item_id} row={row} depth={path.length} />
            )
          )}
        </TableBody>
      </Table>
    </Surface>
  );
}

function indented(depth: number, children: ReactNode) {
  return (
    <div data-indent={depth} style={{ paddingLeft: depth * INDENT_PX }} className="min-w-0">
      {children}
    </div>
  );
}

function ChapterLine({ row, depth }: { row: ContractLineChapterRow; depth: number }) {
  return (
    <TableRow data-testid={`line-row-${row.position_item_id}`} className="bg-section-header font-medium">
      <TableCell className="font-mono text-xs font-medium text-fg-secondary tabular-nums">
        {row.number ?? ""}
      </TableCell>
      <TableCell className="whitespace-normal">{indented(depth, row.title)}</TableCell>
      <TableCell />
      <TableCell />
      <TableCell />
      <TableCell />
      <TableCell />
      <TableCell className={NUM_CELL}>{formatMoney(row.total, "")}</TableCell>
    </TableRow>
  );
}

function ItemLine({ row, depth }: { row: ContractLineItemRow; depth: number }) {
  return (
    <TableRow
      data-testid={`line-row-${row.position_item_id}`}
      data-target={row.is_target ? "true" : undefined}
      aria-current={row.is_target ? "true" : undefined}
      className={cn(row.is_target && "bg-accent-soft shadow-[inset_3px_0_0_0_var(--action-primary)]")}
    >
      <TableCell className="font-mono text-xs text-fg-tertiary tabular-nums">
        {row.number ?? ""}
      </TableCell>
      <TableCell className={cn("whitespace-normal", row.is_target && "font-medium")}>
        {indented(depth, row.title)}
      </TableCell>
      <TableCell className="text-xs text-fg-secondary">{row.unit ?? ""}</TableCell>
      <TableCell className={NUM_CELL}>
        {row.quantity === null ? NO_VALUE : formatQuantity(row.quantity)}
      </TableCell>
      <TableCell className={cn(NUM_CELL, "text-fg-secondary")}>
        {formatMoney(row.unit_materials, "")}
      </TableCell>
      <TableCell className={cn(NUM_CELL, "text-fg-secondary")}>
        {formatMoney(row.unit_works, "")}
      </TableCell>
      <TableCell className={NUM_CELL}>{formatMoney(row.unit_total, "")}</TableCell>
      <TableCell className={NUM_CELL}>{formatMoney(row.total, "")}</TableCell>
    </TableRow>
  );
}

/**
 * Ошибки первого открытия (спека §3.5). Ответа об успехе здесь нет: ссылка могла быть
 * открыта уже после замены сметы, поэтому «Вернуться к панели» собирается из `return_to`
 * ошибки и `panel_*` адреса.
 */
function LineError({
  error,
  contractId,
  positionItemId,
  searchParams,
  panel,
}: {
  error: unknown;
  contractId: number;
  positionItemId: number;
  searchParams: URLSearchParams;
  panel: PanelPosition;
}) {
  const code = apiErrorCode(error);
  const cardLink = (
    <Link to={`/contracts/${contractId}`} className={buttonVariants({ variant: "outline" })}>
      {TO_CONTRACT_CARD}
    </Link>
  );

  if (code === "line_not_found") {
    const returnTo = apiErrorContext<{ return_to?: ReturnTo }>(error)?.return_to;
    return (
      <div className="container-page py-8">
        <EmptyState
          title={ERROR_LINE_GONE_LEAD}
          description={returnTo ? ERROR_LINE_GONE_BACK : undefined}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              {returnTo && (
                <Link
                  to={panelHref(returnTo, panel)}
                  className={buttonVariants({ variant: "default" })}
                >
                  {BACK_TO_PANEL}
                </Link>
              )}
              {cardLink}
            </div>
          }
        />
      </div>
    );
  }

  if (code === "kp_line_not_found") {
    const next = new URLSearchParams(searchParams);
    next.delete("kp_line");
    for (const key of ["panel_vat", "panel_rate", "panel_series", "panel_inflation"]) next.delete(key);
    const query = next.toString();
    return (
      <div className="container-page py-8">
        <EmptyState
          title={ERROR_KP_LINE_GONE}
          action={
            <Link
              to={`/contracts/${contractId}/lines/${positionItemId}${query ? `?${query}` : ""}`}
              className={buttonVariants({ variant: "default" })}
            >
              {OPEN_WITHOUT_PANEL}
            </Link>
          }
        />
      </div>
    );
  }

  const notFound = apiErrorStatus(error) === 404;
  return (
    <div className="container-page py-8">
      <EmptyState
        title={notFound ? ERROR_NOT_FOUND : ERROR_LOAD_FAILED}
        description={notFound ? ERROR_NOT_FOUND_HINT : undefined}
        action={
          <Link to="/contracts" className={buttonVariants({ variant: "outline" })}>
            {TO_CONTRACTS_LIST}
          </Link>
        }
      />
    </div>
  );
}
