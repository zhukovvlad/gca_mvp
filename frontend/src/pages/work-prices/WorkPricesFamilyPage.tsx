import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";

import { isInflationRefusal } from "@/components/inflation/refusalCodes";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCurrentUser } from "@/hooks/useAuth";
import { WORK_PRICES_ROUTE } from "@/lib/pageWidth";
import { parseId } from "@/lib/urlParams";
import { cn } from "@/lib/utils";
import { InflationRefusalSection } from "@/pages/tenders/our-price/InflationRefusalSection";
import { PriceControls, type ShownPricesMode } from "@/pages/tenders/our-price/PriceControls";
import { RecalcOverlay } from "@/pages/tenders/our-price/RecalcOverlay";
import { workPricesApi } from "@/services/api/domain";
import { apiErrorCode, apiErrorDetail, apiErrorStatus } from "@/services/queries";
import { qk } from "@/services/queryKeys";
import type { WorkPriceCloudPoint } from "@/types/domain";

import { CompositionTab } from "./CompositionTab";
import { ContractsTab } from "./ContractsTab";
import { ExcludedLines } from "./ExcludedLines";
import { FamilyHead } from "./FamilyHead";
import { SEG_GROUP, Segment } from "./FamilyFilters";
import { activeFilterNote } from "./filterNote";
import { PricePlate } from "./PricePlate";
import { useSessionChanges } from "./sessionState";
import type { VariantSort } from "./variantModel";
import { CardFilterBar } from "./TypeFilter";
import {
  type CardTab,
  KEY_PERIOD_FROM,
  KEY_PERIOD_TO,
  KEY_Q,
  KEY_RATE_CLASS,
  KEY_TAB,
  KEY_VALUES,
  KEY_WORK_TYPES,
  KEY_ZONE,
  TAB_COMPOSITION_KEY,
  TAB_CONTRACTS_KEY,
  useExpansion,
  useWorkPricesCard,
} from "./useWorkPricesCard";
import {
  BACK_TO_LIST,
  CAPTION_NO_INFLATION,
  CAPTION_UNAVAILABLE_INFLATION,
  CAPTION_UNAVAILABLE_VAT,
  CARD_ERROR_FALLBACK,
  CARD_ERROR_TITLE,
  CLEAR_QUERY,
  contractsTabNote,
  FAMILY_EMPTY,
  FAMILY_NOT_FOUND_TEXT,
  FAMILY_NOT_FOUND_TITLE,
  NO_DATA,
  NO_DATA_STRICT,
  noRowsForQuery,
  RECALC_CARD,
  SORT_CHEAPER,
  SORT_CONTRACTS,
  SORT_VARIANTS_LABEL,
  TAB_COMPOSITION,
  TAB_CONTRACTS,
  TABS_LABEL,
  variantsAndContexts,
} from "./workPricesCopy";

const TAB_TRIGGER = cn(
  "relative h-auto min-w-0 flex-1 basis-0 whitespace-normal sm:min-w-[220px] sm:flex-none sm:basis-auto flex-col items-start gap-0.5 rounded-t-xl rounded-b-none border border-b-0 border-border-default px-5 py-3 text-left",
  "bg-[var(--tab-idle)] text-fg-secondary hover:bg-[var(--tab-hover)] hover:text-fg",
  "data-active:-mb-px data-active:bg-surface data-active:pt-[15px] data-active:pb-[13px] data-active:text-fg",
  "group-data-[variant=default]/tabs-list:data-active:shadow-[inset_0_3px_0_var(--work-type-1)] dark:data-active:border-border-default dark:data-active:bg-surface",
  "after:hidden"
);

function TabLabel({ title, note }: { title: string; note: string }) {
  return (
    <>
      <span className="text-base font-semibold tracking-[-0.005em]">{title}</span>
      <span className="text-xs font-normal text-fg-secondary">{note}</span>
    </>
  );
}

/**
 * Карточка семьи «Цен работ» (чтение): плита цен по видам, облако точек, вкладки «Состав семьи» и «Договоры»,
 * раскрытия в три ступени. НДС, приведение, фильтры состава и вкладка живут в адресе; деньги считает сервер.
 * Части страницы согласуются по версии пула данных (см. `useWorkPricesCard`).
 */
export default function WorkPricesFamilyPage() {
  const params = useParams();
  const familyId = parseId(params.familyId ?? null);
  const { display, selection, tab, params: query, cardQ, guard, recalculating, setKeys } = useWorkPricesCard(familyId);
  const expansion = useExpansion();
  const queryClient = useQueryClient();
  const { data: currentUser } = useCurrentUser();
  const [sort, setSort] = useState<VariantSort>("contracts");
  const session = useSessionChanges(familyId);
  const [reveal, setReveal] = useState<{ contextId: number; n: number } | null>(null);

  const data = cardQ.data?.response;
  const shown: ShownPricesMode | undefined =
    cardQ.data === undefined
      ? undefined
      : {
          vatMode: cardQ.data.vatMode,
          singleRate: cardQ.data.response.single_rate,
          adjusted: cardQ.data.response.inflation !== null,
        };
  const code = apiErrorCode(cardQ.error);
  const refusal = isInflationRefusal(code);
  const notFound = familyId === null || (apiErrorStatus(cardQ.error) === 404 && code === "family_not_found");
  const failed = cardQ.isError && !refusal && !notFound;
  const controlsReady = data !== undefined || (cardQ.isError && !notFound);

  // Цвета видов — по порядку справочника среди видов, у которых в семье есть договоры (как в списке).
  const typeOrder = data?.filters.work_types.filter((option) => option.count > 0).map((option) => option.key) ?? [];
  const listHref = `${WORK_PRICES_ROUTE}${(() => {
    const next = display.carry(new URLSearchParams(), data?.single_rate ?? null);
    const text = next.toString();
    return text === "" ? "" : `?${text}`;
  })()}`;

  if (notFound) {
    return (
      <div className="container-wide flex flex-col gap-4 py-8">
        <Alert data-testid="family-not-found">
          <AlertTitle>{FAMILY_NOT_FOUND_TITLE}</AlertTitle>
          <AlertDescription>{FAMILY_NOT_FOUND_TEXT}</AlertDescription>
        </Alert>
        <Link to={WORK_PRICES_ROUTE} className="text-sm text-accent-text underline underline-offset-[3px] dark:text-accent">
          {BACK_TO_LIST}
        </Link>
      </div>
    );
  }

  const caption = data
    ? { vat: data.caption.vat, inflation: data.caption.inflation ?? CAPTION_NO_INFLATION }
    : { vat: CAPTION_UNAVAILABLE_VAT, inflation: CAPTION_UNAVAILABLE_INFLATION };

  const filtered =
    selection.workTypes !== null ||
    selection.zone !== null ||
    selection.rateClass !== null ||
    selection.periodFrom !== null ||
    selection.periodTo !== null ||
    selection.values !== null ||
    selection.q !== null;
  const emptyText = selection.zone !== null ? NO_DATA_STRICT : filtered ? NO_DATA : FAMILY_EMPTY;

  // Сообщение «нет строк по запросу» — только когда сервер оставил `q` и пусто из-за выбора видов (не зоны и пр.).
  const queryEmpty =
    selection.q !== null &&
    data !== undefined &&
    data.query_applied &&
    data.types.length === 0 &&
    selection.zone === null &&
    selection.rateClass === null &&
    selection.periodFrom === null &&
    selection.periodTo === null &&
    selection.values === null;

  function pick(point: WorkPriceCloudPoint) {
    expansion.reveal(point.variant_id, point.context_id);
    setKeys({ [KEY_TAB]: null });
    setReveal((current) => ({ contextId: point.context_id, n: (current?.n ?? 0) + 1 }));
  }

  function prefetchContracts() {
    if (familyId === null) return;
    void queryClient.prefetchQuery({
      queryKey: qk.workPrices.contracts(familyId, query),
      queryFn: () => workPricesApi.contracts(familyId, query),
    });
  }

  const contextCount = data === undefined ? 0 : new Set(data.cloud.map((p) => p.context_id)).size;
  const filterNote = data === undefined ? "" : activeFilterNote(selection, data.filters);

  return (
    <div className="container-wide flex flex-col gap-4 py-8">
      {data !== undefined && <FamilyHead card={data} listHref={listHref} />}
      {data === undefined && !cardQ.isError && <Skeleton data-testid="head-skeleton" className="h-16 w-full max-w-xl" />}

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

      <InflationRefusalSection
        refusalCode={refusal ? code : undefined}
        error={cardQ.error}
        seriesId={display.position.seriesId}
        canEdit={currentUser?.role === "admin"}
        onSeriesEdited={() => void cardQ.refetch()}
      />

      {failed && (
        <Alert variant="destructive" data-testid="card-error">
          <AlertTitle>{CARD_ERROR_TITLE}</AlertTitle>
          <AlertDescription>{apiErrorDetail(cardQ.error) ?? CARD_ERROR_FALLBACK}</AlertDescription>
        </Alert>
      )}

      {data === undefined && !cardQ.isError && (
        <div data-testid="card-skeleton" className="flex flex-col gap-4" aria-busy="true">
          <Skeleton className="h-8 w-full max-w-xl" />
          <Skeleton className="h-60 w-full rounded-xl" />
          <Skeleton className="h-14 w-full max-w-md" />
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </div>
      )}

      {data !== undefined && (
        <RecalcOverlay active={recalculating} label={RECALC_CARD}>
          <div className="flex flex-col gap-4">
            <CardFilterBar
              filters={data.filters}
              typeOrder={typeOrder}
              workTypes={selection.workTypes}
              zone={selection.zone}
              rateClass={selection.rateClass}
              periodFrom={selection.periodFrom}
              periodTo={selection.periodTo}
              onWorkTypes={(value) => setKeys({ [KEY_WORK_TYPES]: value })}
              onZone={(value) => setKeys({ [KEY_ZONE]: value })}
              onRateClass={(value) => setKeys({ [KEY_RATE_CLASS]: value === null ? null : String(value) })}
              onPeriod={(from, to) => setKeys({ [KEY_PERIOD_FROM]: from, [KEY_PERIOD_TO]: to })}
            />
            {queryEmpty && (
              <Alert data-testid="query-empty">
                <AlertDescription className="flex flex-wrap items-center gap-3">
                  <span>{noRowsForQuery(selection.q ?? "")}</span>
                  <Button type="button" size="sm" variant="outline" onClick={() => setKeys({ [KEY_Q]: null })}>
                    {CLEAR_QUERY}
                  </Button>
                </AlertDescription>
              </Alert>
            )}
            <PricePlate card={data} typeOrder={typeOrder} emptyText={emptyText} onPick={pick} facetOn={selection.values !== null} />
            <ExcludedLines excluded={data.excluded} />

            <Tabs
              value={tab}
              onValueChange={(next) =>
                setKeys({ [KEY_TAB]: next === TAB_COMPOSITION_KEY ? null : (next as CardTab) })
              }
              className="gap-0"
            >
              <div className="relative z-[1] flex flex-wrap items-end gap-1.5">
                <TabsList
                  aria-label={TABS_LABEL}
                  className="h-auto w-full items-end justify-start gap-1.5 sm:w-fit rounded-none bg-transparent p-0 group-data-horizontal/tabs:h-auto"
                >
                  <TabsTrigger value={TAB_COMPOSITION_KEY} className={cn("group/tabs-trigger", TAB_TRIGGER)}>
                    <TabLabel title={TAB_COMPOSITION} note={variantsAndContexts(data.variants.length, contextCount)} />
                  </TabsTrigger>
                  <TabsTrigger
                    value={TAB_CONTRACTS_KEY}
                    className={cn("group/tabs-trigger", TAB_TRIGGER)}
                    onPointerEnter={prefetchContracts}
                    onFocus={prefetchContracts}
                  >
                    <TabLabel title={TAB_CONTRACTS} note={contractsTabNote(Object.keys(data.contract_refs).length)} />
                  </TabsTrigger>
                </TabsList>
                {tab === TAB_COMPOSITION_KEY && (
                  <div role="group" aria-label={SORT_VARIANTS_LABEL} className={cn(SEG_GROUP, "mb-1.5 ml-auto self-center max-sm:order-first")}>
                    <Segment label={SORT_CONTRACTS} pressed={sort === "contracts"} onClick={() => setSort("contracts")} />
                    <Segment label={SORT_CHEAPER} pressed={sort === "cheaper"} onClick={() => setSort("cheaper")} />
                  </div>
                )}
              </div>
              <TabsContent
                value={TAB_COMPOSITION_KEY}
                className="rounded-r-lg rounded-bl-lg border border-border-default bg-surface pt-2"
              >
                <CompositionTab
                  familyId={familyId as number}
                  card={data}
                  cardSettled={!cardQ.isFetching && !cardQ.isPlaceholderData}
                  params={query}
                  guard={guard}
                  expansion={expansion}
                  typeOrder={typeOrder}
                  values={selection.values}
                  onValues={(value) => setKeys({ [KEY_VALUES]: value })}
                  sort={sort}
                  reveal={reveal}
                  session={session}
                />
              </TabsContent>
              <TabsContent
                value={TAB_CONTRACTS_KEY}
                className="rounded-r-lg rounded-bl-lg border border-border-default bg-surface pt-2"
              >
                <ContractsTab
                  familyId={familyId as number}
                  params={query}
                  guard={guard}
                  typeOrder={typeOrder}
                  notNet={(cardQ.data?.vatMode ?? "net") !== "net"}
                  adjusted={data.inflation !== null}
                  filterNote={filterNote}
                />
              </TabsContent>
            </Tabs>
          </div>
        </RecalcOverlay>
      )}
    </div>
  );
}

