import { type ReactNode, useEffect, useState } from "react";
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
import { buttonVariants } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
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
  notLatestNote,
  panelHref,
  panelNote,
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
  const panelVatRaw = searchParams.get("panel_vat");
  const panelVat: "shown" | "net" | null =
    panelVatRaw === "shown" || panelVatRaw === "net" ? panelVatRaw : null;
  const panelInflation = parseId(searchParams.get("panel_inflation"));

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
        panelVat={panelVat}
        panelInflation={panelInflation}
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
        <PageHeader serif title={contractLineTitle(contract.number)} />
      </div>

      <Surface role="region" aria-label="О договоре" className="mt-6">
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Fact label="Объект">{contract.object_title}</Fact>
          <Fact label="Подрядчик">{contract.contractor_title}</Fact>
          <Fact label="Класс объекта">{contract.rate_class_title ?? NO_VALUE}</Fact>
          <Fact label="Подписан">
            <span className="font-mono tabular-nums">{formatDate(contract.signed_date)}</span>
          </Fact>
          <Fact label="Версия сметы">
            {estimate.amendment_no === null ? "Основная смета" : `ДС № ${estimate.amendment_no}`}
            <div className="text-xs text-fg-secondary">
              {`загружена ${formatDate(estimate.loaded_on)}`}
            </div>
          </Fact>
          <Fact label="Итого с НДС">
            <MoneyCell value={estimate.total_with_vat} currency="₽" />
            <div className="min-h-4 text-xs text-fg-secondary">
              {estimate.vat_rate === null ? "" : `ставка НДС ${rateText(estimate.vat_rate)}`}
            </div>
          </Fact>
        </dl>
        {/* Место пометки есть всегда: у последней сметы оно пустое, и плашка не меняет высоту. */}
        <p
          data-testid="line-estimate-not-latest"
          className="mt-3 min-h-5 text-xs text-warning-text empty:mt-0"
        >
          {estimate.latest || estimate.latest_estimate === null
            ? null
            : notLatestNote(estimate.latest_estimate)}
        </p>
      </Surface>

      {origin !== null && (
        <section
          aria-label="Откуда пришли"
          className="mt-4 grid gap-3 rounded-lg border border-border-subtle bg-surface-sunken p-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-2xs font-semibold tracking-wide text-fg-tertiary uppercase">
                {ORIGIN_LEAD}
              </p>
              <p className="mt-1 text-sm font-medium text-fg">{origin.title}</p>
              <p className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-secondary">
                <b className="font-mono font-semibold text-fg tabular-nums">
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
              </p>
            </div>
            <Link
              to={panelHref(
                {
                  tender_id: origin.tender.id,
                  round_id: origin.round.id,
                  offer_id: origin.offer_id,
                  kp_line_id: origin.kp_line_id,
                },
                panelVat,
                panelInflation
              )}
              className={buttonVariants({ variant: "outline" })}
            >
              {BACK_TO_PANEL}
            </Link>
          </div>
          <p data-testid="line-origin-note" className="min-h-5 text-xs text-fg-secondary">
            {isSameAsPanel(line, panelVat, panelInflation)
              ? NOTE_SAME_AS_PANEL
              : panelNote(
                  panelVat,
                  origin,
                  panelInflation === null
                    ? null
                    : (seriesNameOf(panelInflation) ?? `ряд № ${panelInflation}`)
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
            ownOnly={prices.own_only}
            ownOnlyHint={OWN_ONLY_HINT}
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

/** Положение страницы совпадает с положением панели (спека §3.4). */
function isSameAsPanel(
  line: ContractLine,
  panelVat: "shown" | "net" | null,
  panelInflation: number | null
): boolean {
  const { origin, prices, inflation } = line;
  if (origin === null) return false;
  const vatSame =
    panelVat === "shown"
      ? prices.vat_mode === "single" &&
        origin.kp_rate !== null &&
        prices.single_rate !== null &&
        compareDecimalStrings(origin.kp_rate, prices.single_rate) === 0
      : prices.vat_mode === "net";
  const inflationSame =
    panelInflation === null
      ? inflation === null
      : inflation !== null &&
        inflation.series_id === panelInflation &&
        origin.target_month === inflation.target_month;
  return vatSame && inflationSame;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-2xs font-semibold tracking-wide text-fg-tertiary uppercase">{label}</dt>
      <dd className="mt-1 text-sm text-fg">{children}</dd>
    </div>
  );
}

const NUM_CELL = "text-right font-mono tabular-nums";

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
            <TableHead rowSpan={2}>№</TableHead>
            <TableHead rowSpan={2}>Наименование</TableHead>
            <TableHead rowSpan={2}>Ед.</TableHead>
            <TableHead rowSpan={2} className="text-right">
              Объём
            </TableHead>
            <TableHead colSpan={3} className="text-center">
              Цена за ед., ₽
            </TableHead>
            <TableHead rowSpan={2} className="text-right">
              Сумма, ₽
            </TableHead>
          </TableRow>
          <TableRow>
            <TableHead className="text-right">материалы</TableHead>
            <TableHead className="text-right">работы</TableHead>
            <TableHead className="text-right">всего</TableHead>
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
    <TableRow data-testid={`line-row-${row.position_item_id}`} className="bg-surface-sunken font-medium">
      <TableCell className="font-mono text-fg-tertiary tabular-nums">{row.number ?? ""}</TableCell>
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
      className={cn(row.is_target && "bg-accent-soft shadow-[inset_3px_0_0_0_var(--accent-primary)]")}
    >
      <TableCell className="font-mono text-fg-tertiary tabular-nums">{row.number ?? ""}</TableCell>
      <TableCell className="whitespace-normal">{indented(depth, row.title)}</TableCell>
      <TableCell className="text-fg-secondary">{row.unit ?? ""}</TableCell>
      <TableCell className={NUM_CELL}>
        {row.quantity === null ? NO_VALUE : formatQuantity(row.quantity)}
      </TableCell>
      <TableCell className={NUM_CELL}>{formatMoney(row.unit_materials, "")}</TableCell>
      <TableCell className={NUM_CELL}>{formatMoney(row.unit_works, "")}</TableCell>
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
  panelVat,
  panelInflation,
}: {
  error: unknown;
  contractId: number;
  positionItemId: number;
  searchParams: URLSearchParams;
  panelVat: "shown" | "net" | null;
  panelInflation: number | null;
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
                  to={panelHref(returnTo, panelVat, panelInflation)}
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
    next.delete("panel_vat");
    next.delete("panel_inflation");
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
