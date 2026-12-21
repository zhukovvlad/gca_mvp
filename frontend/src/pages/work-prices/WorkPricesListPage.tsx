import { useEffect, useMemo, useRef, useState } from "react";

import { isInflationRefusal } from "@/components/inflation/refusalCodes";
import { PageHeader } from "@/components/ui-domain/PageHeader";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { usePriceDisplayUrl } from "@/hooks/usePriceDisplayUrl";
import { useDebounce } from "@/lib/useDebounce";
import { WORK_PRICES_ROUTE } from "@/lib/pageWidth";
import { parseId } from "@/lib/urlParams";
import { apiErrorCode, apiErrorDetail, useUnits, useWorkPricesList } from "@/services/queries";
import type { WorkPricesListParams } from "@/types/domain";
import { PriceControls, type ShownPricesMode } from "@/pages/tenders/our-price/PriceControls";
import { RecalcOverlay } from "@/pages/tenders/our-price/RecalcOverlay";

import { FamilyFilters } from "./FamilyFilters";
import { FamilyRow } from "./FamilyRow";
import { DEFAULT_DIR, DEFAULT_SORT, type ListSort, parseDir, parseSort, type SortDir } from "./listSelection";
import { SortHead } from "./SortHead";
import { count } from "./workPriceFormat";
import {
  CAPTION_NO_INFLATION,
  CAPTION_UNAVAILABLE_INFLATION,
  CAPTION_UNAVAILABLE_VAT,
  COL_AROUND,
  COL_AROUND_SCALE,
  COL_CONTRACTS,
  COL_FAMILY,
  COL_LINES,
  COL_PERIOD,
  COL_PRICE,
  COL_UNIT,
  EMPTY_LIST,
  familiesCount,
  LIST_ERROR_FALLBACK,
  LIST_ERROR_TITLE,
  LIST_FOOT_LEGEND,
  PAGE_SUBTITLE,
  PAGE_TITLE,
  RECALC_LABEL,
  SHOW_MORE,
  shownOf,
} from "./workPricesCopy";
import { WorkPricesSummary } from "./WorkPricesSummary";

const KEY_CATEGORY = "category";
const KEY_UNIT = "unit";
const KEY_SORT = "sort";
const KEY_DIR = "dir";
const KEY_WORK_TYPES = "work_types";
const KEY_Q = "q";
/** Пауза набора перед запросом поиска (спека work-prices §8.3). */
const SEARCH_DEBOUNCE_MS = 300;
/** Поиск короче двух знаков сервер отвергает (`search_query_invalid`): такой запрос не уходит. */
const MIN_QUERY = 2;
/** Строк списка на экран: остальные открываются кнопкой «Показать ещё». */
const PAGE_SIZE = 100;
/** Ячейка заголовка столбца списка. */
const HEAD = "px-3.5 pt-3 text-xs text-fg-secondary";
const WORK_TYPES_RE = /^(\d+|none)(,(\d+|none))*$/;
const UNIT_RE = /^(\d+|other)$/;

/** Слова запроса для подсветки: те же, по которым ищет сервер, — через пробел. */
function wordsOf(q: string): string[] {
  return q.split(/\s+/).filter(Boolean);
}

/**
 * Раздел «Цены работ»: список семей работ с обычной ценой по видам договоров (спека work-prices §8,
 * дизайн §6.1, §6.2). НДС, приведение, фильтры, порядок и поиск живут в адресе: перезагрузка
 * восстанавливает выбор, выборку можно отправить ссылкой. Деньги считает сервер.
 */
export default function WorkPricesListPage() {
  const display = usePriceDisplayUrl();
  const { searchParams } = display;

  const category = parseId(searchParams.get(KEY_CATEGORY));
  const rawUnit = searchParams.get(KEY_UNIT);
  const unit = rawUnit !== null && UNIT_RE.test(rawUnit) ? rawUnit : null;
  const sort = parseSort(searchParams.get(KEY_SORT));
  const dir = parseDir(searchParams.get(KEY_DIR));
  const rawTypes = searchParams.get(KEY_WORK_TYPES);
  const workTypes = rawTypes !== null && WORK_TYPES_RE.test(rawTypes) ? rawTypes : null;
  const urlQ = searchParams.get(KEY_Q) ?? "";

  // Поиск: поле хранит набранное, в адрес и в запрос уходит значение с паузой набора. `written` — то, что
  // страница сама записала в адрес: расхождение с адресом значит, что его сменили снаружи (назад/вперёд).
  const [search, setSearch] = useState(urlQ);
  const written = useRef(urlQ);
  const debounced = useDebounce(search, SEARCH_DEBOUNCE_MS);
  const { setSearchParams } = display;
  useEffect(() => {
    if (urlQ === written.current) return;
    written.current = urlQ;
    setSearch(urlQ);
  }, [urlQ]);
  useEffect(() => {
    const wanted = debounced.trim();
    if (wanted === written.current) return;
    written.current = wanted;
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (wanted === "") next.delete(KEY_Q);
        else next.set(KEY_Q, wanted);
        return next;
      },
      { replace: true }
    );
  }, [debounced, setSearchParams]);

  const q = urlQ.length >= MIN_QUERY ? urlQ : "";

  function setParam(key: string, value: string | null) {
    const next = new URLSearchParams(searchParams);
    if (value === null) next.delete(key);
    else next.set(key, value);
    display.setSearchParams(next, { replace: true });
  }

  const params: WorkPricesListParams = {
    ...display.request,
    sort,
    dir,
    ...(q !== "" ? { q } : {}),
    ...(category !== null ? { category_id: category } : {}),
    ...(unit !== null ? { unit_id: unit } : {}),
    ...(workTypes !== null ? { work_types: workTypes } : {}),
  };
  const listQ = useWorkPricesList(params, !display.pending);
  const unitsQ = useUnits();
  const data = listQ.data?.response;
  // Режим цифр, которые сейчас на экране: пока идёт новый запрос, пилюли называют показанный кадр.
  const shown: ShownPricesMode | undefined =
    listQ.data === undefined
      ? undefined
      : {
          vatMode: listQ.data.vatMode,
          singleRate: listQ.data.response.single_rate,
          adjusted: listQ.data.response.inflation !== null,
        };

  const refusal = isInflationRefusal(apiErrorCode(listQ.error));
  const recalculating = data !== undefined && (listQ.isPlaceholderData || display.pending);

  const typeOrder = useMemo(
    () => data?.summary.contracts_by_type.map((type) => type.work_type_id) ?? [],
    [data]
  );
  const unitSymbols = useMemo(
    () => new Map((unitsQ.data ?? []).map((u) => [u.id, u.symbol])),
    [unitsQ.data]
  );
  const categoryTitles = useMemo(
    () => new Map((data?.categories ?? []).map((c) => [c.category_id, c.title])),
    [data]
  );

  // Новая выборка начинает с первой страницы: число показанных строк помнит, для какой выборки оно набрано.
  const selectionKey = JSON.stringify(params);
  const [paging, setPaging] = useState({ key: selectionKey, visible: PAGE_SIZE });
  const visible = paging.key === selectionKey ? paging.visible : PAGE_SIZE;

  const words = wordsOf(q);
  const rows = data?.families ?? [];
  const shownRows = rows.slice(0, visible);

  /** Порядок столбца пишется в адрес; порядок по умолчанию (больше строк сверху) ключей не оставляет. */
  function setSort(key: ListSort, direction: SortDir) {
    const next = new URLSearchParams(searchParams);
    if (key === DEFAULT_SORT && direction === DEFAULT_DIR) {
      next.delete(KEY_SORT);
      next.delete(KEY_DIR);
    } else {
      next.set(KEY_SORT, key);
      next.set(KEY_DIR, direction);
    }
    display.setSearchParams(next, { replace: true });
  }

  /** Адрес карточки: показ едет как есть, ставка — та, что применена в списке; `q` — только у найденной по строке. */
  function cardHref(familyId: number, matchKind: "line" | "family" | null): string {
    const next = display.carry(new URLSearchParams(), data?.single_rate ?? null);
    if (workTypes !== null) next.set(KEY_WORK_TYPES, workTypes);
    if (matchKind === "line" && q !== "") next.set(KEY_Q, q);
    const query = next.toString();
    return `${WORK_PRICES_ROUTE}/${familyId}${query === "" ? "" : `?${query}`}`;
  }

  const caption = data
    ? { vat: data.caption.vat, inflation: data.caption.inflation ?? CAPTION_NO_INFLATION }
    : { vat: CAPTION_UNAVAILABLE_VAT, inflation: CAPTION_UNAVAILABLE_INFLATION };
  const controlsReady = data !== undefined || listQ.isError;

  return (
    <div className="container-wide flex flex-col gap-4 py-8">
      <PageHeader title={PAGE_TITLE} subtitle={PAGE_SUBTITLE} serif />

      {controlsReady ? (
        <PriceControls
          variant="menus"
          monthMode="free"
          inflationRefused={refusal}
          adjustedMonth={data?.inflation?.target_month ?? null}
          shown={shown}
          position={{
            ...display.position,
            singleRate: display.position.singleRate ?? data?.single_rate ?? null,
          }}
          rateOptions={data?.rate_options ?? []}
          unavailable={{}}
          targetMonth={display.targetMonth ?? data?.target_month ?? null}
          onMonth={display.setTargetMonth}
          series={display.series.list}
          seriesListFailed={display.series.failed}
          selectedSeriesName={data?.inflation?.series_name}
          caption={caption}
          onVatMode={display.setVatMode}
          onSingleRate={display.setSingleRate}
          onSeries={display.setSeries}
          onAdjust={display.setAdjust}
        />
      ) : (
        <Skeleton data-testid="controls-skeleton" className="h-8 w-full max-w-md" />
      )}

      {listQ.isError && (
        <Alert variant="destructive" data-testid="list-error">
          <AlertTitle>{LIST_ERROR_TITLE}</AlertTitle>
          <AlertDescription>{apiErrorDetail(listQ.error) ?? LIST_ERROR_FALLBACK}</AlertDescription>
        </Alert>
      )}

      {data === undefined && !listQ.isError && (
        <div data-testid="list-skeleton" className="flex flex-col gap-4" aria-busy="true">
          <Skeleton className="h-36 w-full rounded-xl" />
          <Skeleton className="h-10 w-full" />
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      )}

      {data !== undefined && (
        <RecalcOverlay active={recalculating} label={RECALC_LABEL}>
          <div className="flex flex-col gap-4">
            <WorkPricesSummary summary={data.summary} />
            <FamilyFilters
              search={search}
              onSearch={setSearch}
              categories={data.categories}
              category={category}
              onCategory={(id) => setParam(KEY_CATEGORY, id === null ? null : String(id))}
              units={data.units}
              unit={unit}
              onUnit={(value) => setParam(KEY_UNIT, value)}
            />
            <section className="rounded-lg border border-border-subtle bg-surface">
              <Table className="text-[13px]">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <SortHead sortKey="title" active={sort} dir={dir} onSort={setSort} className={HEAD}>
                      {COL_FAMILY}
                    </SortHead>
                    <TableHead className={HEAD}>{COL_UNIT}</TableHead>
                    <SortHead sortKey="contracts" active={sort} dir={dir} onSort={setSort} className={`${HEAD} text-right`}>
                      {COL_CONTRACTS}
                    </SortHead>
                    <SortHead sortKey="lines" active={sort} dir={dir} onSort={setSort} className={`${HEAD} text-right`}>
                      {COL_LINES}
                    </SortHead>
                    <SortHead sortKey="usual" active={sort} dir={dir} onSort={setSort} className={`${HEAD} text-right`}>
                      {COL_PRICE}
                    </SortHead>
                    <SortHead sortKey="spread" active={sort} dir={dir} onSort={setSort} className={HEAD}>
                      {COL_AROUND} <span className="text-fg-tertiary">{COL_AROUND_SCALE}</span>
                    </SortHead>
                    <SortHead sortKey="period" active={sort} dir={dir} onSort={setSort} className={HEAD}>
                      {COL_PERIOD}
                    </SortHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shownRows.map((row) => (
                    <FamilyRow
                      key={row.family_id}
                      row={row}
                      unitSymbol={row.unit_id === null ? null : (unitSymbols.get(row.unit_id) ?? null)}
                      categoryTitle={categoryNote(row.category_id, categoryTitles)}
                      typeOrder={typeOrder}
                      words={words}
                      to={cardHref(row.family_id, row.match?.kind ?? null)}
                    />
                  ))}
                </TableBody>
              </Table>
              <div className="flex flex-col gap-2 border-t border-border-subtle px-6 py-3.5 text-[13px] text-fg-secondary">
                <span data-testid="list-foot">
                  {rows.length === 0
                    ? EMPTY_LIST
                    : rows.length > shownRows.length
                      ? shownOf(shownRows.length, rows.length)
                      : familiesCount(rows.length)}{" "}
                  {LIST_FOOT_LEGEND}
                </span>
                {rows.length > shownRows.length && (
                  <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => setPaging({ key: selectionKey, visible: visible + PAGE_SIZE })}>
                    {SHOW_MORE} {count(Math.min(PAGE_SIZE, rows.length - shownRows.length))}
                  </Button>
                )}
              </div>
            </section>
          </div>
        </RecalcOverlay>
      )}
    </div>
  );
}

/** Категорию называют под семьёй, когда она не «Работа» (макет: «Затраты и услуги», «Инженерная система»). */
function categoryNote(categoryId: number | null, titles: Map<number | null, string>): string | null {
  const title = categoryId === null ? undefined : titles.get(categoryId);
  return title !== undefined && title !== "Работа" ? title : null;
}
