import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { Link, useParams, useSearchParams } from "react-router-dom";

import { Breadcrumbs } from "@/components/ui-domain/Breadcrumbs";
import { EmptyState } from "@/components/ui-domain/EmptyState";
import { Skeleton } from "@/components/ui-domain/Skeleton";
import { ParticipantBadge } from "@/components/ui-domain/ParticipantBadge";
import { participantBorderClass } from "@/components/ui-domain/participantColors";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useCurrentUser } from "@/hooks/useAuth";
import { parseId } from "@/lib/urlParams";
import { apiErrorDetail, useOurPriceOffer, useSectionKinds } from "@/services/queries";
import type { OurPriceOffer } from "@/types/domain";
import { qk } from "@/services/queryKeys";

import { participantPlace } from "./participantPlace";
import { AllContractsTable } from "./AllContractsTable";
import { CatalogProgressAlert } from "./CatalogProgressAlert";
import { InflationRefusalSection } from "./InflationRefusalSection";
import { focusLineAfterClose, neighbours, sameOrder, type LineOrder } from "./lineOrder";
import { LinePanel } from "./LinePanel";
import { usePanelAside } from "./usePanelAside";
import { NotComparableBreakdown } from "./NotComparableBreakdown";
import { useWhyState } from "./breakdownUi";
import { OfferArticlesTable } from "./OfferArticlesTable";
import { OfferComposition } from "./OfferComposition";
import { type OfferFilter } from "./offerFilter";
import { PriceControls } from "./PriceControls";
import { UnsavedLineDialog } from "./UnsavedLineDialog";
import { useLineDrafts } from "./useLineDrafts";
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
  OFFER_NO_SUM,
  OFFER_SWITCHER_GROUP,
  offerCrumbStage,
  offerTitle,
  RECALC_LABEL,
  offerSubtitle,
} from "./ourPriceCopy";
import { formatMoney, formatShort, pick } from "./money";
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

/** Запертая кнопка выгрузки — приглушённая, без полупрозрачности. */
const EXPORT_LOCKED_CLASS =
  "disabled:border-border-subtle disabled:bg-surface-sunken disabled:text-fg-tertiary disabled:opacity-100 dark:disabled:bg-surface-sunken";

function guarded(content: ReactNode, dialog: ReactNode) {
  return (
    <>
      {content}
      {dialog}
    </>
  );
}

/**
 * Разбор участника «Против нашей цены» (спека 4а §2.14): путь и переключатель
 * участников, вывод с линией договоров, состав КП с плитками-отборами, статьи с раскрытием по строкам. Состояние —
 * в адресе: `vat_mode`, `single_rate`, `series`, `inflation=adjust` (как на экране этапа,
 * спека tender-controls §3.1), `?article=` — статья,
 * раскрытая при входе, и `?line=` — открытая панель строки (без `?article=` при входе
 * раскрывается корень статьи этой строки). Участники этапа для переключателя приходят тем же ответом.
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

  const drafts = useLineDrafts(tenderId, roundId, offerId, lineParam);

  // Возврат фокуса при закрытии панели (решение плана 10): элемент, с которого панель открыта; строка, которая
  // была открыта последней (закрытие снимает `line` из адреса раньше, чем попап спрашивает, куда вернуть фокус);
  // заголовок страницы — запасная точка, когда кнопки этой строки на экране нет.
  const openerRef = useRef<HTMLElement | null>(null);
  const lastLineRef = useRef<number | null>(null);
  const h1Ref = useRef<HTMLHeadingElement>(null);
  // Порядок строк отдаёт таблица: по нему ходят стрелки панели и выбирается, куда вернуть фокус.
  const [order, setOrder] = useState<LineOrder | null>(null);
  const orderRef = useRef<LineOrder | null>(null);
  const onOrder = useCallback((next: LineOrder) => {
    if (orderRef.current !== null && sameOrder(orderRef.current, next)) return;
    orderRef.current = next;
    setOrder(next);
  }, []);
  /** Строка, на которую идёт стрелка: таблица раскроет её статью. */
  const [arrowTarget, setArrowTarget] = useState<number | null>(null);
  const aside = usePanelAside();
  const [slot, setSlot] = useState<HTMLElement | null>(null);

  /** Открытие строки со страницы: запоминает кнопку открытия, если фокус на ней (клавиатура, щелчок по кнопке). */
  function openLineFrom(id: number) {
    const active = document.activeElement;
    openerRef.current = active instanceof HTMLElement && active.dataset.lineOpen === String(id) ? active : null;
    setArrowTarget(null);
    setOpenLine(id);
  }

  function returnFocus(): HTMLElement | null {
    const id = lastLineRef.current;
    const opener = openerRef.current;
    // Стрелки уводят с строки открытия: кнопка открытия годится только для своей строки.
    if (opener !== null && opener.isConnected && opener.dataset.lineOpen === String(id)) return opener;
    const current = orderRef.current;
    const target = id === null || current === null ? id : focusLineAfterClose(current, id);
    const button = target === null ? null : document.querySelector<HTMLElement>(`[data-line-open="${target}"]`);
    return button ?? document.querySelector<HTMLElement>("[data-table-heading]") ?? h1Ref.current;
  }

  /** Открытая строка живёт в адресе: открытие пишет `line`, закрытие снимает (`replace`). */
  function setOpenLine(id: number | null) {
    const next = new URLSearchParams(searchParams);
    if (id === null) next.delete("line");
    else next.set("line", String(id));
    setSearchParams(next, { replace: true });
  }

  // Вопрос о несохранённом стоит на одном месте дерева при любом виде экрана: иначе он пересоздавался бы.
  const unsavedDialog = <UnsavedLineDialog drafts={drafts} returnFocus={lineParam === null ? returnFocus : undefined} />;

  const backLink = <Link to={`/tenders/${tenderId}`} className={buttonVariants()}>{BACK_LABEL}</Link>;

  if (failure !== null) {
    const status = isAxiosError(failure) ? failure.response?.status : undefined;
    return guarded(
      <div className="container-wide py-8">
        <EmptyState
          title={ERROR_TITLE}
          description={errorLabel(status, screen.position.adjust, apiErrorDetail(failure))}
          action={backLink}
        />
      </div>,
      unsavedDialog
    );
  }

  if (frame === undefined) {
    return guarded(
      <div className="container-wide py-8">
        <Skeleton className="h-96" />
      </div>,
      unsavedDialog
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
  const around = openLine === null || order === null ? { prev: null, next: null } : neighbours(order, openLine);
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

  // Участник без сметы не показан; места и цвета остальных — из ответа и от этого не сдвигаются.
  const switcher = data.round_offers.filter((item) => item.state !== "no_estimate");

  const subtitle = offerSubtitle(round.stage_no, {
    heldOn: round.held_on,
    objectTitle: tender.object.title,
    area: tender.object.area_total_sp,
    rateClass: tender.price_basis === "volume" ? null : tender.rate_class.title,
  });
  const byVolume = tender.price_basis === "volume";

  return guarded(
    <div
      data-testid="offer-page"
      data-open-line={openLine ?? undefined}
      className="kp-screen container-wide space-y-3 py-5"
    >
      <Breadcrumbs
        items={[
          { label: BREADCRUMB_TENDERS, to: "/tenders" },
          { label: tender.title, to: `/tenders/${tender.id}` },
          { label: offerCrumbStage(round.stage_no), to: stageHref },
          { label: participant.contractor.title },
        ]}
      />
      <div data-testid="round-header" className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 pt-1">
        <div className="min-w-0">
          <h1 ref={h1Ref} tabIndex={-1} className="text-3xl font-semibold text-fg outline-none [overflow-wrap:anywhere]">
            {offerTitle(participant.contractor.title)}
          </h1>
          <p className="mt-[3px] text-base text-fg-secondary">{subtitle}</p>
        </div>
        <div className="flex flex-wrap items-start justify-end gap-2">
          <PriceControls
            variant="menus"
            align="end"
            // «Без НДС» в номинале уже названо на пилюлях.
            captionHidden={shown.view === "net" && shown.seriesId === null && !shown.refused}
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
          {baseUnknown ? (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button type="button" disabled className={EXPORT_LOCKED_CLASS}>
                {KP_FILE_EXPORT_LABEL}
              </Button>
              <span className="text-sm text-fg-secondary">{KP_FILE_BLOCKED_NOTE}</span>
              {participant.estimate_id !== null && (
                <VatBaseDialog estimateId={participant.estimate_id} tenderId={tenderId} roundId={roundId} />
              )}
            </div>
          ) : (
            <Link to={fileHref} className={buttonVariants()}>
              {KP_FILE_EXPORT_LABEL}
            </Link>
          )}
        </div>
      </div>

      {switcher.length > 1 && (
        <div
          data-testid="participant-switcher"
          role="group"
          aria-label={OFFER_SWITCHER_GROUP}
          className="flex flex-wrap gap-2"
        >
          {switcher.map((item) => {
            const current = item.offer_id === offerId;
            const total = pick(item.kp_total, view);
            const content = (
              <>
                <ParticipantBadge no={item.no} place={participantPlace(data.round_offers, item, round.stage_no)} />
                <span className="min-w-0 truncate">{item.contractor.title}</span>
                <b
                  className={cn("flex-none whitespace-nowrap", current ? "font-semibold text-fg" : "font-medium text-fg-secondary")}
                  title={total === null ? undefined : formatMoney(total)}
                >
                  {total === null ? OFFER_NO_SUM : formatShort(total, { sum: true })}
                </b>
              </>
            );
            const pill = cn(
              "flex max-w-full items-center gap-2 rounded-full border-2 bg-surface py-[3px] pr-3.5 pl-1.5",
              current ? cn("cursor-default font-semibold", participantBorderClass(item.no)) : "border-border-default hover:bg-surface-hover"
            );
            return current ? (
              <button key={item.offer_id} type="button" aria-current="true" className={pill}>
                {content}
              </button>
            ) : (
              <Link key={item.offer_id} to={offerHref(item.offer_id)} className={pill}>
                {content}
              </Link>
            );
          })}
        </div>
      )}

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
        <div className="space-y-3">
          {byVolume ? (
            <VolumeVerdictCard offer={data} vat={view} />
          ) : (
            <VerdictCard offer={data} vat={view} allOpen={allOpen} onToggleAll={() => setAllOpen((open) => !open)} />
          )}
          {allOpen && !byVolume && <AllContractsTable offer={data} vat={view} />}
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
            entryLine={entryLine}
            kindDescriptions={kindDescriptions}
            onOpenKind={setOpenKind}
            onOrder={onOrder}
            openLine={openLine}
            revealLine={arrowTarget === openLine ? arrowTarget : null}
            side={aside && openLine !== null ? (
                // Высота в окно: и под коротким отбором страницу можно подвести к панели.
                <div ref={setSlot} data-testid="line-panel-slot" className="min-h-[calc(100vh-76px)]" />
              ) : null}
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

      <LinePanel
        sectionRows={data.section_rows}
        participant={{
          no: data.round_offers.find((item) => item.offer_id === offerId)?.no ?? 1,
          title: participant.contractor.title,
        }}
        prev={around.prev}
        next={around.next}
        onGoTo={(id) => {
          setArrowTarget(id);
          setOpenLine(id);
        }}
        slot={slot}
        arrivedByArrow={arrowTarget === openLine}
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
        drafts={drafts}
      />
    </div>,
    unsavedDialog
  );
}
