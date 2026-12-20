import { Skeleton } from "@/components/ui/skeleton";
import { apiErrorDetail, useWorkPricesContracts } from "@/services/queries";
import type { WorkPriceCardParams, WorkPriceContractDeviation, WorkPriceTypeKey } from "@/types/domain";

import { type PoolGuard, usePoolGuard } from "./useWorkPricesCard";
import { deviationLabel, monthLabel } from "./workPriceFormat";
import {
  CONTRACTS_AS_OTHERS,
  CONTRACTS_EMPTY,
  CONTRACTS_HEAD_CONTRACT,
  CONTRACTS_HEAD_SHARED,
  CONTRACTS_LOAD_FAILED,
  POOL_CHANGED,
  contractsLead,
  contractTip,
  EARLY_LEAD,
  EARLY_NONE,
  sharedWord,
} from "./workPricesCopy";
import { workTypeColor } from "./workTypeColor";

/** Полоса отклонения: −50 % … +50 % — от края до края; дальше — упирается в край. */
const LIMIT = 0.5;
const CROW =
  "grid items-center gap-4 py-0.5 text-[13px] md:grid-cols-[minmax(180px,1fr)_minmax(320px,2.2fr)_56px_120px] max-md:grid-cols-[1fr_64px]";

function position(deviation: number): number {
  return 50 + Math.max(-1, Math.min(1, deviation / LIMIT)) * 50;
}

function who(row: WorkPriceContractDeviation): string {
  const ref = row.contract;
  return [ref.object_title, ref.contractor_title, ref.number, ref.month === null ? null : monthLabel(ref.month)]
    .filter((part) => part !== null && part !== "")
    .join(", ");
}

/**
 * Вкладка «Договоры» (дизайн §6.5): кто дороже, кто дешевле в тех же вариантах работ — отклонение договора от
 * остальных договоров того же вида, полоса −50…+50 %, число общих вариантов. Договоры, у которых общих вариантов
 * меньше трёх, — одной строкой внизу («сравнивать рано»). Отклонения приходят с сервера, считаются без НДС.
 */
export function ContractsTab({
  familyId,
  params,
  guard,
  typeOrder,
  notNet,
  adjusted,
  filterNote,
}: {
  familyId: number;
  params: WorkPriceCardParams;
  guard: PoolGuard;
  typeOrder: readonly WorkPriceTypeKey[];
  /** Показан режим НДС не «Без НДС»: подпись напоминает, что отклонения без НДС. */
  notNet: boolean;
  adjusted: boolean;
  filterNote: string;
}) {
  const contractsQ = useWorkPricesContracts(familyId, params);
  const { stale } = usePoolGuard(guard, contractsQ);
  const data = contractsQ.data;
  return (
    <div data-testid="contracts-tab">
      <div className="px-6 pt-[18px] pb-1 text-[13px] text-fg-secondary" data-testid="contracts-lead">
        {contractsLead(notNet, adjusted, filterNote)}
      </div>
      {stale ? (
        <p role="alert" className="px-6 py-4 text-[13px] text-fg-secondary">
          {POOL_CHANGED}
        </p>
      ) : data === undefined ? (
        contractsQ.isError ? (
          <p role="alert" className="px-6 py-4 text-[13px] text-fg-secondary">
            {apiErrorDetail(contractsQ.error) ?? CONTRACTS_LOAD_FAILED}
          </p>
        ) : (
          <div className="flex flex-col gap-2 px-6 py-4" data-testid="contracts-skeleton">
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="h-5 w-full" />
            ))}
          </div>
        )
      ) : data.contracts.length === 0 && data.early.length === 0 ? (
        <p className="px-6 py-4 text-[13px] text-fg-secondary">{CONTRACTS_EMPTY}</p>
      ) : (
        <div className="px-6 pt-0.5 pb-3.5">
          <div className={`${CROW} mb-1 border-b border-border-default pt-1 pb-1.5 text-xs text-fg-secondary`}>
            <span>{CONTRACTS_HEAD_CONTRACT}</span>
            <div className="relative h-4 text-[11px] text-fg-tertiary max-md:hidden">
              {[-0.25, 0, 0.25].map((v) => (
                <span key={v} className="absolute -translate-x-1/2" style={{ left: `${position(v)}%` }}>
                  {v === 0 ? CONTRACTS_AS_OTHERS : deviationLabel(String(v))}
                </span>
              ))}
            </div>
            <span className="max-md:hidden" />
            <span className="text-right max-md:hidden">{CONTRACTS_HEAD_SHARED}</span>
          </div>
          {data.contracts.map((row) => {
            const deviation = Number(row.deviation);
            const up = deviation >= 0;
            const percent = deviationLabel(row.deviation);
            return (
              <div
                key={row.contract_id}
                data-testid="contract-row"
                className={`${CROW} hover:bg-surface-hover`}
                title={contractTip(who(row), row.shared, percent.replace(/^[+\u2212]/, ""), up)}
              >
                <div className="flex items-baseline gap-2 leading-[1.35]">
                  <span
                    aria-hidden
                    className="size-2 flex-none -translate-y-px rounded-full"
                    style={{ background: workTypeColor(row.work_type_id, typeOrder) }}
                  />
                  <span>{row.contract.object_title}</span>
                </div>
                <div className="relative h-5 max-md:hidden" aria-hidden>
                  {[-0.25, 0.25].map((v) => (
                    <span key={v} className="absolute top-0 bottom-0 w-px bg-border-subtle" style={{ left: `${position(v)}%` }} />
                  ))}
                  <span className="absolute -top-1 -bottom-1 left-1/2 w-px bg-border-strong" />
                  {up ? (
                    <span
                      className="absolute top-[5px] h-2.5 rounded-r bg-delta-up-bar"
                      style={{ left: "50%", width: `${position(deviation) - 50}%` }}
                    />
                  ) : (
                    <span
                      className="absolute top-[5px] h-2.5 rounded-l bg-info"
                      style={{ left: `${position(deviation)}%`, width: `${50 - position(deviation)}%` }}
                    />
                  )}
                </div>
                <div className="text-right font-semibold tabular-nums" data-testid="contract-deviation">
                  {percent}
                </div>
                <div className="text-right text-xs text-fg-secondary tabular-nums">{row.shared}</div>
              </div>
            );
          })}
          {data.early.length > 0 && (
            <p
              data-testid="contracts-early"
              className="mt-2 border-t border-border-subtle pt-2 text-xs text-fg-tertiary"
            >
              {EARLY_LEAD}
              {data.early.map((row, index) => (
                <span key={row.contract_id} title={who(row)}>
                  {index > 0 && "; "}
                  {row.contract.object_title}{" "}
                  <span className="text-fg-secondary">
                    (
                    {row.deviation !== null && row.shared > 0
                      ? `${deviationLabel(row.deviation)} в ${row.shared} ${sharedWord(row.shared)}`
                      : EARLY_NONE}
                    )
                  </span>
                </span>
              ))}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
