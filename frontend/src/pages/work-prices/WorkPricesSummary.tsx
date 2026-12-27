import type { ReactNode } from "react";

import type { WorkPricesSummary as Summary } from "@/types/domain";

import { count } from "./workPriceFormat";
import {
  byTypesNote,
  dominantNote,
  KPI_CONTRACTS,
  KPI_FAMILIES,
  KPI_FAMILIES_NOTE,
  KPI_LINES,
  NO_PERCENT,
  singleTypeNote,
} from "./workPricesCopy";

function Tile({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="border-l border-border-default px-6 py-3.5 first:border-l-0 max-md:border-t max-md:border-l-0 max-md:first:border-t-0">
      <div className="text-[13px] font-medium text-fg">{label}</div>
      {children}
    </div>
  );
}

function Meter({ percent }: { percent: number }) {
  return (
    <div className="mt-2.5 h-2 overflow-hidden rounded-full" style={{ background: "var(--work-plate-meter)" }}>
      <i className="block h-full rounded-full" style={{ width: `${percent}%`, background: "var(--work-type-1)" }} />
    </div>
  );
}

const BIG = "mt-2 text-[44px] leading-none font-semibold tracking-[-0.03em]";
const NOTE = "mt-1 text-xs text-fg-secondary";

/**
 * Сводка списка на тёмной плите (дизайн §6.2, §6.6): семьи с обычной ценой, доля строк смет под ней и
 * договоры в истории. Покрытие считается по видам на сервере; здесь только показ счётчиков (не денег).
 */
export function WorkPricesSummary({ summary }: { summary: Summary }) {
  const familiesPercent =
    summary.families_total === 0 ? 0 : (summary.families_with_usual / summary.families_total) * 100;
  const linesPercent = summary.lines_total === 0 ? null : Math.round((summary.lines_under_usual * 100) / summary.lines_total);
  const contracts = summary.contracts_by_type.reduce((sum, type) => sum + type.contracts, 0);
  return (
    <section data-testid="work-prices-summary" className="work-plate grid rounded-xl py-1.5 md:grid-cols-3">
      <Tile label={KPI_FAMILIES}>
        <div className={BIG} data-testid="kpi-families">
          {count(summary.families_with_usual)} <small className="text-sm tracking-normal">из {count(summary.families_total)}</small>
        </div>
        <Meter percent={familiesPercent} />
        <div className={NOTE}>{KPI_FAMILIES_NOTE}</div>
      </Tile>
      <Tile label={KPI_LINES}>
        <div className={BIG} data-testid="kpi-lines">
          {linesPercent === null ? NO_PERCENT : <>{linesPercent}&#8239;%</>}
        </div>
        <Meter percent={linesPercent ?? 0} />
        <div className={NOTE}>
          {count(summary.lines_under_usual)} из {count(summary.lines_total)} строк работ
        </div>
      </Tile>
      <Tile label={KPI_CONTRACTS}>
        <div className={BIG} data-testid="kpi-contracts">{count(contracts)}</div>
        <div className={`${NOTE} mt-3`} data-testid="kpi-contracts-note">
          {contractsNote(summary)}
        </div>
      </Tile>
    </section>
  );
}

/** Кто держит большинство договоров и как они делятся по видам: предложения через точку. */
function contractsNote(summary: Summary): string {
  const types = summary.contracts_by_type;
  const parts: string[] = [];
  if (summary.dominant !== null) parts.push(dominantNote(summary.dominant.contractor_title, summary.dominant.contracts));
  if (types.length > 1) parts.push(byTypesNote(types));
  if (types.length === 1) parts.push(singleTypeNote(types[0].title));
  return parts.join(". ");
}
