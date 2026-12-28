import { exactMoney, formatPctValue } from "@/components/tenders/biddingModel";
import { ExactTip } from "@/components/tenders/cardParts";
import { Button } from "@/components/ui/button";
import { compareDecimalStrings } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import type { Decimal, StageSummary, StageSummaryRow } from "@/types/domain";

import * as copy from "./cellCopy";
import { pickAmount, printedView, type VatView } from "./moneyView";
import { signClass, signedAmount, topContributions } from "./summaryModel";

/** Вывод под линией этапов: сколько дал торг и какие статьи сдвинули сумму сильнее всего. */

const BIG_CLASS = "block text-[34px] leading-tight font-medium max-[1340px]:text-[29px]";

function caption({ display }: StageSummary, view: VatView) {
  const rates = display.rates_by_column.filter((rate): rate is Decimal => rate !== null);
  if (view === "gross") return copy.grossCaption(rates[0] ?? null);
  if (display.reason !== "mixed_rates") return copy.NET_CAPTION;
  const distinct = [...new Set(rates)].sort((a, b) => compareDecimalStrings(a, b) ?? 0);
  return copy.mixedCaption(distinct);
}

function Amount({ value, view }: { value: { net: Decimal; shown: Decimal | null }; view: VatView }) {
  const amount = pickAmount(value, view)!;
  const { text, sign } = signedAmount(amount);
  return (
    <span className={signClass(sign)}>
      <ExactTip exact={exactMoney(amount, printedView(value, view))}>{text}</ExactTip>
    </span>
  );
}

function Bargain({ summary, view }: { summary: StageSummary; view: VatView }) {
  const change = summary.kpi.first_to_last;
  const from = summary.columns[0].stage_no;
  const to = summary.columns[summary.columns.length - 1].stage_no;
  const amount = change.amount !== null && pickAmount(change.amount, view) !== null ? change.amount : null;

  let body;
  if (change.kind === "percent" && change.pct !== null) {
    const pct = formatPctValue(change.pct);
    body = (
      <>
        <span className={cn(BIG_CLASS, pct.tone && signClass(pct.tone === "up" ? 1 : -1))}>{pct.text}</span>
        {amount && (
          <span className="block text-md font-semibold">
            <Amount value={amount} view={view} />
          </span>
        )}
      </>
    );
  } else if (amount) {
    body = (
      <>
        <span className={BIG_CLASS}>
          <Amount value={amount} view={view} />
        </span>
        <span className="block text-sm text-fg-secondary">{copy.noPercent(from)}</span>
      </>
    );
  } else {
    body = (
      <>
        <span className={cn(BIG_CLASS, "text-fg-tertiary")}>{copy.NOT_COUNTABLE}</span>
        <span className="block text-sm text-fg-secondary">{copy.NOT_COUNTABLE_WHY}</span>
      </>
    );
  }

  return (
    <div data-testid="bargain">
      <h2 className="text-base font-normal text-fg-secondary">{copy.bargainTitle(from, to)}</h2>
      {body}
      <span className="block text-sm text-fg-secondary">{caption(summary, view)}</span>
    </div>
  );
}

function Movers({
  title,
  testId,
  rows,
  view,
  onJump,
}: {
  title: string;
  testId: string;
  rows: StageSummaryRow[];
  view: VatView;
  onJump: (categoryId: number) => void;
}) {
  return (
    <div data-testid={testId} className="min-w-0">
      <h2 className="mb-0.5 text-base font-semibold text-fg">{title}</h2>
      <ul>
        {rows.map((row) => (
          <li
            key={row.work_category_id}
            className="flex items-baseline justify-between gap-3 border-b border-border-subtle py-1 last:border-0"
          >
            <Button
              type="button"
              variant="link"
              onClick={() => row.work_category_id !== null && onJump(row.work_category_id)}
              className="h-auto min-h-6 min-w-0 shrink justify-start p-0 text-left text-base font-normal whitespace-normal text-fg underline"
            >
              {row.title}
            </Button>
            <span className="flex-none font-semibold whitespace-nowrap">
              {pickAmount(row.contribution.value, view) !== null && <Amount value={row.contribution.value!} view={view} />}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function SummaryOutcome({
  summary,
  view,
  onJump,
}: {
  summary: StageSummary;
  view: VatView;
  onJump: (categoryId: number) => void;
}) {
  const { down, up } = topContributions(summary);
  return (
    <div className="mt-4 grid grid-cols-[260px_repeat(2,minmax(0,1fr))] gap-x-10 gap-y-3.5 border-t border-border-subtle pt-3.5 max-[1340px]:grid-cols-[220px_repeat(2,minmax(0,1fr))] max-[1340px]:gap-x-[26px] max-[1000px]:grid-cols-1">
      <Bargain summary={summary} view={view} />
      {down.length > 0 && (
        <Movers title={copy.TOP_DOWN} testId="movers-down" rows={down} view={view} onJump={onJump} />
      )}
      {up.length > 0 && <Movers title={copy.TOP_UP} testId="movers-up" rows={up} view={view} onJump={onJump} />}
    </div>
  );
}
