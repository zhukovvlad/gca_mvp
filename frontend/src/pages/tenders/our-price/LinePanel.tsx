import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
} from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowUp, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import type { WorkTypeKey } from "@/services/queries";

import { LineBody, type LineSheetProps, type LineViewState, type Rung } from "./LineSheet";
import { usePanelAside } from "./usePanelAside";
import { PANEL_ASIDE_LABEL, PANEL_CLOSE_LABEL, PANEL_NEXT_LABEL, PANEL_PREV_LABEL } from "./ourPriceCopy";

/** Открытые меню, окно и подсказка: `Esc` при них — их, а не колонки. */
const OVERLAYS = [
  '[role="menu"]',
  '[role="listbox"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="tooltip"]',
  '[data-slot="tooltip-content"]',
  '[data-slot="popover-content"]',
].join(",");

export interface LinePanelProps extends LineSheetProps {
  /** Соседи открытой строки по порядку таблицы. */
  prev?: number | null;
  next?: number | null;
  onGoTo?: (positionItemId: number) => void;
  /** Место колонки рядом с таблицей; без него колонка стоит там же, где сам элемент. */
  slot?: HTMLElement | null;
  /** Открытая строка достигнута стрелкой панели, а не щелчком по таблице. */
  arrivedByArrow?: boolean;
}

interface Preview {
  line: number | null;
  rung: Rung | null;
  ignore: number[] | null;
  extraTypes: WorkTypeKey[];
  refusals: number;
}

/** Просмотр открытой строки: переживает смену вместилища, пропадает со сменой строки. */
function useLineView(positionItemId: number | null, refusals: number): LineViewState {
  const fresh: Preview = { line: positionItemId, rung: null, ignore: null, extraTypes: [], refusals };
  const [state, setState] = useState<Preview>(fresh);
  let current = state;
  if (state.line !== positionItemId) current = fresh;
  // Отказ записи: поле и ошибка должны быть видны, а в просмотре правила блока выгрузки нет.
  else if (state.refusals !== refusals) {
    current = { ...state, refusals, ignore: refusals > state.refusals ? null : state.ignore };
  }
  if (current !== state) setState(current);
  return {
    rung: current.rung,
    setRung: (rung) => setState((prev) => ({ ...prev, rung })),
    ignore: current.ignore,
    setIgnore: (ignore) => setState((prev) => ({ ...prev, ignore })),
    extraTypes: current.extraTypes,
    setExtraTypes: (extraTypes) => setState((prev) => ({ ...prev, extraTypes })),
  };
}

/** Селектор того же элемента в другом вместилище. */
function selectorOf(element: Element): string | null {
  const quoted = (value: string) => `"${value.replace(/["\\]/g, "\\$&")}"`;
  const testId = element.getAttribute("data-testid");
  if (testId !== null) return `[data-testid=${quoted(testId)}]`;
  if (element.id !== "") return `[id=${quoted(element.id)}]`;
  const label = element.getAttribute("aria-label");
  return label === null ? null : `[aria-label=${quoted(label)}]`;
}

const lost = () => document.activeElement === null || document.activeElement === document.body;

/**
 * Панель строки КП: одно содержимое в двух вместилищах — колонка `<aside>` на широком окне (таблица рядом
 * остаётся рабочей) и лист поверх таблицы на узком. Стрелки и «Закрыть» стоят вне тела с ключом строки:
 * при переходе фокус остаётся на них.
 */
export function LinePanel({
  positionItemId,
  onClose,
  returnFocus,
  prev = null,
  next = null,
  onGoTo,
  slot = null,
  arrivedByArrow = true,
  ...rest
}: LinePanelProps) {
  const aside = usePanelAside();
  const open = positionItemId !== null;
  const view = useLineView(positionItemId, rest.drafts.refusals);
  const headingId = useId();
  const [headSlot, setHeadSlot] = useState<HTMLElement | null>(null);
  const [container, setContainer] = useState<HTMLElement | null>(null);

  const prevRef = useRef<HTMLButtonElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const focusedRef = useRef<{ inside: boolean; selector: string | null }>({ inside: false, selector: null });
  const arrowRef = useRef<{ line: number; dir: "prev" | "next" } | null>(null);

  const goTo = (dir: "prev" | "next") => {
    const line = dir === "prev" ? prev : next;
    if (line === null || onGoTo === undefined) return;
    arrowRef.current = { line, dir };
    onGoTo(line);
  };

  // Фокус после стрелки — на ней; на краю — на второй; строка одна — на «Закрыть».
  useLayoutEffect(() => {
    const arrow = arrowRef.current;
    if (arrow === null || arrow.line !== positionItemId) return;
    arrowRef.current = null;
    // Переход стрелкой отменили, а ту же строку потом открыли из таблицы: фокус остаётся там.
    if (!arrivedByArrow) return;
    const focus = () => {
      const pair = arrow.dir === "prev" ? [prevRef, nextRef] : [nextRef, prevRef];
      const target = [...pair, closeRef].map((ref) => ref.current).find((el) => el !== null && !el.disabled);
      target?.focus();
    };
    focus();
    // Окно о несохранённом отдаёт фокус позже перехода: нажатая стрелка к этому моменту может быть недоступна.
    const frame = requestAnimationFrame(() => {
      if (lost()) focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [positionItemId, arrivedByArrow]);

  // Колонка закрылась вместе с фокусом: у листа его возвращает `finalFocus`, колонке это делать самой.
  const openedRef = useRef(open);
  useLayoutEffect(() => {
    const wasOpen = openedRef.current;
    openedRef.current = open;
    if (open || !wasOpen || !aside || returnFocus === undefined) return;
    focusedRef.current.inside = false;
    if (lost()) returnFocus()?.focus();
    const frame = requestAnimationFrame(() => {
      if (lost()) returnFocus()?.focus();
    });
    return () => cancelAnimationFrame(frame);
  });

  // Смена вместилища пересоздаёт элементы: фокус, стоявший в панели, переносится на тот же.
  const wasAsideRef = useRef(aside);
  const moveFocusRef = useRef(false);
  useLayoutEffect(() => {
    if (wasAsideRef.current === aside) return;
    wasAsideRef.current = aside;
    moveFocusRef.current = open && focusedRef.current.inside;
  }, [aside, open]);
  const sameElement = () => {
    const { selector } = focusedRef.current;
    const found = selector === null ? null : container?.querySelector<HTMLElement>(selector);
    return found ?? closeRef.current;
  };
  useEffect(() => {
    // Лист забирает фокус сам, через `initialFocus`.
    if (!aside || !moveFocusRef.current || container === null || !container.isConnected) return;
    const frame = requestAnimationFrame(() => {
      moveFocusRef.current = false;
      sameElement()?.focus();
    });
    return () => cancelAnimationFrame(frame);
  });

  // `Esc` у колонки: только если нажатие никто не обработал.
  useEffect(() => {
    if (!aside || !open) return;
    let overlay = false;
    const before = (event: KeyboardEvent) => {
      if (event.key === "Escape") overlay = document.querySelector(OVERLAYS) !== null;
    };
    const after = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !overlay && !event.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", before, true);
    window.addEventListener("keydown", after);
    return () => {
      window.removeEventListener("keydown", before, true);
      window.removeEventListener("keydown", after);
    };
  }, [aside, open, onClose]);

  const track = {
    onFocusCapture: (event: FocusEvent) => {
      focusedRef.current = { inside: true, selector: selectorOf(event.target) };
    },
    onBlurCapture: (event: FocusEvent) => {
      const to = event.relatedTarget;
      if (to !== null && !event.currentTarget.contains(to)) focusedRef.current.inside = false;
    },
  };

  const frame = positionItemId !== null && (
    <>
      <div className="sticky top-0 z-[6] flex items-start justify-between gap-2 border-b border-border-subtle bg-surface px-[18px] pt-3.5 pb-3">
        <div ref={setHeadSlot} className="min-w-0 flex-1" />
        <div className="flex flex-none gap-2">
          <Button
            ref={prevRef}
            type="button"
            variant="outline"
            size="icon"
            className="size-8 cursor-pointer"
            aria-label={PANEL_PREV_LABEL}
            disabled={prev === null}
            onClick={() => goTo("prev")}
          >
            <ArrowUp aria-hidden="true" />
          </Button>
          <Button
            ref={nextRef}
            type="button"
            variant="outline"
            size="icon"
            className="size-8 cursor-pointer"
            aria-label={PANEL_NEXT_LABEL}
            disabled={next === null}
            onClick={() => goTo("next")}
          >
            <ArrowDown aria-hidden="true" />
          </Button>
          <Button
            ref={closeRef}
            type="button"
            variant="outline"
            size="icon"
            className="size-8 cursor-pointer"
            aria-label={PANEL_CLOSE_LABEL}
            onClick={onClose}
          >
            <X aria-hidden="true" />
          </Button>
        </div>
      </div>
      <LineBody
        key={positionItemId}
        positionItemId={positionItemId}
        view={view}
        headSlot={headSlot}
        scrollRoot={container}
        headingId={headingId}
        {...rest}
      />
    </>
  );

  if (aside) {
    if (!open) return null;
    const column = (
      <aside
        ref={setContainer}
        data-testid="line-panel"
        aria-label={PANEL_ASIDE_LABEL}
        className="sticky top-16 max-h-[calc(100vh-76px)] overflow-y-auto rounded-md border border-border-default bg-surface text-sm text-fg"
        {...track}
      >
        {frame}
      </aside>
    );
    return slot === null ? column : createPortal(column, slot);
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
    >
      {/* Ширина — тем же вариантным префиксом, что у базового Sheet: простой `sm:max-w-*` его не побеждает. */}
      <SheetContent
        ref={setContainer}
        data-testid="line-sheet"
        side="right"
        showCloseButton={false}
        aria-labelledby={headingId}
        initialFocus={() => {
          if (!moveFocusRef.current) return closeRef.current ?? true;
          moveFocusRef.current = false;
          return sameElement() ?? true;
        }}
        finalFocus={returnFocus === undefined ? undefined : () => returnFocus() ?? true}
        className="gap-0 data-[side=right]:w-full overflow-y-auto bg-surface p-0 data-[side=right]:sm:max-w-[680px]"
        {...track}
      >
        {frame}
      </SheetContent>
    </Sheet>
  );
}
