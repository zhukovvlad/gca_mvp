import { describe, expect, it } from "vitest";

import { focusLineAfterClose, neighbours, sameOrder, type LineOrder } from "./lineOrder";

const order = (all: number[], matching = all, rendered = matching): LineOrder => ({
  all,
  matching: new Set(matching),
  rendered: new Set(rendered),
});

describe("neighbours", () => {
  it("соседи по порядку таблицы, а не по номерам", () => {
    expect(neighbours(order([30, 10, 20]), 10)).toEqual({ prev: 30, next: 20 });
  });

  it("края: у первой нет предыдущей, у последней — следующей", () => {
    expect(neighbours(order([1, 2, 3]), 1)).toEqual({ prev: null, next: 2 });
    expect(neighbours(order([1, 2, 3]), 3)).toEqual({ prev: 2, next: null });
  });

  it("не прошедшие отбор пропускаются", () => {
    expect(neighbours(order([1, 2, 3, 4, 5], [1, 3, 5]), 3)).toEqual({ prev: 1, next: 5 });
  });

  it("строка вне отбора — ближайшие прошедшие отбор выше и ниже", () => {
    expect(neighbours(order([1, 2, 3, 4, 5], [1, 5]), 3)).toEqual({ prev: 1, next: 5 });
  });

  it("строка свёрнутой статьи — сосед, хотя не смонтирована", () => {
    expect(neighbours(order([1, 2, 3], [1, 2, 3], [1]), 1)).toEqual({ prev: null, next: 2 });
  });

  it("пустой отбор, одна строка и незнакомая строка — соседей нет", () => {
    expect(neighbours(order([1, 2, 3], []), 2)).toEqual({ prev: null, next: null });
    expect(neighbours(order([1]), 1)).toEqual({ prev: null, next: null });
    expect(neighbours(order([1, 2]), 9)).toEqual({ prev: null, next: null });
  });
});

describe("focusLineAfterClose", () => {
  it("показанная строка — она сама, даже вне отбора", () => {
    expect(focusLineAfterClose(order([1, 2, 3], [1], [1, 2]), 2)).toBe(2);
  });

  it("не показана — ближайшая показанная ниже, а не более близкая выше", () => {
    expect(focusLineAfterClose(order([1, 2, 3, 4, 5], [], [1, 5]), 2)).toBe(5);
  });

  it("ниже ничего нет — ближайшая выше", () => {
    expect(focusLineAfterClose(order([1, 2, 3, 4], [], [1, 2]), 4)).toBe(2);
  });

  it("ничего не показано или строки нет в порядке — null", () => {
    expect(focusLineAfterClose(order([1, 2], [1, 2], []), 1)).toBeNull();
    expect(focusLineAfterClose(order([1, 2]), 9)).toBeNull();
  });
});

describe("sameOrder", () => {
  it("равенство по составу и порядку", () => {
    expect(sameOrder(order([1, 2]), order([1, 2]))).toBe(true);
    expect(sameOrder(order([1, 2]), order([2, 1], [1, 2]))).toBe(false);
    expect(sameOrder(order([1, 2]), order([1, 2], [1]))).toBe(false);
    expect(sameOrder(order([1, 2], [1, 2], [1, 2]), order([1, 2], [1, 2], [2]))).toBe(false);
  });
});
