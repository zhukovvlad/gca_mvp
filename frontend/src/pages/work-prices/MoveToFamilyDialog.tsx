import { useState } from "react";
import { toast } from "sonner";

import { EntityCombobox } from "@/components/domain/EntityCombobox";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { contextRefusalLabel } from "@/pages/families/labels";
import { apiErrorCode, apiErrorDetail, useAssignFamily, useWorkFamilies } from "@/services/queries";
import type { WorkFamily, WorkPriceFamilyHead } from "@/types/domain";

import type { SessionChanges } from "./sessionState";
import {
  CHANGE_FALLBACK,
  DIALOG_CANCEL,
  MOVE_CONFIRM,
  MOVE_CREATE_LABEL,
  MOVE_FAMILY_LABEL,
  MOVE_HINT,
  MOVE_NO_SAME_UNIT,
  MOVE_NOT_FOUND,
  MOVE_PLACEHOLDER,
  MOVE_SEARCH,
  MOVE_TITLE,
  toastMoveApplied,
  toastMovePending,
} from "./workPricesCopy";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contextId: number;
  contextTitle: string;
  family: WorkPriceFamilyHead;
  session: SessionChanges;
  /** Семья, выбранная заранее (переход из отказа «Такая семья уже есть»). */
  initialFamilyId: number | null;
  /** «Создать семью «…»» из списка: открывает окно новой семьи с введённым названием. */
  onCreateRequest: (query: string) => void;
}

function MoveForm({ onOpenChange, contextId, contextTitle, family, session, initialFamilyId, onCreateRequest }: Props) {
  const assign = useAssignFamily();
  // Назначить можно только действующую семью той же единицы (иначе сервер отказывает `unit_mismatch`).
  const familiesQ = useWorkFamilies("active", family.unit_id ?? undefined);
  const candidates = (family.unit_id === null ? [] : (familiesQ.data ?? [])).filter(
    (f) => f.id !== family.id && f.unit_id === family.unit_id
  );
  const [choice, setChoice] = useState<number | null>(initialFamilyId);
  const [refusal, setRefusal] = useState<string | null>(null);
  const picked = candidates.find((f) => f.id === choice) ?? null;

  function submit() {
    if (picked === null) return;
    setRefusal(null);
    assign.mutate(
      { contextId, input: { family_id: picked.id } },
      {
        onSuccess: (result) => {
          const fingerprint =
            result.outcome === "pending" && result.pending_at !== null
              ? { expected_family_id: picked.id, expected_at: result.pending_at }
              : null;
          if (result.outcome !== "unchanged") {
            session.record({
              contextId,
              title: contextTitle,
              kind: "moved",
              toTitle: picked.title,
              created: false,
              pending: fingerprint,
              refusal: null,
            });
            toast.success(result.outcome === "pending" ? toastMovePending(picked.title) : toastMoveApplied(picked.title));
          }
          onOpenChange(false);
        },
        onError: (error) => setRefusal(contextRefusalLabel(apiErrorCode(error)) || apiErrorDetail(error) || CHANGE_FALLBACK),
      }
    );
  }

  return (
    <DialogContent className="sm:max-w-[560px]">
      <DialogHeader>
        <DialogTitle>{MOVE_TITLE}</DialogTitle>
        <p className="text-[13px] text-fg-secondary">
          «{contextTitle}» — сейчас в «{family.title}»
        </p>
      </DialogHeader>
      <div className="grid gap-2 py-1">
        <Label htmlFor="move-family">{MOVE_FAMILY_LABEL}</Label>
        <EntityCombobox<WorkFamily>
          id="move-family"
          items={candidates}
          value={choice}
          onChange={(f) => setChoice(f?.id ?? null)}
          getLabel={(f) => `${f.title} · ${f.unit_symbol ?? f.unit_code ?? ""}`}
          getSearchText={(f) => f.title}
          placeholder={MOVE_PLACEHOLDER}
          searchPlaceholder={MOVE_SEARCH}
          emptyText={candidates.length === 0 ? MOVE_NO_SAME_UNIT : MOVE_NOT_FOUND}
          loading={familiesQ.isPending}
          onCreateRequest={onCreateRequest}
          createLabel={MOVE_CREATE_LABEL}
        />
        <p className="text-xs leading-[1.45] text-fg-secondary">{MOVE_HINT}</p>
        {refusal !== null && (
          <p role="alert" data-testid="move-refusal" className="text-sm text-danger-text">
            {refusal}
          </p>
        )}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
          {DIALOG_CANCEL}
        </Button>
        <Button type="button" disabled={picked === null} loading={assign.isPending} onClick={submit}>
          {MOVE_CONFIRM}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

/**
 * «Перенести в другую семью…» (спека «Цены работ» §8.6): список — действующие семьи той же единицы, без текущей.
 * Контекст с вариантом получает перенос ожиданием: отпечаток для отмены — семья-цель и `pending_at` из ответа.
 */
export function MoveToFamilyDialog(props: Props) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {props.open && <MoveForm {...props} />}
    </Dialog>
  );
}
