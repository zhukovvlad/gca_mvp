/** Ширины столбцов «Хода торга» при схеме и измерение подписей шрифтом страницы. */
import { useEffect, useLayoutEffect, useState, type RefObject } from "react";

import type { TenderCard, TenderOurClass } from "@/types/domain";

import { orderedRows, placeRounds, rankedRound } from "./biddingModel";
import { schemeColumns, type SchemeColumns } from "./schemeGeometry";
import * as copy from "./tenderCopy";

let canvas: CanvasRenderingContext2D | null | undefined;

/** Ширина строки; без canvas (jsdom) — оценка по числу знаков. */
export function textWidth(text: string, size = 13, weight = 600): number {
  if (canvas === undefined) {
    canvas =
      typeof CanvasRenderingContext2D === "undefined" ? null : document.createElement("canvas").getContext("2d");
  }
  if (!canvas) return text.length * size * 0.55;
  canvas.font = `${weight} ${size}px ${getComputedStyle(document.body).fontFamily}`;
  return canvas.measureText(text).width;
}

/** До загрузки шрифтов ширины подписей неверны: после неё их меряют заново. */
export function useFontsReady(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let alive = true;
    void document.fonts?.ready.then(() => alive && setReady(true));
    return () => {
      alive = false;
    };
  }, []);
  return ready;
}

export interface SchemeColumnLayout extends SchemeColumns {
  /** Самое длинное имя справа от схемы. */
  nameWidth: number;
}

/**
 * Меряется рамка таблицы, а не сама таблица: её ширина от раздаваемых столбцов не зависит, поэтому
 * наблюдатель не зацикливается.
 */
export function useSchemeColumns(
  frame: RefObject<HTMLElement | null>,
  card: TenderCard,
  our: TenderOurClass | undefined,
  active: boolean,
): SchemeColumnLayout | null {
  const [size, setSize] = useState({ width: 0, viewport: 0 });
  useFontsReady();

  useLayoutEffect(() => {
    const node = frame.current;
    if (!node || !active) return;
    const measure = () => {
      // Без рамки по пикселю с двух сторон.
      const width = Math.max(0, node.getBoundingClientRect().width - 2);
      const viewport = window.innerWidth;
      setSize((previous) =>
        previous.width === width && previous.viewport === viewport ? previous : { width, viewport },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [frame, active]);

  if (!active) return null;
  const names = orderedRows(card).ranked.map((p) => p.title);
  const final = rankedRound(card);
  if (our?.reason === null && our.rounds.some((r) => r.round_id === final?.id && r.whole)) names.push(copy.OUR_ROW);
  const nameWidth = Math.ceil(Math.max(0, ...names.map((name) => textWidth(name))));
  const columns = schemeColumns({
    ...size,
    stages: card.rounds.length,
    placeStages: placeRounds(card).length,
    nameWidth,
    showOur: our === undefined || our.reason === null,
  });
  return columns && { ...columns, nameWidth };
}
