import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { apiErrorDetail, useSectionRequest, useSectionRequestAction } from "@/services/queries";

import { SECTION_REQUEST_COPY } from "./ourPriceCopy";

const BLOCK_TITLE = "text-xs font-medium text-fg-secondary";

/** Тело живёт внутри открытого окна: закрытие сбрасывает отказ прошлого действия. */
function RequestBody({ requestId, onClose }: { requestId: number; onClose: () => void }) {
  const query = useSectionRequest(requestId);
  const action = useSectionRequestAction(requestId);
  const request = query.data;
  const run = (name: "retry" | "release") => action.mutate(name, { onSuccess: onClose });
  const next =
    request?.status === "privacy_hold"
      ? ("release" as const)
      : request?.status === "failed"
        ? ("retry" as const)
        : null;

  return (
    <>
      <DialogHeader>
        <DialogTitle>{SECTION_REQUEST_COPY.title}</DialogTitle>
        <DialogDescription data-testid="request-status">
          {request === undefined
            ? query.isError
              ? (apiErrorDetail(query.error) ?? SECTION_REQUEST_COPY.loadFailed)
              : SECTION_REQUEST_COPY.loading
            : SECTION_REQUEST_COPY.status[request.status]}
        </DialogDescription>
      </DialogHeader>
      {request !== undefined && (
        <div className="flex min-w-0 flex-col gap-3 text-[13px]">
          {request.privacy_matches.length > 0 && (
            <div>
              <span className={BLOCK_TITLE}>{SECTION_REQUEST_COPY.matches}</span>
              <ul data-testid="request-matches" className="mt-1 list-disc pl-5">
                {[...new Set(request.privacy_matches.map((match) => match.text))].map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            </div>
          )}
          {request.status === "failed" && request.error !== null && (
            <div>
              <span className={BLOCK_TITLE}>{SECTION_REQUEST_COPY.error}</span>
              <p data-testid="request-error" className="mt-1 [overflow-wrap:anywhere]">
                {request.error}
              </p>
            </div>
          )}
          <div className="min-w-0">
            <span className={BLOCK_TITLE}>{SECTION_REQUEST_COPY.text}</span>
            <pre
              data-testid="request-text"
              tabIndex={0}
              className="mt-1 max-h-60 overflow-auto rounded-md border border-border-subtle bg-surface-sunken p-2.5 font-sans text-xs leading-normal whitespace-pre-wrap [overflow-wrap:anywhere]"
            >
              {request.text}
            </pre>
          </div>
        </div>
      )}
      {action.isError && (
        <p role="alert" className="text-[13px] text-danger-text">
          {apiErrorDetail(action.error) ?? SECTION_REQUEST_COPY.actionFailed}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          {SECTION_REQUEST_COPY.close}
        </Button>
        {next !== null && (
          <Button type="button" disabled={action.isPending || query.isFetching} onClick={() => run(next)}>
            {SECTION_REQUEST_COPY[next]}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

/**
 * Запрос главного объёма для администратора: найденные имена словаря или ошибка модели и отправляемый
 * текст. Задержанный можно отпустить, неудавшийся — спросить ещё раз. `member` окна не получает:
 * маршрут запроса ему закрыт.
 */
export function SectionRequestDialog({ requestId, onClose }: { requestId: number | null; onClose: () => void }) {
  // Последний открытый запрос держится, пока окно закрывается: иначе тело пустеет на глазах.
  const [shown, setShown] = useState(requestId);
  if (requestId !== null && requestId !== shown) setShown(requestId);
  return (
    <Dialog
      open={requestId !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[calc(100vh-3rem)] overflow-y-auto sm:max-w-[640px]">
        {shown !== null && <RequestBody key={shown} requestId={shown} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}
