import { describe, expect, it } from "vitest";

import { objectClassChangeWarning } from "./objectClassCopy";

const TAIL = "объекта — их сравнения пересчитаются по новому классу";

describe("objectClassChangeWarning: склонения (спека «Класс — свойство объекта» §5)", () => {
  it("(1, 2) — оба предмета, родительный падеж", () => {
    expect(objectClassChangeWarning(1, 2)).toBe(
      `Класс сменится у 1 тендера и 2 договоров ${TAIL}`
    );
  });

  it("(2, 0) — только тендеры, договоров в тексте нет", () => {
    expect(objectClassChangeWarning(2, 0)).toBe(`Класс сменится у 2 тендеров ${TAIL}`);
  });

  it("(0, 1) — только договоры, тендеров в тексте нет", () => {
    expect(objectClassChangeWarning(0, 1)).toBe(`Класс сменится у 1 договора ${TAIL}`);
  });

  it("(0, 0) — предупреждения нет", () => {
    expect(objectClassChangeWarning(0, 0)).toBeNull();
  });

  it.each([
    [1, "тендера"],
    [2, "тендеров"],
    [5, "тендеров"],
    [11, "тендеров"],
    [21, "тендера"],
    [22, "тендеров"],
    [111, "тендеров"],
    [101, "тендера"],
  ])("%i тендеров склоняются как «%s»", (n, word) => {
    expect(objectClassChangeWarning(n, 0)).toBe(`Класс сменится у ${n} ${word} ${TAIL}`);
  });

  it.each([
    [1, "договора"],
    [5, "договоров"],
    [11, "договоров"],
    [21, "договора"],
  ])("%i договоров склоняются как «%s»", (n, word) => {
    expect(objectClassChangeWarning(0, n)).toBe(`Класс сменится у ${n} ${word} ${TAIL}`);
  });
});
