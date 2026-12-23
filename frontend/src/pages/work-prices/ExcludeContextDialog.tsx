import { useState } from "react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { contextRefusalLabel } from "@/pages/families/labels";
import { apiErrorCode, apiErrorDetail, useAssignFamily } from "@/services/queries";
import type { WorkPriceFamilyHead } from "@/types/domain";

import type { SessionChanges } from "./sessionState";
import {
  CHANGE_FALLBACK,
  DIALOG_CANCEL,
  EXCLUDE_BODY,
  EXCLUDE_CONFIRM,
  EXCLUDE_IRREVERSIBLE,
  EXCLUDE_IRREVERSIBLE_TAIL,
  EXCLUDE_TITLE,
  TOAST_EXCLUDED,
} from "./workPricesCopy";

/**
 * «Исключить из семьи» (спека §8.6): подтверждение с «Отменить нельзя» — применённая правка отменой не
 * откатывается. Сервер снимает семью, вариант, значения и ожидание (`family_id: null`).
 */
export function ExcludeContextDialog({
  open,
  onOpenChange,
  contextId,
  contextTitle,
  family,
  session,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contextId: number;
  contextTitle: string;
  family: WorkPriceFamilyHead;
  session: SessionChanges;
}) {
  const assign = useAssignFamily();
  const [refusal, setRefusal] = useState<string | null>(null);

  function confirm() {
    setRefusal(null);
    assign.mutate(
      { contextId, input: { family_id: null } },
      {
        onSuccess: () => {
          session.record({
            contextId,
            title: contextTitle,
            kind: "excluded",
            toTitle: null,
            created: false,
            pending: null,
            refusal: null,
          });
          toast.success(TOAST_EXCLUDED);
          onOpenChange(false);
        },
        onError: (error) => setRefusal(contextRefusalLabel(apiErrorCode(error)) || apiErrorDetail(error) || CHANGE_FALLBACK),
      }
    );
  }

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{EXCLUDE_TITLE}</AlertDialogTitle>
          <AlertDialogDescription>
            «{contextTitle}» — сейчас в «{family.title}»
          </AlertDialogDescription>
        </AlertDialogHeader>
        <p className="text-[13px] leading-normal text-fg">
          {EXCLUDE_BODY}
          <br />
          <br />
          <b>{EXCLUDE_IRREVERSIBLE}</b>
          {EXCLUDE_IRREVERSIBLE_TAIL}
        </p>
        {refusal !== null && (
          <p role="alert" data-testid="exclude-refusal" className="text-sm text-danger-text">
            {refusal}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel render={<Button variant="outline">{DIALOG_CANCEL}</Button>} />
          {/* Окно закрывается по ответу сервера, а не нажатием. */}
          <Button type="button" variant="destructive" loading={assign.isPending} onClick={confirm}>
            {EXCLUDE_CONFIRM}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
