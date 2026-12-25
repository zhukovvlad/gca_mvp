import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { Link, useParams } from "react-router-dom";

import { Breadcrumbs } from "@/components/ui-domain/Breadcrumbs";
import { EmptyState } from "@/components/ui-domain/EmptyState";
import { Skeleton } from "@/components/ui-domain/Skeleton";
import { buttonVariants } from "@/components/ui/button";
import { compareDecimalStrings } from "@/lib/decimal";
import { useCurrentUser } from "@/hooks/useAuth";
import { apiErrorDetail, useOurPriceRound } from "@/services/queries";
import { qk } from "@/services/queryKeys";
import type { Decimal, OurPriceRound } from "@/types/domain";

import { ArticlesMatrix } from "./ArticlesMatrix";
import { CatalogProgressAlert } from "./CatalogProgressAlert";
import { InflationRefusalSection } from "./InflationRefusalSection";
import {
  BACK_LABEL,
  BREADCRUMB_OUR_PRICE,
  BREADCRUMB_TENDERS,
  ERROR_TITLE,
  errorLabel,
  HINT_BASE_UNKNOWN,
  HINT_NO_BASES,
  inflationCaptionOf,
  NO_INFLATION_CAPTION,
  RECALC_LABEL,
  roundSubtitle,
  roundTitle,
  UNALLOCATED_ARTICLE,
} from "./ourPriceCopy";
import {
  pricesCaption,
  unavailableModesOf,
  useTenderPriceScreen,
  useTenderPriceUrl,
  vatViewOf,
} from "./ourPriceScreen";
import { ParticipantCard } from "./ParticipantCard";
import { PriceControls } from "./PriceControls";
import { RecalcOverlay } from "./RecalcOverlay";
import { pctSign } from "./verdictModel";

/** Минимальный ₽/м² среди участников по нетто: числа сравниваются как десятичные строки. */
function cheapestNet(participants: OurPriceRound["participants"], byVolume: boolean): Decimal | null {
  return participants.reduce<Decimal | null>((best, p) => {
    const net = p.per_sqm?.net ?? null;
    // При оценке по объёмам неположительная сумма печатается прочерком и «дешевле всех» не бывает.
    if (net === null || (byVolume && pctSign(net) <= 0)) return best;
    return best === null || compareDecimalStrings(net, best) === -1 ? net : best;
  }, null);
}

/**
 * Экран этапа «Против нашей цены» (спека 4а §2.13): карточки участников и таблица
 * «статьи × участники». Положение блока управления — в адресе: `vat_mode`, `single_rate`,
 * `series`, `inflation=adjust` (спека tender-controls §3.1). Цифры и подписи — по показанному
 * ответу, а не по адресу. Отказ приведения не роняет экран: показываются номинальные цифры
 * второго запроса и баннер отказа.
 */
export default function OurPriceRoundPage() {
  const params = useParams();
  const tenderId = Number(params.tenderId);
  const roundId = Number(params.roundId);
  const url = useTenderPriceUrl();
  const qc = useQueryClient();
  // Запись о разделах с разбора участника может ещё идти: прежние суммы этапа — под слоем.
  const writingSections = useIsMutating({ mutationKey: qk.sectionKinds.writes }) > 0;
  const { data: currentUser } = useCurrentUser();

  const screen = useTenderPriceScreen<OurPriceRound>({
    scopeKey: `${tenderId}:${roundId}`,
    url,
    useStage: (singleRate, seriesId, opts) => useOurPriceRound(tenderId, roundId, seriesId, singleRate, opts),
    inScope: (kept) => kept.tender.id === tenderId && kept.round.id === roundId,
    unavailable: (kept) => unavailableModesOf(kept, "round", { noBases: HINT_NO_BASES, baseUnknown: HINT_BASE_UNKNOWN }),
  });
  const { frame, failure, refusalCode } = screen;

  /** Адрес разбора участника: положение блока едет с ним, статья — по ячейке. */
  function offerHref(offerId: number, article: number | typeof UNALLOCATED_ARTICLE | null): string {
    const next = url.carry(new URLSearchParams());
    if (article !== null) next.set("article", String(article));
    const query = next.toString();
    return `/tenders/${tenderId}/rounds/${roundId}/our-price/offers/${offerId}${query ? `?${query}` : ""}`;
  }

  const backLink = <Link to={`/tenders/${tenderId}`} className={buttonVariants()}>{BACK_LABEL}</Link>;

  if (failure !== null) {
    const status = isAxiosError(failure) ? failure.response?.status : undefined;
    return (
      <div className="container-page py-8">
        <EmptyState title={ERROR_TITLE} description={errorLabel(status, screen.position.adjust, apiErrorDetail(failure))} action={backLink} />
      </div>
    );
  }

  if (frame === undefined) {
    return (
      <div className="container-page py-8">
        <Skeleton className="h-96" />
      </div>
    );
  }

  const { data, shown } = frame;
  const { tender, round, participants } = data;
  const view = vatViewOf(shown);
  const singleRate = shown.view === "single" ? shown.rate : null;
  const inflationCaption =
    shown.inflation === null ? NO_INFLATION_CAPTION : inflationCaptionOf(shown.inflation.sentence);
  const byVolume = tender.price_basis === "volume";
  const best = cheapestNet(participants, byVolume);

  const subtitle = roundSubtitle({
    heldOn: round.held_on,
    objectTitle: tender.object.title,
    area: tender.object.area_total_sp,
    rateClass: byVolume ? null : tender.rate_class.title,
    workType: byVolume ? data.tender_work_type?.title : null,
  });

  return (
    <div className="container-page space-y-4 py-8">
      <Breadcrumbs
        items={[
          { label: BREADCRUMB_TENDERS, to: "/tenders" },
          { label: tender.title, to: `/tenders/${tender.id}` },
          { label: BREADCRUMB_OUR_PRICE },
        ]}
      />
      <div data-testid="round-header" className="space-y-4">
        <div className="min-w-0">
          <h1 className="font-serif text-3xl font-medium tracking-tight text-fg">
            {roundTitle(round.stage_no, participants.length)}
          </h1>
          <p className="mt-1 text-sm text-fg-secondary">{subtitle}</p>
        </div>
        <PriceControls
          position={screen.position}
          rateOptions={data.vat_options.rates}
          unavailable={frame.unavailable}
          targetMonth={round.target_month}
          series={screen.series.list}
          seriesListFailed={screen.series.failed}
          selectedSeriesName={shown.inflation?.series_name}
          caption={{
            vat: pricesCaption(shown, { historyRate: data.history.shown_rate, participantRate: null, scope: "round" }),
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
        // Ряд мог измениться: отказ и цифры этого этапа перезапрашиваются (все ставки).
        onSeriesEdited={() =>
          qc.invalidateQueries({ queryKey: qk.tenders.ourPriceRoundAllSeries(tenderId, roundId) })
        }
      />

      <CatalogProgressAlert progress={data.progress} />

      <RecalcOverlay active={screen.recalculating || writingSections} label={RECALC_LABEL}>
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
            {participants.map((participant) => (
              <ParticipantCard
                key={participant.offer_id}
                participant={participant}
                view={view}
                singleRate={singleRate}
                priceBasis={tender.price_basis}
                cheapest={
                  best !== null &&
                  participant.per_sqm !== null &&
                  compareDecimalStrings(participant.per_sqm.net, best) === 0
                }
                href={participant.estimate_id === null ? null : offerHref(participant.offer_id, null)}
                tenderId={tenderId}
                roundId={roundId}
              />
            ))}
          </div>
          <ArticlesMatrix round={data} view={view} singleRate={singleRate} offerHref={offerHref} />
        </div>
      </RecalcOverlay>
    </div>
  );
}
