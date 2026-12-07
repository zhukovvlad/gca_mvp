import { ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { EntityCombobox } from "@/components/domain/EntityCombobox";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { formatConfidence } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  useConfirmSuggestions,
  useOtherFamily,
  useRejectSuggestion,
  useWorkFamilies,
} from "@/services/queries";
import type { SuggestionBand, SuggestionGroup, SuggestionRow } from "@/types/domain";

import { BannedMark, PinnedMark, StaleAnswerNote } from "./answerMarks";
import { BAND_LABEL, SEMANTIC_KIND_LABEL } from "./labels";
import { SourceChip } from "./SourceChip";

/** Сколько строк группа печатает сразу; остальные — «… и ещё K, отмечены», раскрываются кнопкой. */
const VISIBLE_ROWS = 20;

/** Очередь, которой принадлежат группы: «Семья из списка» или «Смена семьи» (контекст уже с семьёй). */
export type GroupsMode = "list" | "change";

/**
 * Ключ группы: пара «семья + полоса» (одна семья даёт до трёх групп); у очереди «Смена семьи»
 * ещё и прежняя семья — одна предложенная семья в одной полосе приходит из нескольких.
 */
function groupKey(group: SuggestionGroup): string {
  return `${group.from_family_id ?? ""}:${group.family_id}:${group.band}`;
}

const BAND_TINT: Record<SuggestionBand, string> = {
  high: "border-accent-border bg-accent-soft text-accent-text",
  mid: "border-warning-border bg-warning-soft text-warning-text",
  low: "border-danger-border bg-danger-soft text-danger-text",
};

/** Метка «система» (спека 3б §2.6): нейтральная — это вид строки, а не оценка. */
const SYSTEM_TINT = "border-neutral-border bg-neutral-soft text-neutral-text";

const CONFIDENCE_TEXT: Record<SuggestionBand, string> = {
  high: "text-accent-text",
  mid: "text-warning-text",
  low: "text-danger-text",
};

function formatDate(iso: string): string {
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? iso : parsed.toLocaleDateString("ru-RU");
}

interface OtherFamilyDialogProps {
  group: SuggestionGroup;
  unitLabel: string;
  row: SuggestionRow | null;
  /** Очередь, из которой открыто окно: «Смена семьи» не утверждает, что семья назначена. */
  change: boolean;
  onClose: () => void;
}

/**
 * «Другая семья…»: семья выбирается из активных семей ТОЙ ЖЕ единицы, кроме
 * предложенной, а в очереди «Смена семьи» — и кроме текущей семьи контекста.
 * Назначение идёт тем же путём, что ручное (`source = manual`, спека
 * semantic-suggestions §2.9) — сервер сверит единицу и активность. Ответ
 * исхода не несёт: контексту с вариантом сервер ставит ожидание, поэтому в
 * очереди «Смена семьи» тост не утверждает, что семья назначена.
 */
function OtherFamilyDialog({ group, unitLabel, row, change, onClose }: OtherFamilyDialogProps) {
  const familiesQ = useWorkFamilies("active");
  const otherFamily = useOtherFamily();
  const [choice, setChoice] = useState<number | null>(null);

  const candidates = (familiesQ.data ?? []).filter(
    (f) => f.unit_code === group.unit_code && f.id !== group.family_id && f.id !== group.from_family_id
  );

  function handleClose() {
    setChoice(null);
    onClose();
  }

  return (
    <Dialog open={row !== null} onOpenChange={(open) => !open && handleClose()}>
      {row !== null && (
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Другая семья</DialogTitle>
            <DialogDescription>{row.title}</DialogDescription>
          </DialogHeader>
          {candidates.length > 0 ? (
            <div className="grid gap-2 py-2">
              <Label htmlFor="other-family-select">Активные семьи {unitLabel}</Label>
              <EntityCombobox
                id="other-family-select"
                items={candidates}
                value={choice}
                onChange={(f) => setChoice(f?.id ?? null)}
                getLabel={(f) => f.title}
                placeholder="Выбрать семью"
                searchPlaceholder="Найти семью…"
                emptyText="Ничего не найдено"
              />
            </div>
          ) : (
            <p className="py-2 text-sm text-fg-secondary">Других активных семей {unitLabel} нет.</p>
          )}
          <p className="text-xs text-fg-tertiary">
            Назначение идёт тем же путём, что ручное: единица должна совпасть, семья — быть
            активной.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={handleClose}>
              Отмена
            </Button>
            {candidates.length > 0 && (
              <Button
                disabled={choice === null}
                loading={otherFamily.isPending}
                onClick={() =>
                  choice !== null &&
                  otherFamily.mutate(
                    {
                      suggestionId: row.suggestion_id,
                      familyId: choice,
                      familyTitle: candidates.find((f) => f.id === choice)?.title ?? "",
                      change,
                    },
                    { onSuccess: handleClose }
                  )
                }
              >
                Назначить
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}

/** Id строки, которую отклоняет текущий запрос (переменные — id или `{ suggestionId, change }`). */
function rejectingId(variables: number | { suggestionId: number } | undefined): number | undefined {
  return typeof variables === "object" ? variables.suggestionId : variables;
}

interface GroupCardProps {
  group: SuggestionGroup;
  unitLabel: string;
  defaultOpen: boolean;
  mode: GroupsMode;
  /** Контекст, предложение которого подсвечено (вход по ссылке); `null` — нет. */
  highlightContextId: number | null;
}

/**
 * Одна группа очереди: предложенная семья, единица и число строк, полоса
 * уверенности, «Подтвердить отмеченные N». Отметки — локальное состояние
 * группы (снятые id); подтверждение шлёт ровно отмеченные, в том числе строки,
 * не выведенные за пределом {@link VISIBLE_ROWS} (они отмечены по умолчанию).
 */
function GroupCard({ group, unitLabel, defaultOpen, mode, highlightContextId }: GroupCardProps) {
  const targetIndex =
    highlightContextId === null ? -1 : group.rows.findIndex((r) => r.context_id === highlightContextId);
  const [open, setOpen] = useState(defaultOpen || targetIndex >= 0);
  const [showAll, setShowAll] = useState(targetIndex >= VISIBLE_ROWS);
  const targetRef = useRef<HTMLDivElement>(null);
  // Подсвеченное предложение выводится в зону видимости, когда группа открыта и строка на месте.
  useEffect(() => {
    if (open && targetIndex >= 0) targetRef.current?.scrollIntoView?.({ block: "center" });
  }, [open, targetIndex]);
  const [unchecked, setUnchecked] = useState<ReadonlySet<number>>(new Set());
  const [otherRow, setOtherRow] = useState<SuggestionRow | null>(null);
  const confirm = useConfirmSuggestions();
  const reject = useRejectSuggestion();

  const change = mode === "change";
  // «Смена семьи»: прежняя семья контекстов → предложенная.
  const groupTitle = change ? `${group.from_family_title} → ${group.family_title}` : group.family_title;
  const checkedIds = group.rows.map((r) => r.suggestion_id).filter((id) => !unchecked.has(id));
  const visibleRows = showAll ? group.rows : group.rows.slice(0, VISIBLE_ROWS);
  const hidden = group.rows.length - visibleRows.length;

  const otherButton = (row: SuggestionRow) => (
    <Button
      variant="outline"
      size="sm"
      disabled={confirm.isPending || reject.isPending}
      onClick={() => setOtherRow(row)}
    >
      Другая семья…
    </Button>
  );

  function toggle(id: number, checked: boolean) {
    setUnchecked((prev) => {
      const next = new Set(prev);
      if (checked) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div
      data-testid="suggestion-group"
      className="overflow-hidden rounded-[10px] border border-border-subtle bg-surface"
    >
      <div className="flex items-center gap-3 px-4 py-3.5">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Раскрыть группу"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <ChevronRight className={cn("size-4 transition-transform", open && "rotate-90")} />
        </Button>
        <span className="min-w-0 truncate text-[15px] font-semibold text-fg" title={groupTitle}>
          {groupTitle}
        </span>
        <span className="text-[13px] text-fg-tertiary">
          {unitLabel} · {group.total}
        </span>
        <Badge variant="outline" className={BAND_TINT[group.band]}>
          {BAND_LABEL[group.band]}
        </Badge>
        {(group.system_count ?? 0) > 0 && (
          <Badge variant="outline" className={SYSTEM_TINT} data-testid="group-system-label">
            {SEMANTIC_KIND_LABEL.SYSTEM}
          </Badge>
        )}
        <Button
          className="ml-auto"
          disabled={checkedIds.length === 0}
          loading={confirm.isPending}
          onClick={() =>
            confirm.mutate({
              ids: checkedIds,
              familyTitle: group.family_title,
              leftCount: group.rows.length - checkedIds.length,
              change,
            })
          }
        >
          Подтвердить отмеченные {checkedIds.length}
        </Button>
      </div>

      {open && (
        <div className="border-t border-border-subtle">
          {visibleRows.map((row) => {
            const isOff = unchecked.has(row.suggestion_id);
            const isTarget = row.context_id === highlightContextId;
            return (
              <div
                key={row.suggestion_id}
                ref={isTarget ? targetRef : undefined}
                data-testid="suggestion-row"
                data-highlighted={isTarget ? "true" : undefined}
                className={cn(
                  "flex items-start gap-4 border-b border-border-subtle px-4 py-3 last:border-b-0",
                  isOff && "bg-surface-hover opacity-65",
                  isTarget && "bg-accent-soft ring-2 ring-inset ring-accent-border"
                )}
              >
                <Checkbox
                  className="mt-1"
                  aria-label="Отметить строку"
                  checked={!isOff}
                  disabled={confirm.isPending}
                  onCheckedChange={(checked) => toggle(row.suggestion_id, checked === true)}
                />
                <div
                  className={cn(
                    "w-11 flex-none pt-px font-mono text-[13px] tabular-nums",
                    CONFIDENCE_TEXT[group.band]
                  )}
                >
                  {formatConfidence(row.confidence)}
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex min-w-0 items-center gap-2 text-fg">
                    <span>{row.title}</span>
                    {row.semantic_kind === "SYSTEM" && (
                      <Badge variant="outline" className={SYSTEM_TINT} data-testid="row-system-label">
                        {SEMANTIC_KIND_LABEL.SYSTEM}
                      </Badge>
                    )}
                    {row.pinned_at !== null && <PinnedMark pinnedAt={row.pinned_at} />}
                    {row.banned_at !== null && <BannedMark bannedAt={row.banned_at} />}
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-fg-tertiary">
                    {row.article && (
                      <>
                        <SourceChip kind="classifier" />
                        <span>{row.article}</span>
                      </>
                    )}
                    {row.path.length > 0 && (
                      <>
                        <SourceChip kind="estimate" />
                        <span className="min-w-0 truncate" title={row.path.join(" / ")}>
                          {row.path.join(" / ")}
                        </span>
                      </>
                    )}
                  </div>
                  <div className="text-xs text-fg-secondary italic">Пояснение ИИ: {row.reason}</div>
                  <StaleAnswerNote
                    state={row.answer_state}
                    unitLabel={unitLabel}
                    tail={`${change ? "Сменить" : "Принять"} можно и сейчас — назначение не закрепится.`}
                    testId="row-stale-note"
                  />
                  {row.previously_rejected && (
                    <div className="text-xs text-warning-text">
                      ранее отклонено admin: {row.previously_rejected.family_title},{" "}
                      {formatDate(row.previously_rejected.decided_at)}
                    </div>
                  )}
                </div>
                <div className="flex flex-none flex-wrap justify-end gap-1.5">
                  {change && (
                    <Button
                      size="sm"
                      disabled={confirm.isPending || reject.isPending}
                      loading={confirm.isPending && confirm.variables?.ids[0] === row.suggestion_id}
                      onClick={() =>
                        confirm.mutate({
                          ids: [row.suggestion_id],
                          familyTitle: group.family_title,
                          leftCount: 0,
                          change: true,
                        })
                      }
                    >
                      {`Сменить на «${group.family_title}»`}
                    </Button>
                  )}
                  {!change && otherButton(row)}
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={confirm.isPending || reject.isPending}
                    loading={reject.isPending && rejectingId(reject.variables) === row.suggestion_id}
                    onClick={() =>
                      reject.mutate(change ? { suggestionId: row.suggestion_id, change } : row.suggestion_id)
                    }
                  >
                    {change ? "Оставить как есть" : "Отклонить"}
                  </Button>
                  {change && otherButton(row)}
                </div>
              </div>
            );
          })}
          {hidden > 0 && (
            <div className="flex items-center gap-3 px-4 pt-2.5 pb-3.5 pl-[76px] text-[13px] text-fg-tertiary">
              <span>… и ещё {hidden}, отмечены</span>
              <Button variant="ghost" size="xs" onClick={() => setShowAll(true)}>
                Показать все
              </Button>
            </div>
          )}
        </div>
      )}

      <OtherFamilyDialog
        group={group}
        unitLabel={unitLabel}
        row={otherRow}
        change={change}
        onClose={() => setOtherRow(null)}
      />
    </div>
  );
}

interface SuggestionGroupsProps {
  groups: SuggestionGroup[];
  /** Очередь «Смена семьи» печатает «прежняя → предложенная» и свои тексты исходов; по умолчанию — «Семья из списка». */
  mode?: GroupsMode;
  /** Код единицы (`M2`) → символ (`м²`); неизвестный код печатается как есть. */
  unitLabel: (code: string | null) => string;
  /** Контекст, предложение которого подсвечено и чья группа раскрыта (вход по ссылке). */
  highlightContextId?: number | null;
}

/**
 * Список групп очереди: «Семья из списка» (`mode="list"`, по умолчанию) или «Смена семьи»
 * (`mode="change"`: заголовок «прежняя → предложенная», свои тексты исходов). Первая группа
 * раскрыта, как в макете.
 */
export function SuggestionGroups({ groups, unitLabel, mode = "list", highlightContextId = null }: SuggestionGroupsProps) {
  return (
    <div className="flex flex-col gap-3">
      {groups.map((group, index) => (
        <GroupCard
          key={groupKey(group)}
          group={group}
          unitLabel={unitLabel(group.unit_code)}
          defaultOpen={index === 0}
          mode={mode}
          highlightContextId={highlightContextId}
        />
      ))}
    </div>
  );
}
