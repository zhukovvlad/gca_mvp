import { describe, expect, it } from "vitest";

import { cardUnit, deltaUnit, formatInUnit, rowUnit, type MoneyUnit } from "./moneyUnit";

const NB = "\u00a0";
const show = (amount: string, unit: MoneyUnit, sign = false) =>
  formatInUnit(amount, unit, { sign }).replaceAll(NB, " ");

const card = (amount: string) => show(amount, cardUnit([amount]));
const row = (amount: string) => show(amount, rowUnit([amount]));
const delta = (amount: string, of: MoneyUnit | null) => show(amount, deltaUnit(amount, of), true);

describe("cardUnit: единица одна на тендер по самой большой сумме", () => {
  it.each([
    ["99999999.99", "100,00 млн ₽"],
    ["100000000.00", "100,0 млн ₽"],
    ["999999999.99", "1 000,0 млн ₽"],
    ["1000000000.00", "1,00 млрд ₽"],
    ["20000000.00", "20,00 млн ₽"],
    ["-1200000000.00", "−1,20 млрд ₽"],
    ["20640000000.00", "20,64 млрд ₽"],
    ["85000.00", "0,09 млн ₽"],
    ["0.00", "0,00 млн ₽"],
  ])("%s → %s", (amount, text) => {
    expect(card(amount)).toBe(text);
  });

  it("берётся наибольший модуль набора, пустые пропускаются", () => {
    expect(cardUnit(["5000000.00", null, "-1500000000.00"])).toEqual({ suffix: "млрд ₽", digits: 2 });
    expect(cardUnit([null, "5000000.00"])).toEqual({ suffix: "млн ₽", digits: 2 });
    expect(cardUnit([])).toEqual({ suffix: "млн ₽", digits: 2 });
  });

  it("порог сравнивается с точной суммой, до округления", () => {
    expect(cardUnit(["99999999.999"]).digits).toBe(2);
    expect(cardUnit(["999999999.999"]).suffix).toBe("млн ₽");
  });
});

describe("rowUnit: единица своя у строки свода", () => {
  it.each([
    ["1000000000.00", "1,00 млрд ₽"],
    ["310000000.00", "310,0 млн ₽"],
    ["5000000.00", "5,00 млн ₽"],
    ["85000.00", "85,0 тыс. ₽"],
    ["999.00", "999,00 ₽"],
  ])("%s → %s", (amount, text) => {
    expect(row(amount)).toBe(text);
  });
});

describe("deltaUnit: разница в своей единице", () => {
  const billions = cardUnit(["12000000000.00"]);
  const millions = cardUnit(["540000000.00"]);

  it("одна и та же разница на разных поверхностях", () => {
    expect(delta("310000000.00", billions)).toBe("+310 млн ₽");
    expect(delta("310000000.00", millions)).toBe("+310,0 млн ₽");
    expect(delta("310000000.00", null)).toBe("+310 млн ₽");
    expect(delta("85000.00", billions)).toBe("+85 тыс. ₽");
    expect(delta("-85000.00", null)).toBe("−85 тыс. ₽");
  });

  it("к миллиардам переходит с 999,5 млн, чтобы не писать «1 000 млн»", () => {
    expect(delta("999600000.00", billions)).toBe("+1,00 млрд ₽");
    expect(delta("999400000.00", billions)).toBe("+999 млн ₽");
  });

  it("в своде миллионы: без знаков от 100 млн, один знак ниже", () => {
    expect(delta("99000000.00", null)).toBe("+99,0 млн ₽");
    expect(delta("100000000.00", null)).toBe("+100 млн ₽");
  });

  it("меньше тысячи — рубли без копеек", () => {
    expect(delta("-512.40", null)).toBe("−512 ₽");
  });
});

describe("formatInUnit", () => {
  const unit: MoneyUnit = { suffix: "млн ₽", digits: 2 };

  it("неразрывные пробелы между разрядами и перед единицей", () => {
    expect(formatInUnit("12345678901234.56", unit)).toBe(`12${NB}345${NB}678,90${NB}млн${NB}₽`);
  });

  it("у нуля нет знака, в том числе у «-0.00» и у того, что округлилось до нуля", () => {
    expect(show("-0.00", unit, true)).toBe("0,00 млн ₽");
    expect(show("1.00", unit, true)).toBe("0,00 млн ₽");
    expect(show("-1.00", unit)).toBe("0,00 млн ₽");
  });
});
