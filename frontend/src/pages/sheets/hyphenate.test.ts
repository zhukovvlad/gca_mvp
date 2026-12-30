import { describe, expect, it } from "vitest";

import { hyphenate } from "./hyphenate";

const shown = (text: string) => hyphenate(text).replaceAll("\u00ad", "-");

describe("Переносы в названиях разделов", () => {
  it("длинные слова получают мягкие переносы по слогам", () => {
    expect(shown("Подготовительные")).toBe("Под-го-то-ви-тель-ные");
    expect(shown("Перегородки")).toBe("Пе-ре-го-род-ки");
  });
  it("короткие слова, числа и латиница не трогаются", () => {
    expect(shown("Котёл 2.1 ЗИП Norden")).toBe("Котёл 2.1 ЗИП Norden");
  });
  it("одна буква не отрывается", () => {
    expect(shown("Аренда")).toBe("Арен-да");
  });
});
