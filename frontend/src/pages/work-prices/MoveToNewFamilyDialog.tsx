import { useState } from "react";
import { toast } from "sonner";

import { EntitySelect } from "@/components/ui-domain/EntitySelect";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { contextRefusalLabel } from "@/pages/families/labels";
import {
  apiErrorCode,
  apiErrorContext,
  apiErrorDetail,
  apiErrorStatus,
  useCreateFamilyAndMove,
  useFamilyCategories,
} from "@/services/queries";
import type { FamilyExistsContext, WorkPriceFamilyHead } from "@/types/domain";

import type { SessionChanges } from "./sessionState";
import {
  CHANGE_FALLBACK,
  DIALOG_CANCEL,
  FAMILY_EXISTS,
  FAMILY_EXISTS_MOVE,
  NEW_CATEGORY,
  NEW_CATEGORY_PLACEHOLDER,
  NEW_CONFIRM,
  NEW_DEFINITION,
  NEW_DEFINITION_PLACEHOLDER,
  NEW_HINT,
  NEW_INPUT_FALLBACK,
  NEW_NAME,
  NEW_NAME_PLACEHOLDER,
  NEW_TITLE,
  NEW_UNIT,
  NEW_UNIT_HINT,
  toastCreatedApplied,
  toastCreatedPending,
} from "./workPricesCopy";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contextId: number;
  contextTitle: string;
  family: WorkPriceFamilyHead;
  session: SessionChanges;
  /** Название, введённое в списке семей перед «Создать семью…». */
  initialTitle: string;
  /** Отказ `family_exists`: перейти к переносу в уже существующую семью. */
  onMoveToExisting: (familyId: number) => void;
}

function NewFamilyForm({ onOpenChange, contextId, contextTitle, family, session, initialTitle, onMoveToExisting }: Props) {
  const create = useCreateFamilyAndMove();
  const categoriesQ = useFamilyCategories();
  const [title, setTitle] = useState(initialTitle);
  const [definition, setDefinition] = useState("");
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [existing, setExisting] = useState<FamilyExistsContext | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);

  const canSave = title.trim() !== "" && definition.trim() !== "" && categoryId !== null;

  function submit() {
    if (categoryId === null) return;
    setExisting(null);
    setRefusal(null);
    const name = title.trim();
    create.mutate(
      { contextId, input: { title: name, definition: definition.trim(), family_category_id: categoryId } },
      {
        onSuccess: (result) => {
          const fingerprint =
            result.outcome === "pending" && result.pending_at !== null
              ? { expected_family_id: result.family_id, expected_at: result.pending_at }
              : null;
          session.record({
            contextId,
            title: contextTitle,
            kind: "moved",
            toTitle: name,
            created: true,
            pending: fingerprint,
            refusal: null,
          });
          toast.success(result.outcome === "pending" ? toastCreatedPending(name) : toastCreatedApplied(name));
          onOpenChange(false);
        },
        onError: (error) => {
          const code = apiErrorCode(error);
          if (code === "family_exists") {
            setExisting(apiErrorContext<FamilyExistsContext>(error) ?? { family_id: null });
          } else if (code === "context_archived") {
            setRefusal(contextRefusalLabel(code));
          } else if (apiErrorStatus(error) === 422) {
            setRefusal(apiErrorDetail(error) ?? NEW_INPUT_FALLBACK);
          } else {
            setRefusal(apiErrorDetail(error) ?? CHANGE_FALLBACK);
          }
        },
      }
    );
  }

  const existingId = existing?.family_id ?? null;
  return (
    <DialogContent className="sm:max-w-[560px]">
      <DialogHeader>
        <DialogTitle>{NEW_TITLE}</DialogTitle>
        <p className="text-[13px] text-fg-secondary">
          «{contextTitle}» — сейчас в «{family.title}»
        </p>
      </DialogHeader>
      <div className="grid gap-3 py-1">
        <div className="grid gap-1.5">
          <Label htmlFor="new-family-title">{NEW_NAME}</Label>
          <Input
            id="new-family-title"
            value={title}
            placeholder={NEW_NAME_PLACEHOLDER}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="new-family-unit">{NEW_UNIT}</Label>
          <Input
            id="new-family-unit"
            readOnly
            aria-readonly="true"
            title={NEW_UNIT_HINT}
            value={family.unit ?? ""}
            data-testid="new-family-unit"
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="new-family-category">{NEW_CATEGORY}</Label>
          <EntitySelect
            id="new-family-category"
            items={categoriesQ.data}
            value={categoryId}
            onChange={setCategoryId}
            getLabel={(c) => c.title}
            placeholder={NEW_CATEGORY_PLACEHOLDER}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="new-family-definition">{NEW_DEFINITION}</Label>
          <Textarea
            id="new-family-definition"
            rows={2}
            placeholder={NEW_DEFINITION_PLACEHOLDER}
            value={definition}
            onChange={(e) => setDefinition(e.target.value)}
          />
        </div>
        <p className="text-xs leading-[1.45] text-fg-secondary">{NEW_HINT}</p>
        {existing !== null && (
          <Alert
            data-testid="family-exists"
            className="flex items-center gap-3 border-warning-border bg-warning-soft px-3 py-2 text-[13px] text-warning-text"
          >
            <span className="min-w-0 flex-1">{FAMILY_EXISTS}</span>
            {existingId !== null && existingId !== family.id && (
              <Button type="button" variant="outline" size="sm" onClick={() => onMoveToExisting(existingId)}>
                {FAMILY_EXISTS_MOVE}
              </Button>
            )}
          </Alert>
        )}
        {refusal !== null && (
          <p role="alert" data-testid="new-family-refusal" className="text-sm text-danger-text">
            {refusal}
          </p>
        )}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
          {DIALOG_CANCEL}
        </Button>
        <Button type="button" disabled={!canSave} loading={create.isPending} onClick={submit}>
          {NEW_CONFIRM}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

/**
 * «Перенести в новую семью…» (спека §7.2, §8.6): название, категория, определение; единица показана и не
 * правится — это единица контекста. Семья заводится и переносом занимается один запрос: при отказе не остаётся ничего.
 */
export function MoveToNewFamilyDialog(props: Props) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {props.open && <NewFamilyForm {...props} />}
    </Dialog>
  );
}
