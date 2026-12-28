import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { ArrowRight } from "lucide-react";

import { defaultVatView, estimateCells } from "@/components/tenders/biddingModel";
import { SEGMENT_CLASS, SEGMENTS_CLASS } from "@/components/tenders/cardParts";
import { Breadcrumbs } from "@/components/ui-domain/Breadcrumbs";
import { EmptyState } from "@/components/ui-domain/EmptyState";
import { Skeleton } from "@/components/ui-domain/Skeleton";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cardUnit } from "@/lib/moneyUnit";
import { URL_WRITE } from "@/lib/urlParams";
import { cn } from "@/lib/utils";
import { RECALC_LABEL } from "@/pages/tenders/our-price/ourPriceCopy";
import { RecalcOverlay } from "@/pages/tenders/our-price/RecalcOverlay";
import { apiErrorCode, useStageSummary, useTender } from "@/services/queries";
import type { StageSummary, StageSummaryErrorCode, TenderCard } from "@/types/domain";

import * as copy from "./cellCopy";
import type { VatView } from "./moneyView";
import { StageSummaryTable } from "./StageSummaryTable";
import { hasAnyAmount, isChangedRow, type ArticleOrder } from "./summaryModel";
import { SummaryOutcome } from "./SummaryOutcome";
import { ParticipantSelect, StageLine } from "./SummaryPicker";

/**
 * Свод по этапам одного участника. Всё, что выбрано, живёт в адресе: `offers` (КП этапов), `vat`, `order`,
 * `changed`. Карточка тендера даёт выбор и суммы этапов вне свода, ответ свода — таблицу и ось НДС.
 */

const PAGE_CLASS = "kp-screen container-wide pt-3.5 pb-12 tabular-nums";
const HEADER_BUTTON_CLASS = "rounded-md px-3 text-base";
const LIT_MS = 1600;

/** Участник выбора: чей КП в адресе, иначе из ответа свода, победитель или первый, из кого свод собирается. */
function pickPackage(card: TenderCard, offers: number[], summary: StageSummary | undefined): number | undefined {
  const fromOffers = card.cells.find((c) => c.offer_id !== null && offers.includes(c.offer_id));
  if (fromOffers) return fromOffers.package_id;
  if (summary) return summary.participant.package_id;
  const enough = (packageId: number) => estimateCells(card, packageId).length >= 2;
  const winner = card.award?.package_id;
  if (winner !== undefined && enough(winner)) return winner;
  return (card.participants.find((p) => enough(p.package_id)) ?? card.participants[0])?.package_id;
}

function Toolbar({
  summary,
  view,
  order,
  onlyChanged,
  onParam,
}: {
  summary: StageSummary;
  view: VatView;
  order: ArticleOrder;
  onlyChanged: boolean;
  onParam: (name: string, value: string | null) => void;
}) {
  const shown = summary.rows.filter(hasAnyAmount);
  const { shown_available: grossAvailable, reason } = summary.display;
  const blocked = grossAvailable || reason === "single_rate" ? null : copy.GROSS_BLOCKED[reason];

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 pt-[22px] pb-2.5">
      <h2 className="text-[19px] leading-tight font-semibold text-fg">{copy.ARTICLES_TITLE}</h2>
      <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-2">
        <Label className="flex items-center gap-2 text-base font-normal">
          <Checkbox checked={onlyChanged} onCheckedChange={(next) => onParam("changed", next ? "1" : null)} />
          {copy.onlyChanged(shown.filter(isChangedRow).length, shown.length)}
        </Label>
        <ToggleGroup
          aria-label={copy.ORDER_LABEL}
          spacing={0}
          value={[order]}
          onValueChange={(next) =>
            next.length > 0 && onParam("order", next[0] === "contribution" ? "contribution" : null)
          }
          className={SEGMENTS_CLASS}
        >
          <ToggleGroupItem value="catalog" className={SEGMENT_CLASS}>
            {copy.ORDER_CATALOG}
          </ToggleGroupItem>
          <ToggleGroupItem value="contribution" className={SEGMENT_CLASS}>
            {copy.ORDER_CONTRIBUTION}
          </ToggleGroupItem>
        </ToggleGroup>
        <ToggleGroup
          aria-label={copy.VAT_LABEL}
          spacing={0}
          value={[view]}
          onValueChange={(next) => {
            if (next.length === 0 || (next[0] === "gross" && blocked !== null)) return;
            onParam("vat", next[0] as VatView);
          }}
          className={SEGMENTS_CLASS}
        >
          <ToggleGroupItem value="net" className={SEGMENT_CLASS}>
            {copy.VAT_NET}
          </ToggleGroupItem>
          <ToggleGroupItem
            value="gross"
            aria-disabled={blocked !== null || undefined}
            title={blocked ?? undefined}
            className={cn(SEGMENT_CLASS, blocked !== null && "cursor-not-allowed text-fg-tertiary")}
          >
            {copy.VAT_GROSS}
          </ToggleGroupItem>
        </ToggleGroup>
        {blocked !== null && <span className="sr-only">{blocked}</span>}
      </div>
    </div>
  );
}

export default function StageSummaryPage() {
  const { tenderId } = useParams();
  const id = tenderId ? Number(tenderId) : undefined;
  const [params, setParams] = useSearchParams();
  // Нечисловое значение не должно стать запросом с `NaN`.
  const offers = params.getAll("offers").map(Number).filter(Number.isFinite);
  const enough = offers.length >= 2;

  const cardQ = useTender(id);
  const summaryQ = useStageSummary(id, enough ? offers : []);
  const card = cardQ.data;
  // При неполном выборе прежний ответ — не про этот выбор.
  const summary = enough ? summaryQ.data : undefined;

  const [litId, setLitId] = useState<number | null>(null);
  const litTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(litTimer.current), []);

  const onParam = (name: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value === null) next.delete(name);
    else next.set(name, value);
    setParams(next, URL_WRITE);
  };
  const setOffers = (ids: number[]) => {
    const next = new URLSearchParams(params);
    next.delete("offers");
    ids.forEach((offerId) => next.append("offers", String(offerId)));
    setParams(next, URL_WRITE);
  };

  const jump = (categoryId: number) => {
    setLitId(categoryId);
    clearTimeout(litTimer.current);
    litTimer.current = setTimeout(() => setLitId(null), LIT_MS);
    const row = document.getElementById(`r${categoryId}`);
    row?.scrollIntoView?.({ block: "center", behavior: "smooth" });
    row?.querySelector("button")?.focus({ preventScroll: true });
  };

  const backLink = (
    <Link to={`/tenders/${id}`} className={cn(buttonVariants({ variant: "outline" }), HEADER_BUTTON_CLASS)}>
      {copy.TO_TENDER}
    </Link>
  );
  const failure = (description: string, action: ReactNode) => (
    <div className={PAGE_CLASS}>
      <EmptyState title={copy.ERROR_TITLE} description={description} action={action} />
    </div>
  );

  if (enough && summaryQ.isError) {
    const code = apiErrorCode(summaryQ.error) as StageSummaryErrorCode | undefined;
    return failure(code ? copy.ERROR_LABEL[code] : copy.ERROR_FALLBACK, backLink);
  }
  if (cardQ.isError) {
    return failure(
      copy.ERROR_FALLBACK,
      <Button type="button" onClick={() => void cardQ.refetch()}>
        {copy.RETRY_CARD}
      </Button>,
    );
  }
  if (!card) {
    return (
      <div className={PAGE_CLASS}>
        <Skeleton className="h-96" />
      </div>
    );
  }

  const vatParam = params.get("vat");
  const grossAllowed = summary ? summary.display.shown_available : true;
  const wantsNet = vatParam === "net" || (!summary && vatParam === null && defaultVatView(card) === "net");
  const view: VatView = grossAllowed && !wantsNet ? "gross" : "net";
  const order: ArticleOrder = params.get("order") === "contribution" ? "contribution" : "catalog";
  const onlyChanged = params.get("changed") === "1";

  const packageId = pickPackage(card, offers, summary);
  const participant = card.participants.find((p) => p.package_id === packageId);
  const selected = packageId === undefined ? [] : estimateCells(card, packageId).map((c) => c.offer_id!);
  const unit = cardUnit(card.cells.flatMap((c) => [c.kp_total?.shown ?? null, c.total_including_vat]));
  // По карточке, а не по своду: пока идёт новый ответ, в `summary` прежний выбор.
  const lastStage = enough
    ? card.rounds
        .flatMap((round) => {
          const cell = card.cells.find((c) => c.round_id === round.id && c.offer_id !== null && offers.includes(c.offer_id));
          return cell ? [{ roundId: round.id, stageNo: round.stage_no, offerId: cell.offer_id! }] : [];
        })
        .sort((a, b) => b.stageNo - a.stageNo)[0]
    : undefined;

  return (
    <div className={PAGE_CLASS}>
      <Breadcrumbs
        items={[
          { label: copy.BREADCRUMB_TENDERS, to: "/tenders" },
          { label: `${card.tender_number} · ${card.object_title}`, to: `/tenders/${card.id}` },
          { label: copy.SCREEN_TITLE },
        ]}
      />
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 pt-2 pb-4">
        <div className="min-w-0">
          <h1 className="text-3xl font-semibold text-fg">{copy.SCREEN_TITLE}</h1>
          {participant && (
            <div className="mt-2">
              <ParticipantSelect
                card={card}
                packageId={participant.package_id}
                onSelect={(next) => setOffers(estimateCells(card, next).map((c) => c.offer_id!))}
              />
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {backLink}
          {lastStage && (
            <Link
              to={`/tenders/${id}/rounds/${lastStage.roundId}/our-price/offers/${lastStage.offerId}`}
              className={cn(buttonVariants(), HEADER_BUTTON_CLASS)}
            >
              {copy.openLastKp(lastStage.stageNo)}
              <ArrowRight aria-hidden className="size-4" />
            </Link>
          )}
        </div>
      </div>

      <RecalcOverlay active={enough && summaryQ.isPlaceholderData} label={RECALC_LABEL}>
        <section className="rounded-lg border border-border-subtle bg-surface px-5 py-4">
          {packageId !== undefined && (
            <StageLine
              card={card}
              packageId={packageId}
              selected={offers.filter((offerId) => selected.includes(offerId))}
              summary={summary}
              view={view}
              unit={unit}
              onChange={setOffers}
            />
          )}
          {summary && <SummaryOutcome summary={summary} view={view} onJump={jump} />}
        </section>

        {!enough && <p className="pt-6 text-center text-fg-secondary">{copy.PICK_TWO}</p>}
        {enough && !summary && (
          <div role="status" aria-label={copy.LOADING} className="pt-6">
            <Skeleton className="h-96" />
          </div>
        )}
        {summary && (
          <>
            <Toolbar summary={summary} view={view} order={order} onlyChanged={onlyChanged} onParam={onParam} />
            <StageSummaryTable
              key={summary.participant.package_id}
              summary={summary}
              tenderId={id!}
              offerIds={summary.columns.map((column) => column.offer_id)}
              view={view}
              order={order}
              onlyChanged={onlyChanged}
              litId={litId}
              allocateLink={(roundId) => (
                <Link
                  to={`/tenders/${id}?unallocated=${roundId}`}
                  className="font-medium text-fg underline underline-offset-2"
                  data-testid={`allocate-${roundId}`}
                >
                  {copy.ALLOCATE}
                </Link>
              )}
            />
          </>
        )}
      </RecalcOverlay>
    </div>
  );
}
