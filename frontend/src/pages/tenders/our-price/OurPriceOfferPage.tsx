import { useMemo, useRef, useState } from "react";
import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { Link, useParams, useSearchParams } from "react-router-dom";

import { Breadcrumbs } from "@/components/ui-domain/Breadcrumbs";
import { EmptyState } from "@/components/ui-domain/EmptyState";
import { Skeleton } from "@/components/ui-domain/Skeleton";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useCurrentUser } from "@/hooks/useAuth";
import { parseId } from "@/lib/urlParams";
import { apiErrorDetail, useOurPriceOffer, useSectionKinds, useTender } from "@/services/queries";
import type { OurPriceOffer } from "@/types/domain";
import { qk } from "@/services/queryKeys";

import { AllContractsTable } from "./AllContractsTable";
import { CatalogProgressAlert } from "./CatalogProgressAlert";
import { InflationRefusalSection } from "./InflationRefusalSection";
import { LineSheet } from "./LineSheet";
import { NotComparableBreakdown } from "./NotComparableBreakdown";
import { useWhyState } from "./breakdownUi";
import { OfferArticlesTable } from "./OfferArticlesTable";
import { OfferComposition } from "./OfferComposition";
import { type OfferFilter } from "./offerFilter";
import { PriceControls } from "./PriceControls";
import { VatBaseDialog } from "./VatBaseDialog";
import {
  BACK_LABEL,
  BREADCRUMB_TENDERS,
  ERROR_TITLE,
  errorLabel,
  HINT_BASE_UNKNOWN,
  HINT_NO_BASES,
  inflationCaptionOf,
  KP_FILE_BLOCKED_NOTE,
  KP_FILE_EXPORT_LABEL,
  NO_INFLATION_CAPTION,
  OFFER_SWITCHER_LABEL,
  offerCrumbStage,
  offerTitle,
  RECALC_LABEL,
  offerSubtitle,
} from "./ourPriceCopy";
import {
  articleKey,
  pricesCaption,
  unavailableModesOf,
  useTenderPriceScreen,
  useTenderPriceUrl,
  vatViewOf,
} from "./ourPriceScreen";
import { RecalcOverlay } from "./RecalcOverlay";
import { SectionKindDialog } from "./SectionKindDialog";
import { SectionRequestDialog } from "./SectionRequestDialog";
import { VerdictCard } from "./VerdictCard";
import { VolumeVerdictCard } from "./VolumeVerdictCard";

/** Кнопка выгрузки по макету: рамка, фон поверхности; запертая — приглушённая, без полупрозрачности. */
const EXPORT_CLASS = "bg-surface hover:bg-surface-hover dark:bg-surface dark:hover:bg-surface-hover";
const EXPORT_LOCKED_CLASS =
  "disabled:border-border-subtle disabled:bg-surface-sunken disabled:text-fg-tertiary disabled:opacity-100 dark:disabled:bg-surface-sunken";

/**
 * Разбор участника «Против нашей цены» (спека 4а §2.14): путь и переключатель
 * участников, карточка вывода с шкалой ₽/м², плитки-фильтры, статьи с раскрытием по строкам. Состояние —
 * в адресе: `vat_mode`, `single_rate`, `series`, `inflation=adjust` (как на экране этапа,
 * спека tender-controls §3.1), `?article=` — статья,
 * раскрытая при входе, и `?line=` — открытая панель строки (без `?article=` при входе
 * раскрывается корень статьи этой строки). Кнопки других участников берутся из карточки тендера: эндпоинт
 * этапа тяжёлый, и звать его ради имён значило бы удвоить нагрузку.
 */
export default function OurPriceOfferPage() {
  const params = useParams();
  const tenderId = Number(params.tenderId);
  const roundId = Number(params.roundId);
  const offerId = Number(params.offerId);
  const url = useTenderPriceUrl();
  const { searchParams } = url;
  const qc = useQueryClient();
  const { data: currentUser } = useCurrentUser();
  const cardQ = useTender(tenderId);

  const screen = useTenderPriceScreen<OurPriceOffer>({
    scopeKey: `${tenderId}:${roundId}`,
    url,
    useStage: (singleRate, seriesId, opts) => useOurPriceOffer(tenderId, roundId, offerId, seriesId, singleRate, opts),
    inScope: (kept) =>
      kept.tender.id === tenderId && kept.round.id === roundId && kept.participants[0].offer_id === offerId,
    unavailable: (kept) => unavailableModesOf(kept, "offer", { noBases: HINT_NO_BASES, baseUnknown: HINT_BASE_UNKNOWN }),
  });
  const { frame, failure, refusalCode } = screen;

  // Описания видов нужны только ответу с разделами.
  const kindsQ = useSectionKinds(frame?.data.section_rows !== undefined);
  const kindDescriptions = useMemo(
    () => new Map((kindsQ.data ?? []).map((kind) => [kind.id, kind.description])),
    [kindsQ.data]
  );
  const writingSections = useIsMutating({ mutationKey: qk.sectionKinds.writes }) > 0;
  const [openKind, setOpenKind] = useState<number | null>(null);
  const [openRequest, setOpenRequest] = useState<number | null>(null);

  const [filter, setFilter] = useState<OfferFilter>("all");
  const why = useWhyState(filter, setFilter);
  const [allOpen, setAllOpen] = useState(false);
  const [, setSearchParams] = useSearchParams();
  const lineParam = parseId(searchParams.get("line"));
  // Строка, с которой экран открыли: от неё зависит статья, раскрытая при входе; клики по строкам её не меняют.
  const [entryLine, setEntryLine] = useState(lineParam);
  // Страница не пересоздаётся при смене участника: фильтр плиток и строка входа — его, не соседа
  // (открытая строка в адресе: `offerHref` строится из `switches`, где `line` нет).
  const [stateOfOffer, setStateOfOffer] = useState(offerId);
  if (stateOfOffer !== offerId) {
    setStateOfOffer(offerId);
    why.setFilter("all");
    setAllOpen(false);
    setEntryLine(lineParam);
  }

  // Возврат фокуса при закрытии панели (решение плана 10): элемент, с которого панель открыта; строка, которая
  // была открыта последней (закрытие снимает `line` из адреса раньше, чем попап спрашивает, куда вернуть фокус);
  // заголовок страницы — запасная точка, когда кнопки этой строки на экране нет.
  const openerRef = useRef<HTMLElement | null>(null);
  const lastLineRef = useRef<number | null>(null);
  const h1Ref = useRef<HTMLHeadingElement>(null);

  /** Открытие строки со страницы: запоминает кнопку открытия, если фокус на ней (клавиатура, щелчок по кнопке). */
  function openLineFrom(id: number) {
    const active = document.activeElement;
    openerRef.current = active instanceof HTMLElement && active.dataset.lineOpen === String(id) ? active : null;
    setOpenLine(id);
  }

  function returnFocus(): HTMLElement | null {
    const opener = openerRef.current;
    if (opener !== null && opener.isConnected) return opener;
    const id = lastLineRef.current;
    const button = id === null ? null : document.querySelector<HTMLElement>(`[data-line-open="${id}"]`);
    return button ?? h1Ref.current;
  }

  /** Открытая строка живёт в адресе: открытие пишет `line`, закрытие снимает (`replace`). */
  function setOpenLine(id: number | null) {
    const next = new URLSearchParams(searchParams);
    if (id === null) next.delete("line");
    else next.set("line", String(id));
    setSearchParams(next, { replace: true });
  }

  const backLink = <Link to={`/tenders/${tenderId}`} className={buttonVariants()}>{BACK_LABEL}</Link>;

  if (failure !== null) {
    const status = isAxiosError(failure) ? failure.response?.status : undefined;
    return (
      <div className="container-wide py-8">
        <EmptyState
          title={ERROR_TITLE}
          description={errorLabel(status, screen.position.adjust, apiErrorDetail(failure))}
          action={backLink}
        />
      </div>
    );
  }

  if (frame === undefined) {
    return (
      <div className="container-wide py-8">
        <Skeleton className="h-96" />
      </div>
    );
  }

  const { data, shown } = frame;
  const { tender, round } = data;
  const participant = data.participants[0];
  // Строки нет среди строк разбора — экран без панели и без ошибки.
  const openLine = lineParam !== null && data.lines.some((l) => l.position_item_id === lineParam) ? lineParam : null;
  if (openLine !== null) lastLineRef.current = openLine;
  const entryRow = entryLine === null ? undefined : data.lines.find((l) => l.position_item_id === entryLine);
  const initialArticle = searchParams.get("article") ?? (entryRow === undefined ? null : articleKey(entryRow.article_id));
  const view = vatViewOf(shown);
  const inflationCaption =
    shown.inflation === null ? NO_INFLATION_CAPTION : inflationCaptionOf(shown.inflation.sentence);

  // Положение блока едет в соседние экраны как есть; раскрытая статья — нет.
  const switches = url.carry(new URLSearchParams());
  const query = switches.toString() === "" ? "" : `?${switches.toString()}`;
  const stagePath = `/tenders/${tenderId}/rounds/${roundId}/our-price`;
  const stageHref = `${stagePath}${query}`;
  const offerHref = (id: number) => `${stagePath}/offers/${id}${query}`;
  // Файл подрядчику открывается с тем же положением блока, что и разбор; вид НДС в файле не переключается.
  const fileHref = `${stagePath}/offers/${offerId}/file${query}`;
  const baseUnknown = participant.state === "unknown_vat_base";

  const card = cardQ.data;
  const switcher =
    card === undefined
      ? []
      : card.participants.flatMap((p) => {
          const cell = card.cells.find((c) => c.round_id === roundId && c.package_id === p.package_id);
          return cell !== undefined && cell.offer_id !== null && cell.estimate_id !== null
            ? [{ offerId: cell.offer_id, title: p.title }]
            : [];
        });

  const subtitle = offerSubtitle(round.stage_no, {
    heldOn: round.held_on,
    objectTitle: tender.object.title,
    area: tender.object.area_total_sp,
    rateClass: tender.price_basis === "volume" ? null : tender.rate_class.title,
  });
  const byVolume = tender.price_basis === "volume";

  return (
    <div
      data-testid="offer-page"
      data-open-line={openLine ?? undefined}
      className="container-wide space-y-4 py-8"
    >
      <div className="flex min-h-[34px] flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
        <Breadcrumbs
          items={[
            { label: BREADCRUMB_TENDERS, to: "/tenders" },
            { label: tender.title, to: `/tenders/${tender.id}` },
            { label: offerCrumbStage(round.stage_no), to: stageHref },
            { label: participant.contractor.title },
          ]}
        />
        {switcher.length > 1 && (
          <div
            data-testid="participant-switcher"
            className="flex max-w-full min-w-0 items-center gap-x-3 gap-y-2 overflow-x-auto text-xs text-fg-secondary"
          >
            <span className="shrink-0">{OFFER_SWITCHER_LABEL}</span>
            <div className="inline-flex shrink-0 gap-0.5 rounded-md border border-border-subtle bg-surface-sunken p-[3px]">
              {switcher.map((item) => {
                const seg = "rounded-[6px] px-2.5 py-1 text-xs leading-[18px] font-medium whitespace-nowrap";
                return item.offerId === offerId ? (
                  <button
                    key={item.offerId}
                    type="button"
                    aria-current="true"
                    className={`${seg} bg-surface text-fg shadow-[0_0_0_1px_var(--border-default)]`}
                  >
                    {item.title}
                  </button>
                ) : (
                  <Link
                    key={item.offerId}
                    to={offerHref(item.offerId)}
                    className={`${seg} text-fg-secondary hover:bg-surface-hover hover:text-fg`}
                  >
                    {item.title}
                  </Link>
                );
              })}
            </div>
          </div>
        )}
      </div>
      <div data-testid="round-header" className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h1
              ref={h1Ref}
              tabIndex={-1}
              className="font-serif text-[40px] leading-[1.1] font-medium tracking-[-0.005em] text-fg outline-none"
            >
              {offerTitle(participant.contractor.title)}
            </h1>
            <p className="mt-1 text-sm text-fg-secondary">{subtitle}</p>
          </div>
          {baseUnknown ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" size="sm" disabled className={EXPORT_LOCKED_CLASS}>
                {KP_FILE_EXPORT_LABEL}
              </Button>
              <span className="text-xs text-fg-secondary">{KP_FILE_BLOCKED_NOTE}</span>
              {participant.estimate_id !== null && (
                <VatBaseDialog estimateId={participant.estimate_id} tenderId={tenderId} roundId={roundId} />
              )}
            </div>
          ) : (
            <Link to={fileHref} className={cn(buttonVariants({ variant: "outline", size: "sm" }), EXPORT_CLASS)}>
              {KP_FILE_EXPORT_LABEL}
            </Link>
          )}
        </div>
        <PriceControls
          variant="menus"
          inflationRefused={shown.refused}
          adjustedMonth={shown.inflation?.target_month ?? null}
          shown={{ vatMode: shown.view, singleRate: shown.rate, adjusted: shown.seriesId !== null }}
          position={screen.position}
          rateOptions={data.vat_options.rates}
          unavailable={frame.unavailable}
          targetMonth={round.target_month}
          series={screen.series.list}
          seriesListFailed={screen.series.failed}
          selectedSeriesName={shown.inflation?.series_name}
          caption={{
            vat: pricesCaption(shown, {
              historyRate: data.history.shown_rate,
              participantRate: participant.vat_rate,
              scope: "offer",
            }),
            inflation: inflationCaption,
          }}
          onVatMode={url.setVatMode}
          onSingleRate={url.setSingleRate}
          onSeries={url.setSeries}
          onAdjust={url.setAdjust}
        />
      </div>

      <InflationRefusalSection
        refusalCode={refusalCode}
        error={screen.primary.error}
        seriesId={screen.position.seriesId}
        canEdit={currentUser?.role === "admin"}
        // Ряд мог измениться: отказ и цифры этого участника перезапрашиваются (все ставки).
        onSeriesEdited={() =>
          qc.invalidateQueries({ queryKey: qk.tenders.ourPriceOfferAllSeries(tenderId, roundId, offerId) })
        }
      />

      <CatalogProgressAlert progress={data.progress} />

      <RecalcOverlay active={screen.recalculating || writingSections} label={RECALC_LABEL}>
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 min-[1101px]:grid-cols-2">
            {byVolume ? (
              <VolumeVerdictCard offer={data} vat={view} />
            ) : (
              <VerdictCard offer={data} vat={view} allOpen={allOpen} onToggleAll={() => setAllOpen((open) => !open)} />
            )}
            <OfferComposition
              offer={data}
              vat={view}
              filter={filter}
              onFilter={why.setFilter}
              onOpenWhy={() => why.setFilter(filter === "not_comparable" ? "all" : "not_comparable")}
              whyOpen={filter === "not_comparable" && participant.totals !== null}
              highlight={why.why.highlight}
              onHighlight={why.toggleHighlight}
              onAsk={why.pickAsk}
            />
          </div>
          {filter === "not_comparable" && participant.totals !== null && (
            <NotComparableBreakdown
              key={`${offerId}:${filter}`}
              offer={data}
              vat={view}
              canOpenCatalog={currentUser?.role === "admin"}
              onOpenLine={openLineFrom}
              selected={why.why.reason}
              highlight={why.why.highlight}
              onSelect={why.pickReason}
              onClose={() => why.setFilter("all")}
            />
          )}
          {allOpen && !byVolume && <AllContractsTable offer={data} vat={view} />}
          <OfferArticlesTable
            key={`${offerId}:${searchParams.get("article") ?? ""}`}
            offer={data}
            vat={view}
            filter={filter}
            initialOpen={initialArticle}
            rateClass={tender.rate_class.title}
            singleRate={shown.rate}
            canResolve={currentUser?.role === "admin"}
            onOpenLine={openLineFrom}
            onFilter={why.setFilter}
            entryLine={entryLine}
            kindDescriptions={kindDescriptions}
            onOpenKind={setOpenKind}
            onOpenRequest={setOpenRequest}
            onShowWhy={
              participant.totals === null
                ? undefined
                : () => document.getElementById("why-block")?.scrollIntoView({ behavior: "smooth", block: "start" })
            }
          />
        </div>
      </RecalcOverlay>

      <SectionKindDialog
        kindId={openKind}
        tenderId={tenderId}
        roundId={roundId}
        canEdit={currentUser?.role === "admin"}
        onClose={() => setOpenKind(null)}
      />
      {currentUser?.role === "admin" && (
        <SectionRequestDialog requestId={openRequest} onClose={() => setOpenRequest(null)} />
      )}

      <LineSheet
        sectionRows={data.section_rows}
        tenderId={tenderId}
        roundId={roundId}
        offerId={offerId}
        positionItemId={openLine}
        // Положение экрана: панель читает свой ответ в нём, откатывается на номинал при своём отказе и
        // показывает цифры по своему кадру.
        position={screen.position}
        savedSingleRate={url.position.singleRate}
        vatRate={participant.vat_rate}
        canResolve={currentUser?.role === "admin"}
        onClose={() => setOpenLine(null)}
        returnFocus={returnFocus}
      />
    </div>
  );
}
