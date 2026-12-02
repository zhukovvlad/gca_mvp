import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { FilePlus2, Gavel, Loader2 } from "lucide-react";

import { ContractFormDialog } from "@/components/contracts/ContractFormDialog";
import { EmptyState } from "@/components/ui-domain/EmptyState";
import { MoneyCell } from "@/components/ui-domain/MoneyCell";
import { StatusPill, type StatusTone } from "@/components/ui-domain/StatusPill";
import { Surface } from "@/components/ui-domain/Surface";
import { Button, buttonVariants } from "@/components/ui/button";
import { formatDate, pluralRu } from "@/lib/format";
import { cn } from "@/lib/utils";
import { isTerminal } from "@/services/jobPolling";
import { useImportJob, useTakeAwardKp, useTender } from "@/services/queries";
import {
  TERMINAL_JOB_STATUSES,
  type ObjectCard,
  type ObjectCardContract,
  type ObjectCardTender,
} from "@/types/domain";

import { groupObjectWorks, historyLine, tenderStateLabel } from "./objectWorks";

const IMPORTING = "Смета импортируется…";
const TAKE_KP = "Взять смету из КП победителя";
const NO_WORK_TYPE = "Вид работ не указан";

const STATE_TONE: Record<ObjectCardTender["state"], StatusTone> = {
  running: "info",
  awarded: "success",
  not_concluded: "warning",
};

/**
 * «Работы на объекте» (спека «Объект первым» §4.3): группы по виду работ, в них тендеры с их
 * договорами и договоры без тендера. Кнопки записи — только admin.
 */
export function ObjectWorksSection({
  card,
  isAdmin,
  onCreateTender,
  onCreateContract,
}: {
  card: ObjectCard;
  isAdmin: boolean;
  onCreateTender: () => void;
  onCreateContract: () => void;
}) {
  const groups = groupObjectWorks(card);
  const [createFor, setCreateFor] = useState<ObjectCardTender | null>(null);

  return (
    <section className="mt-6">
      <h2 className="text-sm font-medium text-fg-secondary">Работы на объекте</h2>

      {groups.length === 0 ? (
        <EmptyState
          className="mt-3"
          title="Работ на объекте пока нет"
          action={
            isAdmin && (
              <div className="flex flex-wrap justify-center gap-2">
                <Button onClick={onCreateTender}>
                  <Gavel className="size-4" /> Новый тендер
                </Button>
                <Button variant="outline" onClick={onCreateContract}>
                  <FilePlus2 className="size-4" /> Новый договор
                </Button>
              </div>
            )
          }
        />
      ) : (
        <div className="mt-3 space-y-4">
          {groups.map((group) => {
            const contractsCount =
              group.contracts.length + group.tenders.reduce((n, t) => n + t.contracts.length, 0);
            return (
              <Surface
                key={group.key ?? "none"}
                padding="none"
                data-testid={`work-group-${group.key ?? "none"}`}
              >
                <div className="flex flex-wrap items-baseline gap-3 border-b border-border-subtle px-4 py-3">
                  <h3 className="text-sm font-medium text-fg">{group.title ?? NO_WORK_TYPE}</h3>
                  <span className="text-xs text-fg-tertiary">
                    {group.tenders.length} тендер{pluralRu(group.tenders.length)} · {contractsCount}{" "}
                    договор{pluralRu(contractsCount)}
                  </span>
                </div>
                <div className="divide-y divide-border-subtle">
                  {group.tenders.map(({ tender, contracts }) => (
                    <div key={tender.id} data-testid={`tender-group-${tender.id}`}>
                      <TenderRow
                        tender={tender}
                        isAdmin={isAdmin}
                        onCreateContract={() => setCreateFor(tender)}
                      />
                      {contracts.map((contract) => (
                        <ContractRow
                          key={contract.id}
                          contract={contract}
                          objectId={card.object.id}
                          isAdmin={isAdmin}
                          nested
                        />
                      ))}
                    </div>
                  ))}
                  {group.contracts.map((contract) => (
                    <ContractRow
                      key={contract.id}
                      contract={contract}
                      objectId={card.object.id}
                      isAdmin={isAdmin}
                    />
                  ))}
                </div>
              </Surface>
            );
          })}
        </div>
      )}

      {createFor && (
        <AwardContractDialog
          tender={createFor}
          object={card.object}
          onClose={() => setCreateFor(null)}
        />
      )}
    </section>
  );
}

function TenderRow({
  tender,
  isAdmin,
  onCreateContract,
}: {
  tender: ObjectCardTender;
  isAdmin: boolean;
  onCreateContract: () => void;
}) {
  const needsContract = tender.state === "awarded" && tender.award?.contract_id === null;

  return (
    <div data-testid={`tender-row-${tender.id}`} className="px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <Link
          to={`/tenders/${tender.id}`}
          className="text-sm font-medium text-accent-text hover:underline"
        >
          {tender.tender_number}
        </Link>
        <span className="min-w-0 flex-1 text-sm text-fg">{tender.title}</span>
        <span className="text-xs text-fg-tertiary">этапов {tender.rounds_count}</span>
        <StatusPill tone={STATE_TONE[tender.state]} label={tenderStateLabel(tender)} />
        {tender.award && (
          <span className="text-sm text-fg-secondary">{tender.award.contractor_title}</span>
        )}
        <Link
          to={`/tenders/${tender.id}`}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          Открыть тендер
        </Link>
        {isAdmin && needsContract && (
          <Button size="sm" onClick={onCreateContract}>
            Завести договор
          </Button>
        )}
      </div>
      {tender.history.map((h) => (
        <p key={`${h.stage_no}-${h.contractor_title}`} className="mt-1 text-xs text-fg-tertiary">
          {historyLine(h)}
        </p>
      ))}
    </div>
  );
}

function ContractRow({
  contract,
  objectId,
  isAdmin,
  nested = false,
}: {
  contract: ObjectCardContract;
  objectId: number;
  isAdmin: boolean;
  /** Договор тендера — со сдвигом под строкой тендера. */
  nested?: boolean;
}) {
  const take = useTakeAwardKp();
  const inFlight = useRef(false);
  const [startedJobId, setStartedJobId] = useState<number | undefined>();

  // Задание ждёт карточка по `import_job` из своего ответа, а не по состоянию мутации: ожидание
  // переживает перезагрузку страницы и вход из списка. Только что запущенное задание — запасной
  // источник, пока карточка не перечитана.
  const job = contract.import_job;
  const cardJobActive = job !== null && !TERMINAL_JOB_STATUSES.includes(job.status);
  const watchedId = cardJobActive ? job.id : startedJobId;
  const jobQ = useImportJob(watchedId, { objectId });
  const importing = take.isPending || (watchedId !== undefined && !isTerminal(jobQ.data));

  const failed =
    !importing && contract.estimates_count === 0 && job !== null && job.status === "error";

  function takeKp() {
    if (inFlight.current) return;
    inFlight.current = true;
    take.mutate(contract.id, {
      onSuccess: ({ job: started }) => setStartedJobId(started.id),
      onSettled: () => {
        inFlight.current = false;
      },
    });
  }

  return (
    <div
      data-testid={`contract-row-${contract.id}`}
      className={cn("flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3", nested && "bg-surface-sunken pl-8")}
    >
      <Link
        to={`/contracts/${contract.id}`}
        className="text-sm font-medium text-accent-text hover:underline"
      >
        {contract.contract_number}
      </Link>
      <span className="min-w-0 flex-1 text-sm text-fg-secondary">{contract.contractor_title}</span>
      {contract.estimates_count === 0 && <StatusPill tone="warning" label="сметы нет" />}
      <MoneyCell value={contract.total_amount} />
      <span className="text-xs text-fg-tertiary">{contract.rate_class_title}</span>
      <span className="text-xs text-fg-tertiary tabular-nums">{formatDate(contract.signed_date)}</span>
      <Link
        to={`/contracts/${contract.id}`}
        className={buttonVariants({ variant: "outline", size: "sm" })}
      >
        Карточка договора
      </Link>
      <Link
        to={`/contracts/${contract.id}/passport`}
        className={buttonVariants({ variant: "outline", size: "sm" })}
      >
        Паспорт
      </Link>
      {importing && (
        <span className="inline-flex items-center gap-1.5 text-xs text-fg-secondary">
          <Loader2 className="size-3.5 animate-spin" aria-hidden /> {IMPORTING}
        </span>
      )}
      {failed && (
        <span role="alert" className="basis-full text-xs text-danger-text">
          Импорт сметы не удался{job?.error_text ? `: ${job.error_text}` : ""}
        </span>
      )}
      {isAdmin && contract.can_take_award_kp && !importing && (
        <Button size="sm" onClick={takeKp}>
          {TAKE_KP}
        </Button>
      )}
    </div>
  );
}

/**
 * «Завести договор» по отметке победителя: форме нужна вся отметка (подрядчик, ИНН, итог КП), а
 * в ответе карточки объекта её нет — поэтому карточка тендера читается, когда форма просится.
 */
function AwardContractDialog({
  tender,
  object,
  onClose,
}: {
  tender: ObjectCardTender;
  object: { id: number; title: string };
  onClose: () => void;
}) {
  const tenderQ = useTender(tender.id);
  const award = tenderQ.data?.award ?? null;
  if (!award) return null;

  return (
    <ContractFormDialog
      open
      onOpenChange={(next) => !next && onClose()}
      fromAward={{
        tenderId: tender.id,
        tenderNumber: tender.tender_number,
        award,
        objectId: object.id,
        objectTitle: object.title,
        workType: tender.work_type,
      }}
    />
  );
}
