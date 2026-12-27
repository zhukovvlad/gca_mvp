import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useBlocker, type Blocker } from "react-router-dom";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

import { leavesLine, type DraftField } from "./lineDrafts";
import {
  SAVING_LABEL,
  UNSAVED_DISCARD_LABEL,
  UNSAVED_SAVE_LABEL,
  UNSAVED_STAY_LABEL,
  UNSAVED_TITLE,
  unsavedFields,
} from "./ourPriceCopy";
import type { LineDrafts } from "./useLineDrafts";

const BUTTON_CLASS = "h-auto min-h-8 rounded-md px-3 py-1";

/**
 * Вопрос о несохранённом при уходе от строки: все пути (другая строка, закрытие, участник, другой
 * экран, «Назад») — переходы роутера, их ловит один `useBlocker`. Закрытие вкладки — вопрос браузера.
 */
export function UnsavedLineDialog({
  drafts,
  returnFocus,
}: {
  drafts: LineDrafts;
  /** Куда вернуть фокус, когда окно закрылось переходом; `null` — решает само окно. */
  returnFocus?: () => HTMLElement | null;
}) {
  // Пока окно ждёт запись, любой уход держится: исход первой попытки не меняется.
  const waitingRef = useRef(false);
  const doneRef = useRef<Blocker | null>(null);
  const refusedRef = useRef(false);
  // Уход, который дождался записи и остался из-за правки.
  const awaitedRef = useRef<Blocker | null>(null);
  const focusAfterCloseRef = useRef<DraftField | null>(null);
  const mountedRef = useRef(true);
  const [waiting, setWaiting] = useState(false);

  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      leavesLine(currentLocation, nextLocation) && (waitingRef.current || drafts.isDirty())
  );
  const blockerRef = useRef(blocker);
  useLayoutEffect(() => {
    blockerRef.current = blocker;
    if (blocker.state !== "blocked") return;
    refusedRef.current = false;
    focusAfterCloseRef.current = null;
  }, [blocker]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const dirty = drafts.unsaved;
  const hasEdits = dirty.length > 0;
  useEffect(() => {
    if (!hasEdits) return;
    const ask = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [hasEdits]);

  const open = blocker.state === "blocked";
  // Окно закрывается не мгновенно: названия полей держатся и после того, как правок не стало.
  const [named, setNamed] = useState<DraftField[]>(dirty);
  if (open && hasEdits && named.join() !== dirty.join()) setNamed(dirty);

  const stale = (target: Blocker) =>
    target.state !== "blocked" || waitingRef.current || doneRef.current === target;

  async function leaveAfter(target: Blocker, wait: () => Promise<DraftField | null>) {
    if (stale(target) || target.state !== "blocked") return;
    waitingRef.current = true;
    const refused = await wait();
    waitingRef.current = false;
    if (!mountedRef.current) return;
    setWaiting(false);
    // Вопрос уже снят другим переходом (истёкшая сессия): продолжать нечего.
    if (blockerRef.current.state !== "blocked") return;
    if (refused !== null) {
      refusedRef.current = true;
      focusAfterCloseRef.current = refused;
      target.reset();
    } else if (!drafts.isDirty()) {
      doneRef.current = target;
      target.proceed();
    } else {
      awaitedRef.current = target;
    }
  }

  // Уход, пока поле сохраняет своя кнопка: ждём тот же запрос, второго не шлём.
  useEffect(() => {
    if (!open) return;
    if (drafts.isSaving()) void leaveAfter(blocker, drafts.settled);
    // Чтение после записи может дойти до блока позже её исхода («К шаблону»): правки не осталось — уходим.
    else if (awaitedRef.current === blocker && !drafts.isDirty() && !stale(blocker) && blocker.state === "blocked") {
      doneRef.current = blocker;
      blocker.proceed();
    }
  });

  const saving = waiting || drafts.saving;

  const stay = () => {
    if (stale(blocker) || blocker.state !== "blocked") return;
    blocker.reset();
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) stay();
      }}
      // Фокус на поле — только когда окна уже нет: снятие вопроса роутер проводит переходом React, позже
      // обычных обновлений, и открытое окно своим отложенным фокусом уводило бы фокус с поля на кнопку.
      onOpenChangeComplete={(next) => {
        const field = focusAfterCloseRef.current;
        if (next || field === null) return;
        focusAfterCloseRef.current = null;
        drafts.requestFocus(field);
      }}
    >
      <AlertDialogContent
        data-testid="unsaved-line-dialog"
        overlayClassName="bg-[rgba(12,16,20,.5)] supports-backdrop-filter:backdrop-blur-none"
        // После отказа фокус ставит само поле.
        finalFocus={() => (refusedRef.current ? false : (returnFocus?.() ?? true))}
        className="block gap-0 overflow-hidden rounded-lg border border-border-default bg-surface p-0 text-fg ring-0 shadow-(--shadow-modal) data-[size=default]:max-w-[min(620px,calc(100vw-32px))] data-[size=default]:sm:max-w-[min(620px,calc(100vw-32px))]"
      >
        <AlertDialogTitle className="px-[22px] pt-[18px] pb-1 text-lg leading-[1.25] font-semibold">
          {UNSAVED_TITLE}
        </AlertDialogTitle>
        <AlertDialogDescription className="px-[22px] pt-1 pb-4 text-base text-fg-secondary">
          {unsavedFields(named)}
        </AlertDialogDescription>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border-subtle px-[22px] py-3">
          <Button
            type="button"
            className={BUTTON_CLASS}
            disabled={saving}
            onClick={() => {
              if (stale(blocker)) return;
              setWaiting(true);
              void leaveAfter(blocker, drafts.save);
            }}
          >
            {saving ? SAVING_LABEL : UNSAVED_SAVE_LABEL}
          </Button>
          <Button
            type="button"
            variant="outline"
            className={BUTTON_CLASS}
            disabled={saving}
            onClick={() => {
              if (stale(blocker) || blocker.state !== "blocked") return;
              doneRef.current = blocker;
              drafts.discard();
              blocker.proceed();
            }}
          >
            {UNSAVED_DISCARD_LABEL}
          </Button>
          <AlertDialogCancel className={BUTTON_CLASS} disabled={saving}>
            {UNSAVED_STAY_LABEL}
          </AlertDialogCancel>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
