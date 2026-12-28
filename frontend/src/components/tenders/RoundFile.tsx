/**
 * «Файл этапа»: что за файл загружен, что стало с расчётной стоимостью, замечания разбора по группам,
 * счётчики распознавания и история загрузок. Саму загрузку и замену ведёт `RoundUploadPanel`.
 */
import { useId, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

import { STATUS_LABEL } from "@/components/imports/jobStatus";
import { Skeleton } from "@/components/ui-domain/Skeleton";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { formatDateTime } from "@/lib/format";
import type { MoneyUnit } from "@/lib/moneyUnit";
import { cn } from "@/lib/utils";
import { useRoundImportJobs } from "@/services/queries";
import type { ImportWarningGroup, RoundImportJob, TenderCard, TenderRoundRow } from "@/types/domain";

import { hasEstimates, pickView, type VatView } from "./biddingModel";
import { Sum, Tag } from "./cardParts";
import { RoundUploadPanel } from "./RoundUploadPanel";
import * as copy from "./tenderCopy";
import { lockReason } from "./tenderLocks";

export interface RoundFileProps {
  card: TenderCard;
  round: TenderRoundRow;
  view: VatView;
  unit: MoneyUnit;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function RoundFile({ card, round, view, unit, open, onOpenChange }: RoundFileProps) {
  const jobsQ = useRoundImportJobs(card.id, round.id);
  const detailsId = useId();
  const jobs = jobsQ.data ?? [];
  const current =
    jobs.find((job) => job.id === round.current_job_id) ?? jobs.find((job) => job.status === "done");
  const loaded = hasEstimates(card, round.id);
  const hasFile = round.current_job_id !== null || loaded;

  const groups = current?.warning_groups ?? [];
  const sum = (names: ImportWarningGroup["group"][]) =>
    groups.filter((g) => names.includes(g.group)).reduce((total, g) => total + g.items.length, 0);
  const need = sum(["money", "vat"]);
  const rest = sum(["card", "names", "file", "other"]);
  const toggle = need > 0 ? copy.moneyNotes(need, rest) : rest > 0 ? copy.fileNotes(rest) : copy.DETAILS_ONLY;

  function baseline(): ReactNode {
    if (round.current_job_id === null) return null;
    if (round.baseline_estimate_id === null) return copy.BASELINE_MISSING;
    const amount = round.baseline_total
      ? pickView(round.baseline_total, view)
      : view === "gross"
        ? round.baseline_total_including_vat
        : null;
    if (amount === null) return copy.BASELINE_NO_VAT;
    return (
      <>
        {copy.BASELINE_PREFIX}
        <Sum amount={amount} unit={unit} view={round.baseline_total ? view : undefined} />
      </>
    );
  }

  function meta(): ReactNode {
    if (!hasFile) return null;
    const at = current?.finished_at ?? current?.created_at;
    const parts: ReactNode[] = [
      at ? copy.loadedAt(formatDateTime(at)) : null,
      current ? copy.rowsCount(current.counters.positions_total) : null,
      baseline(),
    ].filter(Boolean);
    return parts.map((part, index) => (
      <span key={index}>
        {index > 0 && " · "}
        {part}
      </span>
    ));
  }

  return (
    <RoundUploadPanel
      tenderId={card.id}
      roundId={round.id}
      round={round}
      hasEstimates={loaded}
      replaceLock={lockReason(card, "replace_file", { roundId: round.id })}
      // Пока история не пришла, имя берётся из карточки, но только у удачного задания: отвергнутый файл не действует.
      filename={
        hasFile
          ? (current?.filename ?? (round.latest_job?.status === "done" ? round.latest_job.filename : undefined))
          : undefined
      }
      meta={meta()}
      actions={
        jobs.length > 0 ? (
          <Button
            type="button"
            variant="outline"
            aria-expanded={open}
            aria-controls={open ? detailsId : undefined}
            onClick={() => onOpenChange(!open)}
            className="rounded-md px-3 text-base max-[700px]:h-auto max-[700px]:min-h-8 max-[700px]:py-1 max-[700px]:whitespace-normal"
          >
            {toggle}
            <ChevronDown aria-hidden className={cn(!open && "-rotate-90")} />
          </Button>
        ) : undefined
      }
    >
      {jobsQ.isPending && <Skeleton className="mt-3 h-4 w-60" />}
      {open && jobs.length > 0 && (
        <div
          id={detailsId}
          className={cn(
            "mt-3 grid gap-7 border-t border-border-subtle pt-2.5 max-[1000px]:grid-cols-1",
            groups.length > 0 && "grid-cols-[minmax(0,1fr)_330px]",
          )}
        >
          {groups.length > 0 && (
            <div>
              {groups.map((group) => (
                <WarningGroup key={group.group} group={group} />
              ))}
            </div>
          )}
          <div className="max-w-[330px] max-[1000px]:max-w-none">
            {current && <Recognition job={current} />}
            <History jobs={jobs} />
          </div>
        </div>
      )}
    </RoundUploadPanel>
  );
}

function WarningGroup({ group }: { group: ImportWarningGroup }) {
  const [title, note] = copy.WARNING_GROUPS[group.group];
  return (
    <Collapsible data-testid="warning-group" defaultOpen={group.group === "money" || group.group === "vat"}>
      <CollapsibleTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            className="group/warn h-auto w-full flex-wrap justify-start gap-2 rounded-md px-1.5 py-[7px] text-left text-base font-normal whitespace-normal aria-expanded:bg-transparent aria-expanded:hover:bg-muted"
          />
        }
      >
        <ChevronDown aria-hidden className="-rotate-90 group-aria-expanded/warn:rotate-0" />
        <b className="font-semibold">{`${title}: ${group.items.length}`}</b>
        <span className="text-sm text-fg-secondary">{note}</span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="mt-0.5 mb-2.5 grid max-w-[92ch] gap-1.5 pl-[46px] text-sm [overflow-wrap:anywhere] max-[700px]:pl-6">
          {group.items.map((item) => (
            <li key={item.text}>
              {item.text}
              {item.count > 1 && (
                <>
                  {" "}
                  <Tag>{copy.repeated(item.count)}</Tag>
                </>
              )}
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

function Recognition({ job }: { job: RoundImportJob }) {
  return (
    <>
      <h3 className="mb-0.5 text-base font-semibold text-fg">{copy.RECOGNITION_TITLE}</h3>
      <p className="text-sm text-fg-secondary">{copy.RECOGNITION_NOTE}</p>
      <dl className="mt-2 mb-[18px]">
        {(Object.keys(copy.RECOGNITION) as (keyof typeof copy.RECOGNITION)[]).map((key) => (
          <div key={key} className="flex justify-between border-b border-border-subtle py-1">
            <dt className="text-fg-secondary">{copy.RECOGNITION[key]}</dt>
            <dd>{copy.count(job.counters[key])}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

function History({ jobs }: { jobs: RoundImportJob[] }) {
  return (
    <>
      <h3 className="mb-0.5 text-base font-semibold text-fg">{copy.HISTORY_TITLE}</h3>
      <ul aria-label={copy.HISTORY_TITLE} className="grid gap-1 text-sm break-words">
        {jobs.map((job) => (
          <li key={job.id}>
            {`${copy.jobNumber(job.id)} · ${job.filename} · ${formatDateTime(job.created_at)} · ${STATUS_LABEL[job.status].toLowerCase()}`}
            {job.is_current && (
              <>
                , <b className="font-semibold">{copy.HISTORY_CURRENT}</b>
              </>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
