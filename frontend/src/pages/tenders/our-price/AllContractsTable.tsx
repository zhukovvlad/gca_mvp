import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { compareDecimalStrings } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import type { Decimal, OurPriceOffer } from "@/types/domain";

import { participantBorderClass } from "@/components/ui-domain/participantColors";

import { formatCellPrice, formatMoney, formatPct, formatShort, pick, type VatView } from "./money";
import { ALL_COLUMNS, ALL_TITLE, allCount, allMeRow } from "./ourPriceCopy";
import { historyPoints, pctSign, SIGN_TEXT_CLASS } from "./verdictModel";

/** Название договора на вертикальной линии наших договоров: черта проходит через все строки. */
const NAME_CELL =
  "relative py-1.5 pr-2.5 pl-[42px] font-medium whitespace-normal before:absolute before:top-0 before:-bottom-px before:left-[21px] before:w-1 before:bg-our [tr:first-child>&]:before:top-1/2 [tr:last-child>&]:before:bottom-1/2";

function Station({ className }: { className: string }) {
  return (
    <i
      aria-hidden="true"
      className={cn("absolute top-1/2 left-[23px] z-[1] -translate-x-1/2 -translate-y-1/2 rounded-full border-our bg-surface", className)}
    />
  );
}

export interface AllContractsTableProps {
  offer: OurPriceOffer;
  vat: VatView;
}

type Row =
  | {
      me: false;
      id: number;
      object: string;
      year: string;
      rateClass: string;
      sameClass: boolean;
      value: Decimal;
      /** Цена договора на площадь объекта и процент КП к ней — из ответа. */
      whole: Decimal | null;
      pct: string | null;
    }
  | { me: true; value: Decimal };

const NUM = "px-2.5 py-1.5 text-right tabular-nums";
const HEAD = "sticky top-0 bg-surface px-2.5 py-1.5 text-sm font-medium text-fg-secondary";

/**
 * Таблица «Все договоры по цене за м²» (дизайн §4.3, макет `allContracts()`): договоры истории по возрастанию
 * цены и КП на своём месте. Те же числа и тот же вид НДС, что у шкалы карточки; цвет цены КП —
 * по знаку процента к медиане, как у крупного числа карточки. Год КП — из `round.held_on`, без даты — прочерк.
 */
export function AllContractsTable({ offer, vat }: AllContractsTableProps) {
  const participant = offer.participants[0];
  const points = historyPoints(offer, vat);
  if (points.length === 0) return null;
  const kp = pick(participant.per_sqm, vat);

  const served = new Map(offer.history.per_sqm.map((point) => [point.contract_id, point]));
  const sum = pick(participant.totals?.kp_total ?? offer.total.amount, vat);
  const no = offer.round_offers.find((item) => item.offer_id === participant.offer_id)?.no ?? 1;
  const rows: Row[] = points.map((p) => ({
    me: false,
    id: p.id,
    object: p.object,
    year: String(p.year),
    rateClass: p.rateClass,
    sameClass: p.sameClass,
    value: p.value,
    whole: pick(served.get(p.id)?.whole ?? null, vat),
    pct: served.get(p.id)?.kp_pct ?? null,
  }));
  if (kp !== null) {
    // КП после равных договоров: порядок равных не меняется.
    const at = rows.findIndex((row) => compareDecimalStrings(row.value, kp) === 1);
    rows.splice(at === -1 ? rows.length : at, 0, { me: true, value: kp });
  }
  const sign = participant.class_median_pct === null ? 0 : pctSign(participant.class_median_pct);
  const year = offer.round.held_on === null ? "—" : offer.round.held_on.slice(0, 4);

  return (
    <Card
      id="all-contracts"
      role="region"
      aria-label={ALL_TITLE}
      data-testid="all-contracts"
      className="gap-2 rounded-md border border-border-subtle bg-surface px-[22px] py-3.5 ring-0"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="m-0 text-base font-semibold">{ALL_TITLE}</h2>
        <span className="text-xs text-fg-secondary">{allCount(points.length)}</span>
      </div>
      <div className="max-h-[440px] overflow-auto [&_[data-slot=table-container]]:overflow-visible">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {[ALL_COLUMNS.object, ALL_COLUMNS.year, ALL_COLUMNS.rateClass].map((title) => (
                <TableHead key={title} className={HEAD}>
                  {title}
                </TableHead>
              ))}
              {[ALL_COLUMNS.price, ALL_COLUMNS.whole, ALL_COLUMNS.pct].map((title) => (
                <TableHead key={title} className={cn(HEAD, "text-right")}>
                  {title}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) =>
              row.me ? (
                <TableRow key="me" data-testid="all-row-me" className="bg-accent-soft font-semibold hover:bg-accent-soft">
                  <TableCell className={NAME_CELL}>
                    <Station className={cn("size-5 border-[5px]", participantBorderClass(no))} />
                    {allMeRow(participant.contractor.title)}
                  </TableCell>
                  <TableCell className="px-2.5 py-1.5">{year}</TableCell>
                  <TableCell className="px-2.5 py-1.5">{offer.tender.rate_class.title}</TableCell>
                  <TableCell
                    data-testid="all-row-me-price"
                    data-sign={sign}
                    className={cn(
                      "px-2.5 py-1.5 text-right tabular-nums",
                      sign > 0 && "text-delta-up",
                      sign < 0 && "text-delta-down"
                    )}
                  >
                    <span title={formatMoney(row.value)}>{formatCellPrice(row.value)}</span>
                  </TableCell>
                  <TableCell data-testid="all-row-me-whole" className={NUM}>
                    {sum === null ? null : <span title={formatMoney(sum)}>{formatShort(sum, { sum: true })}</span>}
                  </TableCell>
                  <TableCell data-testid="all-row-me-pct" className={NUM} />
                </TableRow>
              ) : (
                <TableRow key={row.id} data-testid={`all-row-${row.id}`} data-same-class={row.sameClass}>
                  <TableCell className={NAME_CELL}>
                    <Station className={row.sameClass ? "size-3.5 border-[5px]" : "size-3.5 border-[3px]"} />
                    {row.object}
                  </TableCell>
                  <TableCell className="px-2.5 py-1.5">{row.year}</TableCell>
                  <TableCell className="px-2.5 py-1.5">{row.rateClass}</TableCell>
                  <TableCell className={NUM}>
                    <span title={formatMoney(row.value)}>{formatCellPrice(row.value)}</span>
                  </TableCell>
                  <TableCell data-testid={`all-row-${row.id}-whole`} className={NUM}>
                    {row.whole === null ? null : <span title={formatMoney(row.whole)}>{formatShort(row.whole)}</span>}
                  </TableCell>
                  <TableCell
                    data-testid={`all-row-${row.id}-pct`}
                    className={cn(NUM, row.pct !== null && SIGN_TEXT_CLASS[pctSign(row.pct)])}
                  >
                    {row.pct === null ? null : formatPct(row.pct)}
                  </TableCell>
                </TableRow>
              )
            )}
          </TableBody>
        </Table>
      </div>
    </Card>
  );
}
