import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { sampleModelState, sampleOutgoing, sampleOutgoingPart, sampleSheet } from "@/test/fixtures";
import { server } from "@/test/server";
import { DEFAULT_TEST_USER, renderWithProviders, waitForDialogFocus } from "@/test/utils";
import type { SheetModelState, SheetOutgoing, SheetWordGroup, WordItem } from "@/types/sheets";

import SheetCheckPage from "./SheetCheckPage";

const NEVER = sampleModelState({ never_sent: true, total: null, needs_confirm: null, price_usd: null, done: 0 });

const word = (w: string, group: SheetWordGroup, rows: number[]): WordItem => ({ word: w, group, rows, spellings: [w] });

/** По слову на строку; у «Орлов» две строки. Порядок ответа не совпадает с порядком групп. */
const WORDS = [
  word("Гамма", "plain", [5]),
  word("Norden", "latin", [4]),
  word("Орлов", "name", [1, 2]),
  word("Дюбель", "other", [3]),
  word("Дельта", "plain", [6]),
];

const TITLES: Record<number, string> = {
  1: "Кладка Орлов",
  2: "Стяжка Орлов",
  3: "Крепёж Дюбель",
  4: "Фасад Norden",
  5: "Гамма настенная",
  6: "Дельта напольная",
};

/** Ответ окна из списка слов: строки — все, названные словами. */
function answer(words: WordItem[] = WORDS, patch: Partial<SheetOutgoing> = {}): SheetOutgoing {
  const nos = [...new Set(words.flatMap((w) => w.rows))].sort((a, b) => a - b);
  const title = (no: number) => TITLES[no] ?? `Строка ${words.find((w) => w.rows.includes(no))!.word}`;
  return sampleOutgoing({
    rows: [],
    parts: [sampleOutgoingPart({ row_nos: nos, lines: nos.map((no) => `${no}|работа|${title(no)}|шт|5|`) })],
    unfamiliar: words,
    hidden: [],
    held: [],
    releasable: [],
    ...patch,
  });
}

const without = (...gone: string[]) => answer(WORDS.filter((w) => !gone.includes(w.word)));

interface Setup {
  model?: SheetModelState;
  outgoing?: () => SheetOutgoing;
}

async function open({ model = NEVER, outgoing = () => answer() }: Setup = {}) {
  const user = userEvent.setup();
  server.use(
    http.get("/api/auth/me", () => HttpResponse.json(DEFAULT_TEST_USER)),
    http.get("/api/v1/sheets/1", () => HttpResponse.json(sampleSheet({ model }))),
    http.get("/api/v1/sheets/1/outgoing", () => HttpResponse.json(outgoing()))
  );
  renderWithProviders(
    <Routes>
      <Route path="/sheets/:sheetId" element={<SheetCheckPage />} />
    </Routes>,
    { initialRoute: "/sheets/1", initialUser: DEFAULT_TEST_USER }
  );
  await user.click(await screen.findByRole("button", { name: /Проверить моделью|Посмотреть и отправить/ }));
  const dialog = await screen.findByRole("dialog", { name: "Что уйдёт модели" });
  await waitForDialogFocus();
  await within(dialog).findByRole("tab", { name: /Незнакомые слова/ });
  return { user, dialog };
}

function captureChanges(respond: () => Response) {
  const bodies: unknown[] = [];
  server.use(
    http.put("/api/v1/sheets/1/outgoing", async ({ request }) => {
      bodies.push(await request.json());
      return respond();
    })
  );
  return bodies;
}

const chips = (dialog: HTMLElement) => Array.from(dialog.querySelectorAll<HTMLElement>("button[data-word]"));
const chip = (dialog: HTMLElement, w: string) => chips(dialog).find((c) => c.dataset.word === w)!;
const names = (dialog: HTMLElement) => chips(dialog).map((c) => c.textContent);
const panel = (dialog: HTMLElement) => within(dialog).getByRole("complementary", { name: "Строки слова" });
const selected = (dialog: HTMLElement) => within(panel(dialog)).getByRole("heading").textContent;
const fold = (dialog: HTMLElement) => within(dialog).getByRole("button", { name: /Обычные слова в начале фразы/ });
const tabWords = (dialog: HTMLElement) => within(dialog).getByRole("tab", { name: /Незнакомые слова/ });
const hide = (dialog: HTMLElement) => within(panel(dialog)).getByRole("button", { name: "Скрыть слово" });

describe("Вкладка «Незнакомые слова»", () => {
  it("группы в порядке экрана с числами, последняя свёрнута с приглашением", async () => {
    const { dialog } = await open();
    expect(within(dialog).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "Похожи на имена и места1",
      "Остальные русские слова1",
      "Латиницей1",
      "Орлов",
    ]);
    expect(names(dialog)).toEqual(["Орлов 2", "Дюбель", "Norden"]);
    expect(fold(dialog)).toHaveAttribute("aria-expanded", "false");
    expect(fold(dialog)).toHaveTextContent(
      "Обычные слова в начале фразы 2. Просмотрите и их: среди них может быть фамилия."
    );
    expect(tabWords(dialog)).toHaveTextContent("Незнакомые слова 5");
  });

  it("пустая группа не показывается", async () => {
    const { dialog } = await open({ outgoing: () => answer([word("Norden", "latin", [4])]) });
    expect(within(dialog).queryByText("Похожи на имена и места")).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: /Обычные слова/ })).not.toBeInTheDocument();
  });

  it("раскрытая группа переживает переключение вкладок", async () => {
    const { user, dialog } = await open();
    await user.click(fold(dialog));
    expect(names(dialog)).toEqual(["Орлов 2", "Дюбель", "Norden", "Гамма", "Дельта"]);
    await user.click(within(dialog).getByRole("tab", { name: /Весь текст/ }));
    await user.click(tabWords(dialog));
    expect(fold(dialog)).toHaveAttribute("aria-expanded", "true");
  });

  it("при открытии выбрано первое видимое; нажатие показывает строки слова с выделением", async () => {
    const { user, dialog } = await open();
    expect(selected(dialog)).toBe("Орлов");
    expect(within(panel(dialog)).getAllByRole("listitem")).toHaveLength(2);
    await user.click(chip(dialog, "Norden"));
    expect(chip(dialog, "Norden")).toHaveAttribute("aria-pressed", "true");
    expect(chip(dialog, "Орлов")).toHaveAttribute("aria-pressed", "false");
    const [row] = within(panel(dialog)).getAllByRole("listitem");
    expect(row).toHaveTextContent("4Фасад Norden5 шт");
    expect(row.querySelector("mark")).toHaveTextContent("Norden");
  });

  it("слово только в единице тоже выделено", async () => {
    const outgoing = () =>
      answer([word("компл", "other", [7])], {
        parts: [sampleOutgoingPart({ row_nos: [7], lines: ["1|работа|Полка|компл|2|"] })],
      });
    const { dialog } = await open({ outgoing });
    expect(panel(dialog).querySelector("mark")).toHaveTextContent("компл");
  });

  it("выделены все написания слова целиком, а более длинное слово рядом — нет", async () => {
    const outgoing = () =>
      answer([{ ...word("Полка", "other", [7, 8]), spellings: ["Полка", "ПОЛКА", "полка"] }], {
        parts: [
          sampleOutgoingPart({
            row_nos: [7, 8],
            lines: ["1|работа|Полками, Полка²; Полка-1|ПОЛКА|2|полка полкам", "2|работа|[объект] ПОЛКА2 подПолка|м|1|"],
          }),
        ],
      });
    const { dialog } = await open({ outgoing });
    const marks = within(panel(dialog))
      .getAllByRole("listitem")
      .map((row) => [...row.querySelectorAll("mark")].map((m) => m.textContent));
    expect(marks).toEqual([["Полка", "полка", "ПОЛКА"], ["ПОЛКА"]]);
  });

  it("21 строка: видно 20 и кнопка; у другого слова список снова свёрнут", async () => {
    const many = Array.from({ length: 21 }, (_, i) => 100 + i);
    const outgoing = () => answer([word("Орлов", "name", many), word("Norden", "latin", [4])]);
    const { user, dialog } = await open({ outgoing });
    expect(within(panel(dialog)).getAllByRole("listitem")).toHaveLength(21);
    await user.click(within(panel(dialog)).getByRole("button", { name: "Показать все строки (21)" }));
    expect(within(panel(dialog)).getAllByRole("listitem")).toHaveLength(21);
    expect(within(panel(dialog)).queryByRole("button", { name: /Показать все/ })).not.toBeInTheDocument();
    expect(within(panel(dialog)).getByRole("list")).toHaveFocus();
    await user.click(chip(dialog, "Norden"));
    await user.click(chip(dialog, "Орлов"));
    expect(within(panel(dialog)).getByRole("button", { name: "Показать все строки (21)" })).toBeInTheDocument();
  });

  it("20 строк — кнопки «Показать все» нет", async () => {
    const twenty = Array.from({ length: 20 }, (_, i) => 100 + i);
    const { dialog } = await open({ outgoing: () => answer([word("Орлов", "name", twenty)]) });
    expect(within(panel(dialog)).getAllByRole("listitem")).toHaveLength(20);
    expect(within(panel(dialog)).queryByRole("button", { name: /Показать все/ })).not.toBeInTheDocument();
  });

  it("«Скрыть слово» и «Не отправлять строки» — для слова, которое показано справа", async () => {
    const { user, dialog } = await open();
    const bodies = captureChanges(() => HttpResponse.json(answer()));
    await user.click(within(panel(dialog)).getByRole("button", { name: "Не отправлять строки (2)" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    await user.click(chip(dialog, "Norden"));
    await waitFor(() => expect(hide(dialog)).toBeEnabled());
    await user.click(hide(dialog));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies).toEqual([
      { revision: 1, skip: [1, 2] },
      { revision: 1, hide: ["Norden"] },
    ]);
  });

  it("после действия выбрано следующее слово, фокус на нём", async () => {
    const { user, dialog } = await open();
    captureChanges(() => HttpResponse.json(without("Дюбель")));
    await user.click(chip(dialog, "Дюбель"));
    await user.click(hide(dialog));
    await waitFor(() => expect(chip(dialog, "Norden")).toHaveFocus());
    expect(selected(dialog)).toBe("Norden");
  });

  it("у последнего — предыдущее", async () => {
    const { user, dialog } = await open();
    captureChanges(() => HttpResponse.json(without("Norden")));
    await user.click(chip(dialog, "Norden"));
    await user.click(hide(dialog));
    await waitFor(() => expect(chip(dialog, "Дюбель")).toHaveFocus());
  });

  it("действие убрало и следующее слово — выбрано первое видимое", async () => {
    const { user, dialog } = await open();
    captureChanges(() => HttpResponse.json(without("Дюбель", "Norden")));
    await user.click(chip(dialog, "Дюбель"));
    await user.click(hide(dialog));
    await waitFor(() => expect(chip(dialog, "Орлов")).toHaveFocus());
    expect(selected(dialog)).toBe("Орлов");
  });

  it("отказ — выбор и строки прежние", async () => {
    const { user, dialog } = await open();
    captureChanges(() => HttpResponse.json({ detail: { code: "word_not_found", message: "x" } }, { status: 422 }));
    await user.click(chip(dialog, "Дюбель"));
    await user.click(hide(dialog));
    expect(await screen.findByText("Такого текста в ведомости нет.")).toBeInTheDocument();
    await waitFor(() => expect(chip(dialog, "Дюбель")).toHaveFocus());
    expect(selected(dialog)).toBe("Дюбель");
    expect(panel(dialog)).toHaveTextContent("Крепёж Дюбель");
  });

  it("свёрнутая группа с выбранным словом — выбрано первое видимое, фокус на кнопке", async () => {
    const { user, dialog } = await open();
    await user.click(fold(dialog));
    await user.click(chip(dialog, "Гамма"));
    await user.click(fold(dialog));
    expect(selected(dialog)).toBe("Орлов");
    expect(fold(dialog)).toHaveFocus();
    expect(chips(dialog).filter((c) => c.tabIndex === 0)).toEqual([chip(dialog, "Орлов")]);
    await user.click(fold(dialog));
    expect(selected(dialog)).toBe("Орлов");
  });

  it("видимых слов нет, свёрнутые есть — приглашение раскрыть", async () => {
    const { user, dialog } = await open({ outgoing: () => answer([word("Гамма", "plain", [5])]) });
    expect(panel(dialog)).toHaveTextContent("Раскройте группу или выберите слово");
    await user.click(fold(dialog));
    expect(selected(dialog)).toBe("Гамма");
  });

  it("слов нет — текст на всю вкладку", async () => {
    const { dialog } = await open({ outgoing: () => answer([]) });
    expect(within(dialog).getByRole("tabpanel")).toHaveTextContent(
      "Незнакомых слов не осталось. Проверьте вкладку «Весь текст»."
    );
    expect(within(dialog).queryByRole("complementary")).not.toBeInTheDocument();
  });

  it("убрано последнее видимое слово, остались свёрнутые — фокус на кнопке раскрытия", async () => {
    const two = [word("Norden", "latin", [4]), word("Гамма", "plain", [5])];
    const { user, dialog } = await open({ outgoing: () => answer(two) });
    captureChanges(() => HttpResponse.json(answer([two[1]])));
    await user.click(hide(dialog));
    await waitFor(() => expect(fold(dialog)).toHaveFocus());
    expect(panel(dialog)).toHaveTextContent("Раскройте группу или выберите слово");
  });

  it("убрано последнее слово — фокус на вкладке", async () => {
    const { user, dialog } = await open({ outgoing: () => answer([word("Norden", "latin", [4])]) });
    captureChanges(() => HttpResponse.json(answer([])));
    await user.click(hide(dialog));
    await waitFor(() => expect(tabWords(dialog)).toHaveFocus());
  });

  it("стрелки, Home и End ходят через группы, свёрнутую не трогают, на краях стоят", async () => {
    const { user, dialog } = await open();
    chip(dialog, "Орлов").focus();
    const step = async (key: string, to: string) => {
      await user.keyboard(`{${key}}`);
      expect(chip(dialog, to)).toHaveFocus();
      expect(selected(dialog)).toBe(to);
    };
    await step("ArrowLeft", "Орлов");
    await step("ArrowRight", "Дюбель");
    await step("ArrowDown", "Norden");
    await step("ArrowRight", "Norden");
    await step("Home", "Орлов");
    await step("End", "Norden");
    await step("ArrowUp", "Дюбель");
  });

  it("список слов — одна остановка Tab, на выбранном", async () => {
    const { user, dialog } = await open();
    await user.click(chip(dialog, "Дюбель"));
    expect(chips(dialog).filter((c) => c.tabIndex === 0)).toEqual([chip(dialog, "Дюбель")]);
  });

  it("повторное подтверждение: слова и число строк по показанным частям, переключатель выбор не ломает", async () => {
    const outgoing = () =>
      answer([], {
        parts: [
          sampleOutgoingPart({ state: "done", row_nos: [1], lines: ["1|работа|Кладка Орлов|шт|5|"] }),
          sampleOutgoingPart({ request_hash: "hash-b", row_nos: [2], lines: ["1|работа|Стяжка Орлов|шт|5|"] }),
        ],
        unfamiliar: [word("Norden", "latin", [1]), word("Орлов", "name", [1, 2])],
      });
    const model = sampleModelState({ done: 1, total: 2, needs_confirm: 1, price_usd: "0.0600" });
    const { user, dialog } = await open({ model, outgoing });
    expect(names(dialog)).toEqual(["Орлов"]);
    expect(within(panel(dialog)).getByRole("button", { name: "Не отправлять строку" })).toBeInTheDocument();
    const all = within(dialog).getByRole("switch", { name: "Показать всю ведомость" });
    await user.click(all);
    expect(names(dialog)).toEqual(["Орлов 2", "Norden"]);
    expect(selected(dialog)).toBe("Орлов");
    await user.click(chip(dialog, "Norden"));
    await user.click(all);
    expect(selected(dialog)).toBe("Орлов");
  });

  it("569 слов открываются и листаются без заметной задержки", async () => {
    const list = Array.from({ length: 569 }, (_, i) => word(`Слово${i}`, "other", [i + 1]));
    const started = performance.now();
    const { dialog } = await open({ outgoing: () => answer(list) });
    expect(chips(dialog)).toHaveLength(569);
    expect(within(panel(dialog)).getAllByRole("listitem")).toHaveLength(1);
    chip(dialog, "Слово0").focus();
    for (let i = 0; i < 10; i += 1) fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(selected(dialog)).toBe("Слово10");
    expect(performance.now() - started).toBeLessThan(15_000);
  }, 30_000);
});
