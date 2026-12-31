import { describe, expect, it } from "vitest";

import { afterAction, currentWord, keyTarget, visibleWords, wordSections, type WordItem } from "./wordsModel";

const item = (word: string, group: WordItem["group"]): WordItem => ({ word, group, rows: [1], spellings: [word] });
const ITEMS = [item("Гамма", "plain"), item("Norden", "latin"), item("Орлов", "name"), item("Дюбель", "other"), item("Петров", "name")];
const words = (list: WordItem[]) => list.map((i) => i.word);

describe("группы слов", () => {
  it("порядок экрана, внутри группы — порядок ответа", () => {
    expect(wordSections(ITEMS).map((s) => [s.group, words(s.items)])).toEqual([
      ["name", ["Орлов", "Петров"]],
      ["other", ["Дюбель"]],
      ["latin", ["Norden"]],
      ["plain", ["Гамма"]],
    ]);
  });

  it("пустых групп нет", () => {
    expect(wordSections([item("Norden", "latin")]).map((s) => s.group)).toEqual(["latin"]);
    expect(wordSections([])).toEqual([]);
  });

  it("слово без группы от сервера не пропадает", () => {
    const bare = { word: "Вишнёв", rows: [1] };
    expect(wordSections([bare as WordItem]).map((s) => [s.group, words(s.items)])).toEqual([["other", ["Вишнёв"]]]);
  });

  it("свёрнутая группа не видна, раскрытая — в конце", () => {
    const sections = wordSections(ITEMS);
    expect(words(visibleWords(sections, false))).toEqual(["Орлов", "Петров", "Дюбель", "Norden"]);
    expect(words(visibleWords(sections, true))).toEqual(["Орлов", "Петров", "Дюбель", "Norden", "Гамма"]);
  });
});

describe("выбор слова", () => {
  const list = [item("А", "name"), item("Б", "name"), item("В", "other")];

  it("выбранное остаётся, пропавшее и пустой выбор — первое видимое", () => {
    expect(currentWord(list, "Б")).toBe("Б");
    expect(currentWord(list, "Я")).toBe("А");
    expect(currentWord(list, null)).toBe("А");
    expect(currentWord([], "А")).toBeNull();
  });

  it("после действия — следующее, у последнего — предыдущее, у единственного — никакое", () => {
    expect(afterAction(list, "А")).toBe("Б");
    expect(afterAction(list, "В")).toBe("Б");
    expect(afterAction([list[0]], "А")).toBeNull();
    expect(afterAction(list, "Я")).toBeNull();
  });

  it.each([
    ["ArrowRight", "Б", "В"],
    ["ArrowDown", "Б", "В"],
    ["ArrowLeft", "Б", "А"],
    ["ArrowUp", "Б", "А"],
    ["ArrowRight", "В", "В"],
    ["ArrowLeft", "А", "А"],
    ["Home", "В", "А"],
    ["End", "А", "В"],
  ])("%s от «%s» ведёт на «%s»", (key, from, to) => {
    expect(keyTarget(list, from, key)).toBe(to);
  });

  it("прочие клавиши не переходы", () => {
    expect(keyTarget(list, "А", "Enter")).toBeNull();
    expect(keyTarget(list, "Я", "ArrowRight")).toBeNull();
  });
});
