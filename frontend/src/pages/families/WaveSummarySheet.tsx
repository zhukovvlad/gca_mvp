import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";

import { Skeleton } from "@/components/ui-domain/Skeleton";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { formatUsd } from "@/lib/format";
import { RecalcOverlay } from "@/pages/tenders/our-price/RecalcOverlay";
import { SAVING_LABEL } from "@/pages/tenders/our-price/ourPriceCopy";
import {
  apiErrorCode,
  apiErrorContext,
  useUnits,
  useWaveRollback,
  useWaveRollbackPreview,
  useWaveSummary,
} from "@/services/queries";
import type { WaveCounts, WaveRollbackReason, WaveSummary } from "@/types/domain";

import { clockOf, dayMonthOf } from "./clock";
import { pluralRu } from "./labels";
import { EXPANDED_LABEL, scopeLineOf } from "./waveScope";

const PREVIEW_CHANGED_NOTICE =
  "Набор записей изменился, пока окно было открыто. Проверьте новые числа и подтвердите ещё раз.";

const LINK_CLASS = "text-[12.5px] text-accent-text underline underline-offset-4 hover:text-accent-hover";

const numberText = (n: number) => n.toLocaleString("ru-RU");

/** Что сделала правка справочника: подпись события волны (`family_*` в журнале событий). */
function editText(type: string, title: string | null): string {
  const name = title === null ? "" : ` «${title}»`;
  switch (type) {
    case "family_activated":
      return title === null ? "новая семья" : `новая${name}`;
    case "family_updated":
      return `изменена${name}`;
    case "family_archived":
      return `архивирована${name}`;
    case "family_merged":
      return `слита${name}`;
    default:
      return `правка${name}`;
  }
}

/** «правки семей 04.12, 13:41–13:56: новая «…», изменена «…»» — повод из `edits` (макет, «Повод»). */
function reasonText(summary: WaveSummary): string | null {
  if (summary.edits.length === 0) return null;
  const stamps = summary.edits.map((edit) => new Date(edit.created_at).getTime()).sort((a, b) => a - b);
  const first = new Date(stamps[0]).toISOString();
  const last = new Date(stamps[stamps.length - 1]).toISOString();
  const span = clockOf(first) === clockOf(last) ? clockOf(first) : `${clockOf(first)}–${clockOf(last)}`;
  const parts = summary.edits.map((edit) => editText(edit.event_type, edit.family_title));
  return `правки семей ${dayMonthOf(first)}, ${span}: ${parts.join(", ")}`;
}

/** Время работы волны: «ЧЧ:ММ–ЧЧ:ММ», пока идёт — «с ЧЧ:ММ, ещё идёт», не начиналась — так и сказано. */
function durationText(summary: WaveSummary): string {
  if (summary.started_at === null) return "ещё не начиналась";
  if (summary.finished_at === null) return `с ${clockOf(summary.started_at)}, ещё идёт`;
  return `${clockOf(summary.started_at)}–${clockOf(summary.finished_at)}`;
}

/** Причина, по которой откат недопустим (спека §6.7): текст рядом с неактивной кнопкой. */
function rollbackReasonText(reason: WaveRollbackReason | null, count: number): string {
  switch (reason) {
    case "held":
      return `${numberText(count)} ${pluralRu(count, "запрос ждёт", "запроса ждут", "запросов ждут")} решения по приватности`;
    case "unapplied":
      return `Есть неприменённые ответы: ${numberText(count)}`;
    default:
      return "Волна ещё работает";
  }
}

interface Outcome {
  key: string;
  count: number;
  label: string;
  note?: string;
  links?: ReactNode;
}

interface OutcomeLinks {
  waveId: number;
  unitParam: string;
  doubtsHref: string;
  onNavigate: () => void;
}

function OutcomeLink({ to, label, ariaLabel, onNavigate }: { to: string; label: string; ariaLabel?: string; onNavigate: () => void }) {
  return (
    <Link to={to} aria-label={ariaLabel} onClick={onNavigate} className={LINK_CLASS}>
      {label}
    </Link>
  );
}

/** Строки исходов по макету; не из макета (нулевые) не печатаются. */
function outcomesOf(counts: WaveCounts, links: OutcomeLinks): Outcome[] {
  const { waveId, unitParam, doubtsHref, onNavigate } = links;
  const queueHref = (queue: "list" | "change") => `/families?tab=suggestions&queue=${queue}&unit=${unitParam}`;
  const toJournal = (
    <OutcomeLink to={`/families?tab=journal&wave=${waveId}`} label="в журнал" onNavigate={onNavigate} />
  );
  const queuedParts: string[] = [];
  if (counts.queued_no_family > 0) queuedParts.push(`${counts.queued_no_family} без семьи`);
  if (counts.queued_objection > 0) {
    queuedParts.push(
      `${counts.queued_objection} ${pluralRu(counts.queued_objection, "уверенное возражение", "уверенных возражения", "уверенных возражений")} закреплённому`
    );
  }
  const pinnedNote =
    counts.pinned > 0
      ? `, плюс ${counts.pinned} ${pluralRu(counts.pinned, "закреплённый", "закреплённых", "закреплённых")}, которых касалась правка`
      : "";

  const rows: Array<Outcome | null> = [
    { key: "checked", count: counts.checked, label: "проверено", note: `все контексты без семьи и с незакреплённой семьёй${pinnedNote}` },
    { key: "assigned", count: counts.assigned, label: "семья назначена", note: "контексты без семьи", links: toJournal },
    { key: "changed", count: counts.changed, label: "семья сменена", note: "незакреплённые, уверенность ≥ 0,95", links: toJournal },
    counts.pending > 0
      ? { key: "pending", count: counts.pending, label: "ждёт смены", note: "у контекста есть вариант: семья сменится, когда запишутся значения новой", links: (
          <OutcomeLink to={`/families?tab=journal&wave=${waveId}`} label="показать" onNavigate={onNavigate} />
        ) }
      : null,
    {
      key: "queued",
      count: counts.queued,
      label: "в очереди у вас",
      note: queuedParts.join(", ") || undefined,
      links: (
        <>
          {counts.queued_no_family > 0 && (
            <OutcomeLink to={queueHref("list")} label="к очереди" ariaLabel="к очереди «Семья из списка»" onNavigate={onNavigate} />
          )}
          {counts.queued_objection > 0 && (
            <OutcomeLink to={queueHref("change")} label="к очереди" ariaLabel="к очереди «Смена семьи»" onNavigate={onNavigate} />
          )}
        </>
      ),
    },
    {
      key: "doubt",
      count: counts.doubt,
      label: "ИИ сомневается",
      note: "семья осталась прежней, ИИ предлагал другую ниже порога",
      links: <OutcomeLink to={doubtsHref} label="отбор в журнале" onNavigate={onNavigate} />,
    },
    counts.yielded > 0
      ? { key: "yielded", count: counts.yielded, label: "уступил вашему решению", note: "у контекста уже ждёт ваша смена семьи" }
      : null,
    counts.unapplied > 0
      ? { key: "unapplied", count: counts.unapplied, label: "ещё не применено", note: "правило применимо, ответ применится на ближайшем проходе" }
      : null,
    counts.stale > 0
      ? { key: "stale", count: counts.stale, label: "ответ устарел", note: "после ответа список семей или конфигурация сменились" }
      : null,
    counts.unfit > 0
      ? { key: "unfit", count: counts.unfit, label: "семья не подошла", note: "ИИ предложил семью, которая этому контексту не подходит" }
      : null,
    counts.held > 0
      ? { key: "held", count: counts.held, label: "ждут решения по приватности", note: "задания в очереди «Ошибки»" }
      : null,
    counts.sending > 0 ? { key: "sending", count: counts.sending, label: "в очереди на отправку" } : null,
    counts.budget_wait > 0 ? { key: "budget", count: counts.budget_wait, label: "ждут бюджета" } : null,
    { key: "confirmed", count: counts.confirmed, label: "без изменений", note: "ИИ подтвердил прежнюю семью" },
  ];
  return rows.filter((row): row is Outcome => row !== null);
}

function OutcomeRow({ outcome, head }: { outcome: Outcome; head: boolean }) {
  const zero = outcome.count === 0;
  return (
    <div
      data-testid="wave-outcome"
      data-outcome={outcome.key}
      className={`grid grid-cols-[56px_minmax(0,1fr)_auto] items-baseline gap-3 border-t border-border-subtle px-1 py-2 first:border-t-0 ${
        head ? "rounded-md bg-muted font-medium" : ""
      } ${zero ? "text-fg-tertiary" : "text-fg"}`}
    >
      <span className="text-right text-base font-semibold tabular-nums">{numberText(outcome.count)}</span>
      <span className="min-w-0">
        <span className="text-[13px]">{outcome.label}</span>
        {outcome.note !== undefined && (
          <small className="block text-[12px] font-normal text-fg-secondary">{outcome.note}</small>
        )}
      </span>
      <span className="flex flex-wrap justify-end gap-x-3">{outcome.links}</span>
    </div>
  );
}

interface RollbackDialogProps {
  open: boolean;
  waveId: number;
  unitLabel: string;
  rollback: ReturnType<typeof useWaveRollback>;
  onClose: () => void;
}

/** Окно отката: числа предпросмотра и подтверждение по `preview_hash` показанного предпросмотра. */
function RollbackDialog({ open, waveId, unitLabel, rollback, onClose }: RollbackDialogProps) {
  const preview = useWaveRollbackPreview();
  const { mutate: requestPreview, reset: resetPreview } = preview;
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    requestPreview(waveId);
    return () => resetPreview();
  }, [open, waveId, requestPreview, resetPreview]);

  function handleConfirm() {
    if (!preview.data) return;
    rollback.mutate(
      { waveId, previewHash: preview.data.preview_hash },
      {
        onSuccess: (result) => {
          setNotice(null);
          toast.success(
            `Откат выполнен: прежние семьи вернулись у ${numberText(result.undone)} ${pluralRu(result.undone, "контекста", "контекстов", "контекстов")}.`
          );
          onClose();
        },
        onError: (error) => {
          if (apiErrorCode(error) !== "preview_changed") return;
          setNotice(PREVIEW_CHANGED_NOTICE);
          requestPreview(waveId);
        },
      }
    );
  }

  function handleOpenChange(next: boolean) {
    if (next) return;
    setNotice(null);
    onClose();
  }

  const busyContext =
    preview.isError && apiErrorCode(preview.error) === "wave_rollback_busy"
      ? apiErrorContext<{ reason: WaveRollbackReason | null; count: number }>(preview.error)
      : undefined;
  const data = preview.data;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{`Откатить волну ${unitLabel}?`}</DialogTitle>
          <DialogDescription>
            Прежние семьи вернутся и закрепятся: следующие волны их не изменят, пока вы не открепите. Ваши более
            поздние решения откат не трогает.
          </DialogDescription>
        </DialogHeader>

        {notice && (
          <p role="status" className="rounded-md border border-warning-border bg-warning-soft px-3 py-2 text-sm text-warning-text">
            {notice}
          </p>
        )}

        {busyContext !== undefined && (
          <p role="alert" className="text-sm text-danger-text">
            {rollbackReasonText(busyContext.reason, busyContext.count)}
          </p>
        )}

        {preview.isError && busyContext === undefined && (
          <p role="alert" className="text-sm text-danger-text">
            Не удалось получить предпросмотр. Закройте окно и откройте его заново.
          </p>
        )}

        {preview.isPending && !data && !preview.isError && <Skeleton className="h-20 w-full" />}

        {data && (
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 text-sm">
            <dt className="text-fg-secondary">Вернём прежние семьи</dt>
            <dd className="text-right font-medium tabular-nums">{numberText(data.undone)}</dd>
            <dt className="text-fg-secondary">Не тронем: вы правили после волны</dt>
            <dd className="text-right font-medium tabular-nums">{numberText(data.locked_human)}</dd>
            <dt className="text-fg-secondary">Не тронем: более поздний ответ ИИ</dt>
            <dd className="text-right font-medium tabular-nums">{numberText(data.locked_later_ai)}</dd>
            <dt className="text-fg-secondary">Не тронем: состояние контекста изменилось</dt>
            <dd className="text-right font-medium tabular-nums">{numberText(data.locked_state_changed)}</dd>
          </dl>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)}>
            Отмена
          </Button>
          <Button
            variant="destructive"
            disabled={preview.isPending || !data || rollback.isPending}
            loading={rollback.isPending}
            onClick={handleConfirm}
          >
            Откатить
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface WaveSummarySheetProps {
  /** Волна, чья сводка открыта; `null` — панель закрыта и запросов нет. */
  waveId: number | null;
  onClose: () => void;
}

/**
 * Сводка волны пересмотра семей (спека пересмотра семей §6.5, §6.7, §8; макет, экран «Сводка
 * волны»): повод по `edits`, время, расход, строки исходов со ссылками в журнал и очереди и
 * «Откатить волну…» с подтверждением по `preview_hash`. Подтверждать ничего не нужно — панель
 * показывает, что ИИ сделал сам. Пока откат допустим не всегда: кнопка неактивна, рядом причина.
 */
export function WaveSummarySheet({ waveId, onClose }: WaveSummarySheetProps) {
  const summaryQ = useWaveSummary(waveId);
  const unitsQ = useUnits();
  const rollback = useWaveRollback();
  const [rollbackOpen, setRollbackOpen] = useState(false);
  const summary = summaryQ.data;

  // Серый слой держится, пока сводка перечитывается после отката; фоновый опрос слой не рисует.
  const { reset: resetRollback } = rollback;
  const rollbackSettled = rollback.isSuccess && !summaryQ.isFetching;
  useEffect(() => {
    if (rollbackSettled) resetRollback();
  }, [rollbackSettled, resetRollback]);
  const refreshing = rollback.isPending || (rollback.isSuccess && summaryQ.isFetching);

  const unitLabel =
    summary === undefined
      ? ""
      : summary.unit_code === null
        ? "без единицы"
        : (unitsQ.data?.find((u) => u.code === summary.unit_code)?.symbol ?? summary.unit_code);

  function handleOpenChange(open: boolean) {
    if (open) return;
    setRollbackOpen(false);
    onClose();
  }

  return (
    <Sheet open={waveId !== null} onOpenChange={handleOpenChange}>
      <SheetContent className="overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-[520px]">
        <SheetHeader className="pr-12">
          <SheetTitle className="text-lg">
            {summary === undefined ? "Пересмотр семей" : `Пересмотр семей ${unitLabel}`}
          </SheetTitle>
          <SheetDescription>
            Подтверждать ничего не нужно. Здесь видно, что ИИ сделал сам и что оставил вам.
          </SheetDescription>
        </SheetHeader>

        {summaryQ.isError && (
          <p role="alert" className="px-4 text-sm text-danger-text">
            Не удалось получить сводку волны.
          </p>
        )}

        {summaryQ.isPending && waveId !== null && !summaryQ.isError && (
          <div className="grid gap-2 px-4">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        )}

        {summary !== undefined && waveId !== null && (
          <div className="grid gap-4 px-4 pb-4">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px]">
              {reasonText(summary) !== null && (
                <>
                  <dt className="text-fg-secondary">Повод</dt>
                  <dd>{reasonText(summary)}</dd>
                </>
              )}
              {scopeLineOf(summary) !== null && (
                <>
                  <dt className="text-fg-secondary">Охват</dt>
                  <dd data-testid="wave-scope" className="grid justify-items-start gap-0.5">
                    {summary.scope === "expanded" && <span>{EXPANDED_LABEL}</span>}
                    <span>{scopeLineOf(summary)}</span>
                    {summary.scope === "expanded" && (
                      <OutcomeLink
                        to={`/families?tab=journal&wave=${summary.wave_id}`}
                        label="в журнал"
                        onNavigate={onClose}
                      />
                    )}
                  </dd>
                </>
              )}
              <dt className="text-fg-secondary">Шла</dt>
              <dd className="tabular-nums">{durationText(summary)}</dd>
              <dt className="text-fg-secondary">Запросов модели</dt>
              <dd className="tabular-nums">
                {numberText(summary.counts.requests)} · {formatUsd(summary.counts.cost_usd)}
              </dd>
            </dl>

            <RecalcOverlay active={refreshing} label={SAVING_LABEL}>
              <div className="rounded-[10px] border border-border-subtle bg-surface px-3">
                {outcomesOf(summary.counts, {
                  waveId: summary.wave_id,
                  unitParam: summary.unit_id === null ? "none" : String(summary.unit_id),
                  doubtsHref: `/families?tab=journal&doubts=1${summary.unit_id === null ? "" : `&unit=${summary.unit_id}`}`,
                  onNavigate: onClose,
                }).map((outcome) => (
                  <OutcomeRow key={outcome.key} outcome={outcome} head={outcome.key === "checked"} />
                ))}
              </div>
            </RecalcOverlay>

            <div className="grid justify-items-start gap-2">
              <Button
                variant="destructive"
                disabled={!summary.rollback.allowed || refreshing}
                onClick={() => {
                  rollback.reset();
                  setRollbackOpen(true);
                }}
              >
                Откатить волну…
              </Button>
              {summary.rollback.allowed ? (
                <p className="text-[12.5px] text-fg-tertiary">
                  Вернёт прежние семьи у {numberText(summary.undoable)}{" "}
                  {pluralRu(summary.undoable, "контекста", "контекстов", "контекстов")}, которые волна назначила или
                  сменила. Ваши более поздние решения откат не трогает. Каждую запись можно отменить и по одной — в
                  журнале.
                </p>
              ) : (
                <p data-testid="rollback-reason" className="text-[12.5px] text-fg-secondary">
                  {rollbackReasonText(summary.rollback.reason, summary.rollback.count)}
                </p>
              )}
            </div>
          </div>
        )}

        {waveId !== null && (
          <RollbackDialog
            open={rollbackOpen}
            waveId={waveId}
            unitLabel={unitLabel}
            rollback={rollback}
            onClose={() => setRollbackOpen(false)}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}
