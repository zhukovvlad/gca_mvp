import { vi } from "vitest";

/**
 * jsdom раскладку не считает: ширину рамке схемы и середины станциям задаёт эта подмена, а наблюдатель
 * размеров зовёт измерение сразу при подписке, как это делает браузер. Этап 3000 + N стоит на x = 100 + 200·(N−1).
 * `frameWidth` — ширина рамки таблицы: от неё зависят ширины столбцов и места справа от имён.
 */
export function mockSchemeLayout(frameWidth = 1600): () => void {
  const previous = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    private readonly callback: (entries: ResizeObserverEntry[]) => void;
    constructor(callback: (entries: ResizeObserverEntry[]) => void) {
      this.callback = callback;
    }
    observe() {
      // Чужие наблюдатели (подсказки) разбирают список записей.
      this.callback([]);
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  const original = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const station = this.getAttribute("data-station");
    if (station !== null) return new DOMRect(100 + 200 * (Number(station) - 3001), 0, 0, 0);
    if (this.getAttribute("data-testid") === "scheme-box") return new DOMRect(0, 0, 700, 210);
    if (this.getAttribute("data-testid") === "scheme-frame") return new DOMRect(0, 0, frameWidth, 0);
    return original.call(this);
  });
  return () => {
    globalThis.ResizeObserver = previous;
    vi.restoreAllMocks();
  };
}
