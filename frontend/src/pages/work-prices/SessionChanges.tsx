import { Button } from "@/components/ui/button";
import {
  apiErrorContext,
  useCancelPendingFamily,
} from "@/services/queries";
import type { PendingChangedContext } from "@/types/domain";

import type { SessionChange, SessionChanges as Session } from "./sessionState";
import {
  SESSION_EXCLUDED,
  SESSION_NO_UNDO,
  SESSION_TITLE,
  SESSION_UNDO,
  sessionMoved,
  UNDO_REFUSED_APPLIED,
  UNDO_REFUSED_REPLACED,
} from "./workPricesCopy";

function ChangeRow({ change, session }: { change: SessionChange; session: Session }) {
  const cancel = useCancelPendingFamily();
  const pending = change.pending;

  function undo() {
    if (pending === null) return;
    cancel.mutate(
      { contextId: change.contextId, expected: pending },
      {
        onSuccess: () => session.remove(change.contextId),
        onError: (error) => {
          const context = apiErrorContext<PendingChangedContext>(error);
          if (context === undefined || !("pending" in context)) return;
          // Ожидания нет — перенос применён; ожидание другое — его заменили.
          session.refuse(change.contextId, context.pending === null ? "applied" : "replaced");
        },
      }
    );
  }

  const what =
    change.kind === "excluded"
      ? SESSION_EXCLUDED
      : sessionMoved(change.toTitle ?? "", change.created, change.pending !== null);
  return (
    <div data-testid="session-change" data-context={change.contextId} className="flex flex-wrap items-baseline gap-3">
      <span>«{change.title}»</span>
      <span className="text-fg-secondary">{what}</span>
      {pending !== null ? (
        <Button
          type="button"
          variant="link"
          size="xs"
          loading={cancel.isPending}
          onClick={undo}
          className="h-auto px-0 py-0 text-[13px] font-medium text-accent-text underline underline-offset-2 dark:text-accent"
        >
          {SESSION_UNDO}
        </Button>
      ) : change.refusal !== null ? (
        <span role="alert" data-testid="undo-refused" className="text-[13px] text-warning-text">
          {change.refusal === "applied" ? UNDO_REFUSED_APPLIED : UNDO_REFUSED_REPLACED}
        </span>
      ) : (
        <span className="text-xs text-fg-tertiary">{SESSION_NO_UNDO}</span>
      )}
    </div>
  );
}

/**
 * «Правки состава в этой сессии» (дизайн §6.4, спека §8.6): низ вкладки «Состав семьи». Отмена — только у
 * ожидающего переноса, по отпечатку из ответа; применённая правка отменой не откатывается.
 */
export function SessionChanges({ session }: { session: Session }) {
  if (session.changes.length === 0) return null;
  return (
    <div
      data-testid="session-changes"
      className="flex flex-col gap-1.5 border-t border-border-subtle px-6 py-3.5 text-[13px]"
    >
      <b className="text-[13px]">{SESSION_TITLE}</b>
      {session.changes.map((change) => (
        <ChangeRow key={change.contextId} change={change} session={session} />
      ))}
    </div>
  );
}
