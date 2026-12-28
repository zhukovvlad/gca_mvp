import { useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";

import { ContractFormDialog } from "@/components/contracts/ContractFormDialog";
import { LinkContractDialog } from "@/components/tenders/LinkContractDialog";
import { NotConcludedDialog } from "@/components/tenders/NotConcludedDialog";
import { RemoveAwardDialog } from "@/components/tenders/RemoveAwardDialog";
import { Skeleton } from "@/components/ui-domain/Skeleton";
import { ParticipantBadge } from "@/components/ui-domain/ParticipantBadge";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { useCurrentUser } from "@/hooks/useAuth";
import { formatDate } from "@/lib/format";
import { deltaUnit, formatInUnit, formatNumberInUnit, type MoneyUnit } from "@/lib/moneyUnit";
import { cn } from "@/lib/utils";
import type { TenderAwardEvent, TenderCard, TenderOurClass } from "@/types/domain";

import {
  cellOf,
  describeChange,
  exactMoney,
  formatPctValue,
  knownRates,
  pickView,
  placeOf,
  tieLabel,
  TONE_CLASS,
  type VatView,
} from "./biddingModel";
import { ChangeValue, ExactTip, MENU_CLASS, MenuAction, MenuTrigger } from "./cardParts";
import * as copy from "./tenderCopy";

export interface TenderVerdictProps {
  card: TenderCard;
  view: VatView;
  unit: MoneyUnit;
  /** «Наш договор класса»; `undefined` — ответа ещё нет или он не пришёл. */
  our: TenderOurClass | undefined;
  ourPending: boolean;
}

type OpenDialog = "create" | "link" | "not-concluded" | "remove" | null;

const CARD_CLASS =
  "mb-0 flex flex-wrap items-center gap-x-9 gap-y-3.5 rounded-lg border border-border-subtle bg-surface px-5 py-3.5 min-[1700px]:gap-x-14 max-[1340px]:gap-x-6 max-[1340px]:gap-y-3";

interface Fact {
  head: ReactNode;
  note: ReactNode;
}

/** Строка вывода: победитель или самое дешёвое КП, и действия с победителем. */
export function TenderVerdict({ card, view, unit, our, ourPending }: TenderVerdictProps) {
  const { data: user } = useCurrentUser();
  const isAdmin = user?.role === "admin";
  const navigate = useNavigate();
  const [open, setOpen] = useState<OpenDialog>(null);
  const { award, verdict } = card;
  const showHistory = card.award_history.some((event) => event.kind === "not_concluded");

  const roundId = award?.round_id ?? verdict?.round_id;
  const round = card.rounds.find((r) => r.id === roundId);
  const packageId = award?.package_id ?? verdict?.package_id ?? null;
  const participant = card.participants.find((p) => p.package_id === packageId);

  if (award === null && (verdict === null || packageId === null)) {
    const undetermined = verdict?.kind === "undetermined" && round !== undefined;
    if (!undetermined && !showHistory) return null;
    return (
      <section aria-label={copy.VERDICT_LABEL} className={CARD_CLASS}>
        {undetermined ? (
          <p className="text-base">
            <b className="font-semibold">{copy.UNDETERMINED_LEAD}</b> {copy.undeterminedText(round.stage_no)}
          </p>
        ) : (
          <p className="text-sm text-fg-secondary">{copy.NO_WINNER}</p>
        )}
        {showHistory && <AwardHistory events={card.award_history} />}
      </section>
    );
  }

  const cell = round && packageId !== null ? cellOf(card, round.id, packageId) : undefined;
  const kp = cell?.kp_total ?? null;
  const value = kp ? pickView(kp, view) : view === "gross" ? (cell?.total_including_vat ?? null) : null;
  const caption = kp
    ? view === "net"
      ? copy.NET_SUFFIX
      : copy.grossWord(cell?.vat_rate ?? "")
    : value !== null
      ? copy.FILE_TOTAL_WORD
      : null;
  const name = award?.contractor_title ?? participant?.title ?? "";
  const facts = buildFacts();

  function buildFacts(): Fact[] {
    if (!participant || !round) return [];
    const final = participant.final;
    const list: Fact[] = [];

    if (!kp || final === null) {
      list.push({ head: copy.PLACE_UNKNOWN, note: copy.PLACE_UNKNOWN_WHY });
    } else if (final.rank > 1) {
      const lowest = describeChange(final.to_lowest.pct, final.to_lowest.amount, view, unit);
      list.push({
        head: copy.nthPrice(final.rank, verdict?.ranked ?? 0, (verdict?.unranked ?? 0) > 0),
        note: (
          <>
            <ChangeValue change={lowest} plain className="text-delta-up" /> {copy.TO_LOWEST}
          </>
        ),
      });
    } else {
      const several = (verdict?.ranked ?? 0) > 1;
      list.push({
        head: several ? copy.LOWEST_PRICE : copy.ONLY_COMPARABLE,
        note: several && verdict?.second ? secondText(verdict.second) : "",
      });
    }

    const bargain = participant.bargain;
    const from = card.rounds.find((r) => r.id === bargain?.from_round_id);
    if (kp && bargain && bargain.reason === null && from) {
      const change = describeChange(bargain.pct, bargain.amount, view, unit);
      const rubles = bargain.amount === null ? null : pickView(bargain.amount, view);
      list.push({
        head: (
          <>
            <ChangeValue change={change} /> {copy.BARGAIN}
          </>
        ),
        note:
          rubles === null
            ? copy.sinceStageNet(from.stage_no)
            : `${bargain.pct === null ? "" : `${formatInUnit(rubles, deltaUnit(rubles, unit), { sign: true })} `}${copy.sinceStage(from.stage_no)}`,
      });
    }

    const ourFact = kp ? buildOurFact() : null;
    if (ourFact) list.push(ourFact);
    return list;
  }

  function secondText(second: NonNullable<NonNullable<TenderCard["verdict"]>["second"]>): string {
    const tie = tieLabel(second, view);
    if (tie !== null) return tie;
    const rubles = second.amount === null ? null : pickView(second.amount, view);
    return copy.secondDearer([
      ...(rubles === null ? [] : [formatInUnit(rubles, deltaUnit(rubles, unit))]),
      ...(second.pct === null ? [] : [formatPctValue(second.pct).text.replace(/^\+/, "")]),
    ]);
  }

  function buildOurFact(): Fact | null {
    if (ourPending) {
      return { head: <Skeleton className="inline-block h-[13px] w-[62px]" />, note: copy.TO_OUR_CONTRACT };
    }
    if (!our || our.reason !== null) return null;
    const offer = our.cells.find((c) => c.offer_id === cell?.offer_id);
    const whole = our.rounds.find((r) => r.round_id === round?.id)?.whole;
    if (!offer || !whole) return null;
    const netOnly = view === "gross" && (knownRates(card).length > 1 || whole.shown === null);
    const median = netOnly || view === "net" ? whole.net : (whole.shown as string);
    const pct = offer.pct === null ? null : formatPctValue(offer.pct);
    return {
      head: (
        <>
          <span className={pct?.tone ? TONE_CLASS[pct.tone] : undefined}>{pct?.text ?? "—"}</span>{" "}
          {copy.TO_OUR_CONTRACT}
        </>
      ),
      note: (
        <ExactTip exact={exactMoney(median, netOnly ? "net" : view)}>
          {`${copy.classMedian(our.contracts)} ${formatInUnit(median, unit)}${netOnly ? ` ${copy.NET_SUFFIX}` : ""}`}
        </ExactTip>
      ),
    };
  }

  return (
    <>
      <section aria-label={copy.VERDICT_LABEL} className={CARD_CLASS}>
        <div className="grid max-w-[330px] min-w-0 gap-1 max-[1340px]:max-w-[250px]">
          <span className="text-fg-secondary">
            {award !== null ? copy.WINNER : copy.cheapestOn(round?.stage_no ?? 0)}
          </span>
          <div className="flex items-center gap-[9px] text-[19px] max-[1340px]:text-[17px]">
            {participant && <ParticipantBadge no={participant.no} place={placeOf(card, participant.package_id)} />}
            <b className="leading-tight font-semibold">{name}</b>
          </div>
        </div>

        <div>
          {value === null ? (
            <span className="block text-[34px] leading-[1.1] font-medium text-fg-tertiary max-[1340px]:text-[29px]">
              —
            </span>
          ) : (
            <ExactTip
              exact={exactMoney(value, kp ? view : undefined)}
              className="block text-[34px] leading-[1.1] font-medium tracking-[-0.02em] whitespace-nowrap max-[1340px]:text-[29px]"
            >
              {formatNumberInUnit(value, unit)}
              <small className="text-[16px] tracking-normal">{` ${unit.suffix}`}</small>
            </ExactTip>
          )}
          <span className="text-sm text-fg-secondary">
            {caption === null && view === "net"
              ? copy.NET_IMPOSSIBLE(round?.stage_no ?? 0)
              : `${caption ?? copy.TOTAL_UNAVAILABLE}, этап ${round?.stage_no ?? "—"}`}
          </span>
        </div>

        {facts.map((fact, index) => (
          <div key={index} className="grid gap-0.5">
            <b className="text-[16px] font-semibold">{fact.head}</b>
            <span className="text-sm text-fg-secondary">{fact.note}</span>
          </div>
        ))}

        {award !== null ? (
          <div className="ml-auto flex items-center gap-3 max-[1000px]:ml-0 max-[700px]:flex-wrap">
            {award.contract !== null ? (
              <>
                <span className="text-sm text-fg-secondary">
                  {copy.contractLine(award.contract.contract_number)}
                  <br />
                  {copy.fromDate(formatDate(award.contract.signed_date))}
                </span>
                <Link
                  to={`/contracts/${award.contract.id}`}
                  className={cn(buttonVariants({ variant: "outline" }), "rounded-md px-3 text-base")}
                >
                  {copy.OPEN_CONTRACT}
                </Link>
              </>
            ) : (
              <>
                <span className="text-sm text-fg-secondary">
                  {copy.NO_CONTRACT_YET}
                  <br />
                  {copy.awardedOn(formatDate(award.awarded_at))}
                </span>
                {isAdmin && (
                  <>
                    <Button className="rounded-md px-3 text-base" onClick={() => setOpen("create")}>
                      {copy.CREATE_CONTRACT}
                    </Button>
                    <DropdownMenu>
                      <MenuTrigger label={copy.WINNER_MENU} />
                      <DropdownMenuContent align="end" className={MENU_CLASS}>
                        <MenuAction label={copy.LINK_CONTRACT} onClick={() => setOpen("link")} />
                        <MenuAction label={copy.NOT_CONCLUDED} onClick={() => setOpen("not-concluded")} />
                        <DropdownMenuSeparator />
                        <MenuAction label={copy.REMOVE_AWARD} danger onClick={() => setOpen("remove")} />
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </>
                )}
              </>
            )}
          </div>
        ) : (
          <p className="ml-auto max-w-[210px] text-sm text-fg-secondary max-[1000px]:ml-0">
            {copy.NO_WINNER}
            {isAdmin && ` ${copy.NO_WINNER_HINT}`}
          </p>
        )}

        {showHistory && <AwardHistory events={card.award_history} />}
      </section>

      {award !== null && open === "create" && (
        <ContractFormDialog
          open
          onOpenChange={(next) => !next && setOpen(null)}
          fromAward={{
            tenderId: card.id,
            tenderNumber: card.tender_number,
            award,
            objectId: card.object_id,
            objectTitle: card.object_title,
            workType: card.work_type,
          }}
          onCreated={(contract) => navigate(`/contracts/${contract.id}`)}
        />
      )}
      {award !== null && open === "link" && (
        <LinkContractDialog
          tenderId={card.id}
          award={award}
          unit={unit}
          onOpenChange={(next) => !next && setOpen(null)}
        />
      )}
      {award !== null && open === "not-concluded" && (
        <NotConcludedDialog tenderId={card.id} award={award} onOpenChange={(next) => !next && setOpen(null)} />
      )}
      {award !== null && open === "remove" && (
        <RemoveAwardDialog tenderId={card.id} award={award} onOpenChange={(next) => !next && setOpen(null)} />
      )}
    </>
  );
}

/** История отметок: порядок — как прислал сервер (по id отметки). */
function AwardHistory({ events }: { events: TenderAwardEvent[] }) {
  return (
    <ol className="grid basis-full gap-1 border-t border-border-subtle pt-2.5 text-base">
      {events.map((event, index) => (
        <li key={`${event.award_id}-${event.kind}-${index}`} data-testid="award-history-row">
          <span className="inline-block w-[92px] text-fg-secondary">
            {formatDate(event.kind === "awarded" ? event.awarded_at : event.not_concluded_on)}
          </span>{" "}
          {event.kind === "awarded"
            ? copy.historyAwarded(event.contractor_title, event.is_active)
            : copy.historyNotConcluded(event.contractor_title, event.note)}
        </li>
      ))}
    </ol>
  );
}
