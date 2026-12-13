import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { compareDecimalStrings } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import type { Decimal, OurPriceOffer } from "@/types/domain";

import { formatMoney, pick, type VatView } from "./money";
import { ALL_COLUMNS, ALL_TITLE, allCount, allMeRow } from "./ourPriceCopy";
import { historyPoints, pctSign } from "./verdictModel";

export interface AllContractsTableProps {
  offer: OurPriceOffer;
  vat: VatView;
}

type Row =
  | { me: false; id: number; object: string; year: string; rateClass: string; sameClass: boolean; value: Decimal }
  | { me: true; value: Decimal };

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

  const rows: Row[] = points.map((p) => ({
    me: false,
    id: p.id,
    object: p.object,
    year: String(p.year),
    rateClass: p.rateClass,
    sameClass: p.sameClass,
    value: p.value,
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
      className="rounded-2xl border border-border-subtle bg-surface px-6 pt-5 pb-3 ring-0"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="m-0 text-base font-semibold">{ALL_TITLE}</h2>
        <span className="text-xs text-fg-secondary">{allCount(points.length)}</span>
      </div>
      <div className="max-h-[440px] overflow-auto [&_[data-slot=table-container]]:overflow-visible">
        <Table className="text-[13px]">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {[ALL_COLUMNS.object, ALL_COLUMNS.year, ALL_COLUMNS.rateClass].map((title) => (
                <TableHead key={title} className="sticky top-0 bg-surface px-2.5 py-1.5 text-xs font-medium text-fg-tertiary">
                  {title}
                </TableHead>
              ))}
              <TableHead className="sticky top-0 bg-surface px-2.5 py-1.5 text-right text-xs font-medium text-fg-tertiary">
                {ALL_COLUMNS.price}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) =>
              row.me ? (
                <TableRow key="me" data-testid="all-row-me" className="bg-delta-up-soft font-semibold hover:bg-delta-up-soft">
                  <TableCell className="px-2.5 py-1.5">{allMeRow(participant.contractor.title)}</TableCell>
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
                    {formatMoney(row.value, "")}
                  </TableCell>
                </TableRow>
              ) : (
                <TableRow key={row.id} data-testid={`all-row-${row.id}`} data-same-class={row.sameClass}>
                  <TableCell className="px-2.5 py-1.5">
                    <i
                      aria-hidden="true"
                      className={cn("mr-2 inline-block size-2 rounded-full align-[1px]", row.sameClass ? "bg-accent" : "bg-dot-other")}
                    />
                    {row.object}
                  </TableCell>
                  <TableCell className="px-2.5 py-1.5">{row.year}</TableCell>
                  <TableCell className="px-2.5 py-1.5">{row.rateClass}</TableCell>
                  <TableCell className="px-2.5 py-1.5 text-right tabular-nums">{formatMoney(row.value, "")}</TableCell>
                </TableRow>
              )
            )}
          </TableBody>
        </Table>
      </div>
    </Card>
  );
}
