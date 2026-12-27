import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KeepRowInPlace } from "./KeepRowInPlace";

/** Окно 900 px: таблица начинается на `split`, строка — на `row`; прокрутка сдвигает обе. */
let split = 0;
let row = 0;
let frames: FrameRequestCallback[] = [];

const rect = (top: number, height: number) => ({ top, bottom: top + height, height }) as DOMRect;
const settle = () => {
  while (frames.length > 0) frames.shift()!(0);
};
const view = (narrow: boolean, openLine: number | null) => (
  <KeepRowInPlace narrow={narrow} openLine={openLine}>
    <table>
      <tbody>
        <tr>
          <td>
            <button data-line-open="1" />
          </td>
        </tr>
      </tbody>
    </table>
  </KeepRowInPlace>
);

beforeEach(() => {
  frames = [];
  vi.stubGlobal("innerHeight", 900);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("scrollBy", (_x: number, y: number) => {
    split -= y;
    row -= y;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.dataset.lineOpen !== undefined) return rect(row, 20);
    return this.tagName === "TR" ? rect(row, 80) : rect(split, 2000);
  });
  HTMLElement.prototype.scrollIntoView = vi.fn(function (this: HTMLElement) {
    const by = row - 410;
    split -= by;
    row -= by;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("прокрутка при открытии панели", () => {
  it("таблица ниже шапки: подводится под неё вместе со строкой", () => {
    [split, row] = [607, 850];
    const { rerender } = render(view(false, null));
    rerender(view(true, 1));
    settle();
    expect([split, row]).toEqual([64, 307]);
  });

  it("строки над открытой стали выше: она стоит, где должна", () => {
    [split, row] = [607, 850];
    const { rerender } = render(view(false, null));
    rerender(view(true, 1));
    row += 120;
    settle();
    expect(row).toBe(307);
    expect(split).toBeLessThanOrEqual(64);
  });

  it("таблица уже прокручена: строка не двигается", () => {
    [split, row] = [-900, 500];
    const { rerender } = render(view(false, null));
    rerender(view(true, 1));
    settle();
    expect([split, row]).toEqual([-900, 500]);
  });

  it("строка у нижнего края поднимается целиком в окно", () => {
    [split, row] = [-900, 860];
    const { rerender } = render(view(false, null));
    rerender(view(true, 1));
    settle();
    expect(row).toBe(808);
  });

  it("начало строки под шапкой: при открытии строка выходит из-под неё", () => {
    [split, row] = [-900, 45];
    const { rerender } = render(view(false, null));
    rerender(view(true, 1));
    settle();
    expect(row).toBe(64);
  });

  it.each([
    ["начало под шапкой", 45, 64],
    ["низ за краем окна", 860, 808],
    ["видна целиком", 500, 500],
  ])("вход с открытой панелью и сохранённой прокруткой: %s", (_name, from, to) => {
    [split, row] = [-900, from];
    render(view(true, 1));
    settle();
    expect(row).toBe(to);
  });

  it("закрытие страницу назад не возвращает", () => {
    [split, row] = [64, 307];
    const { rerender } = render(view(true, 1));
    settle();
    rerender(view(false, null));
    settle();
    expect([split, row]).toEqual([64, 307]);
  });

  it("вход по ссылке: таблица под шапкой, далёкая строка — в окне", () => {
    [split, row] = [607, 3000];
    render(view(true, 1));
    settle();
    expect(row).toBe(410);
    expect(split).toBeLessThanOrEqual(64);
  });

  it("строки в таблице нет: подводится сама таблица", () => {
    [split, row] = [607, 850];
    const { rerender } = render(view(false, null));
    rerender(view(true, 2));
    settle();
    expect(split).toBe(64);
  });
});
