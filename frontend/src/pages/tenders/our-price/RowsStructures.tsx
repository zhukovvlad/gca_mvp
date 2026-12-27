import { Fragment, type ReactNode } from "react";

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { roundDecimal } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { SectionStructureView, SectionUnpriced } from "@/types/domain";

import { pick, type VatView } from "./money";
import {
  ROWS_NO_COMMENT,
  ROWS_STRUCTURES_HEAD,
  ROWS_STRUCTURES_NONE,
  ROWS_UNPRICED_HEAD,
  rowsRestTitle,
  rowsStructureContracts,
  contractsCount,
  rowsUnpricedTitle,
  sectionPct,
  TABLE_COLUMN,
} from "./ourPriceCopy";
import { Track } from "./offerTableUi";
import { sectionPrice, wholeQuantity } from "./sectionModel";
import { pctSign, SIGN_TEXT_CLASS } from "./verdictModel";

const DASH = "—";
const HEAD = "h-auto border-b border-border-default px-2.5 py-1.5 align-bottom text-xs font-medium text-fg-secondary";
const CELL = "px-2.5 py-2 align-top text-[13px] tabular-nums";

function Frame({ testId, heads, children }: { testId: string; heads: ReactNode; children: ReactNode }) {
  return (
    <div className="max-w-[1080px]">
      <Table data-testid={testId}>
        <TableHeader>
          <TableRow className="hover:bg-transparent">{heads}</TableRow>
        </TableHeader>
        <TableBody>{children}</TableBody>
      </Table>
    </div>
  );
}

/** Раздел «сумма строк», сведённый по видам конструкций. */
export function RowsStructures({ structures, vat }: { structures: SectionStructureView[]; vat: VatView }) {
  return (
    <Frame
      testId="section-structures"
      heads={Object.entries(ROWS_STRUCTURES_HEAD).map(([key, label]) => (
        <Fragment key={key}>
          {key === "pct" && <TableHead className={HEAD}>{TABLE_COLUMN.track}</TableHead>}
          <TableHead className={cn(HEAD, key !== "title" && "text-right")}>{label}</TableHead>
        </Fragment>
      ))}
    >
      {structures.map((item) => {
        const price = pick(item.unit_price, vat);
        const median = pick(item.contracts_median, vat);
        return (
          <TableRow key={item.title}>
            <TableCell className={cn(CELL, "whitespace-normal")}>
              {item.titles.length === 0 ? item.title : rowsRestTitle(item.titles)}
            </TableCell>
            <TableCell className={cn(CELL, "text-right")}>
              {item.volume === null ? DASH : wholeQuantity(item.volume)}
            </TableCell>
            <TableCell className={cn(CELL, "text-right text-fg-secondary")}>
              {item.share === null ? DASH : `${roundDecimal(item.share, 0)} %`}
            </TableCell>
            <TableCell className={cn(CELL, "text-right")}>{price === null ? DASH : sectionPrice(price)}</TableCell>
            <TableCell
              className={cn(CELL, "text-right text-fg-secondary")}
              title={median === null ? undefined : rowsStructureContracts(item.contracts)}
            >
              {median === null ? ROWS_STRUCTURES_NONE : sectionPrice(median)}
              {median !== null && item.contracts > 0 && (
                <span className="block text-sm">{contractsCount(item.contracts)}</span>
              )}
            </TableCell>
            <TableCell className={cn(CELL, "min-w-[120px]")}>
              <Track pct={item.median_pct} />
            </TableCell>
            <TableCell
              className={cn(CELL, "text-right", item.median_pct !== null && SIGN_TEXT_CLASS[pctSign(item.median_pct)])}
            >
              {item.median_pct === null ? null : sectionPct(item.median_pct)}
            </TableCell>
          </TableRow>
        );
      })}
    </Frame>
  );
}

/** Одинаковые подписи одной группы — один раз с числом повторов. */
function counted(titles: string[]): string[] {
  const found = new Map<string, number>();
  for (const title of titles) found.set(title, (found.get(title) ?? 0) + 1);
  return [...found].map(([title, count]) => (count === 1 ? title : `${title} — ${count} шт.`));
}

/** Строки без цены, собранные по примечанию участника; без примечания — последними. */
export function RowsUnpriced({ unpriced }: { unpriced: SectionUnpriced[] }) {
  const groups = new Map<string | null, string[]>();
  for (const row of unpriced) {
    const comment = row.comment?.trim().replace(/\s+/g, " ") || null;
    groups.set(comment, [...(groups.get(comment) ?? []), rowsUnpricedTitle(row.title, row.structure ?? null)]);
  }
  const ordered = [...groups].sort(([a], [b]) => Number(a === null) - Number(b === null));
  return (
    <Frame
      testId="section-unpriced"
      heads={Object.entries(ROWS_UNPRICED_HEAD).map(([key, label]) => (
        <TableHead key={key} className={cn(HEAD, "w-1/2")}>
          {label}
        </TableHead>
      ))}
    >
      {ordered.map(([comment, titles]) => (
        <TableRow key={comment ?? ""}>
          <TableCell className={cn(CELL, "whitespace-normal [overflow-wrap:anywhere]", comment === null && "text-fg-tertiary")}>
            <span title={comment ?? undefined} className="line-clamp-3">
              {comment ?? ROWS_NO_COMMENT}
            </span>
          </TableCell>
          <TableCell className={cn(CELL, "whitespace-normal text-fg-secondary [overflow-wrap:anywhere]")}>
            {counted(titles).map((title) => (
              <span key={title} title={title} className="line-clamp-3">
                {title}
              </span>
            ))}
          </TableCell>
        </TableRow>
      ))}
    </Frame>
  );
}
