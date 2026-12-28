import { readFileSync } from "node:fs";

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { sampleStagePositions, sampleStageSummary, stageSummaryWithUnknownSecondColumn } from "@/test/fixtures";
import { useStagePositions } from "@/services/queries";
import type { MoneyPair, StageSummary, StageSummaryCell, StageSummaryChange, StageSummaryRow, StageSummaryTotalCell } from "@/types/domain";
import { ABSENT_TITLE, KIND_LABEL, REASON_LABEL, STATE_LABEL } from "./cellCopy";
import { worksHeading } from "./drilldownCopy";
import { StageSummaryTable } from "./StageSummaryTable";
import { ChangeBadge, SummaryCell, SummaryTotalCell } from "./SummaryCell";

/**
 * Мок `useStagePositions` — тем же приёмом, что `PositionDrilldown.test.tsx`
 * (частичный `importActual`, чтобы не терять `apiErrorCode`): `StageSummaryTable`
 * монтирует `PositionDrilldown` под своей кнопкой «Работы», и её тесты этого
 * файла (задача 11, ниже) настраивают мок сами; остальные тесты кнопку не
 * нажимают, и мок для них молчит.
 */
vi.mock("@/services/queries", async (importActual) => ({
  ...(await importActual<object>()),
  useStagePositions: vi.fn(),
}));
const mockedUseStagePositions = vi.mocked(useStagePositions);

/**
 * Пропсы, которых требует `StageSummaryTable` для запроса разложения
 * (задача 11 плана: `tenderId`, `offerIds`) — механически на КАЖДОМ рендере
 * файла, включая тесты, не имеющие отношения к кнопке «Работы»: пропсы не
 * сделаны опциональными нарочно (см. бриф задачи), а `sampleStageSummary`
 * несёт `tender.id = 300` и участник с `offer_id` 7001/7002/7004 — значения
 * здесь те же, что у страницы в проде.
 */
const TABLE_PROPS = { tenderId: 300, offerIds: [7001, 7002], allocateLink: () => null };

/**
 * Таблица свода — состояния рисуются ПО ДАННЫМ, а не выводятся клиентом из
 * других полей (спека 2026-08-27-stage-summary-design.md §2.5–§2.7, §2.9,
 * §2.13; Global 13). Числа и порядок строк — из `sampleStageSummary`
 * (`frontend/src/test/fixtures.ts`), а не из брифа задачи: фикстура прошла
 * инвариантный набор `fixtures.test.ts` и она источник истины.
 */
describe("Таблица свода — состояния по данным (спека §2.5–§2.7, §2.9, §2.13)", () => {
  it("порядок строк — как пришёл с сервера; «Итого по КП» первой, «Без статьи» последней", () => {
    // Строки развёрнуты: порядок фикстуры совпадает и с кодом, и с алфавитом, и с величиной вклада.
    const reversed: StageSummary = { ...sampleStageSummary, rows: [...sampleStageSummary.rows].reverse() };
    expect(reversed.rows.map((row) => row.code)).toEqual(["6", "2"]);

    render(<StageSummaryTable summary={reversed} {...TABLE_PROPS} />);
    const bodyRows = within(screen.getAllByRole("rowgroup")[1]).getAllByRole("row");
    expect(bodyRows).toHaveLength(4);
    ["Итого по КП", "Фасадные работы", "Котлован", "Без статьи"].forEach((title, i) =>
      expect(bodyRows[i]).toHaveTextContent(title),
    );
  });

  /** Ширину колонки диктует самая широкая ячейка; здесь проверяется только то, чем раскладка запрошена. */
  it("колонка классификатора зажата по ширине и переносит наименование — на всех ячейках первой колонки, включая раскрытого ребёнка", async () => {
    const user = userEvent.setup();
    const { container } = render(<StageSummaryTable summary={sampleStageSummary} {...TABLE_PROPS} />);

    // Раскрываем статью: дефект был именно в раскрытом состоянии, и ячейка
    // ребёнка (`pl-8`) до раскрытия не рендерится вовсе.
    await user.click(screen.getByRole("button", { name: /Раскрыть/ }));

    const firstCells = Array.from(container.querySelectorAll("table tr > *:first-child"));
    // Точное число, а не «не меньше»: шапка + два корня + раскрытый ребёнок +
    // «Нераспределённое» + «Итого». С `>=` молча сузившийся селектор оставил бы
    // тест зелёным, проверив меньше ячеек, чем он обещает.
    expect(firstCells).toHaveLength(6);
    for (const cell of firstCells) {
      expect(cell).toHaveClass("min-w-[240px]");
      expect(cell).toHaveClass("max-w-[420px]");
      // Перенос: примитив shadcn несёт `whitespace-nowrap`, и зажим без
      // переноса кладёт наименование поверх соседней колонки — хуже, чем его
      // отсутствие. Проверяются ОБА направления: свой класс стоит И чужой снят.
      // Второе утверждение не лишнее: `whitespace-nowrap` сегодня выбрасывает
      // `twMerge` внутри `cn`, и без этой строки замена `cn` на `clsx` вернула
      // бы дефект целиком при зелёном тесте.
      expect(cell).toHaveClass("whitespace-normal");
      expect(cell).not.toHaveClass("whitespace-nowrap");
      // Подпись строки — по верхней строке, как её числа: она бывает в две-три
      // строки, и центрирование увело бы её с линии собственных сумм.
      expect(cell).toHaveClass("align-top");
    }

    // Разрыв внутри длинного слова — третья половина той же работы, и у неё
    // свой носитель: `break-words` на самом наименовании и `min-w-0`, без
    // которого флекс-элемент не сузится.
    const titles = screen.getAllByTestId("row-title");
    expect(titles).toHaveLength(3);
    for (const title of titles) {
      expect(title).toHaveClass("break-words");
      expect(title).toHaveClass("min-w-0");
    }
  });

  it.each([
    ["removed", "снято"],
    ["not_evaluated", "не оценивалась"],
    ["absent", "—"],
  ])("state=%s рисует «%s» — по полю, а не по сумме", (state, label) => {
    // amount=999.00 намеренно противоречит state: если бы рендер выводил
    // состояние из суммы, тест поймал бы это здесь.
    const cell = { ...sampleStageSummary.rows[0].cells[0], state, amount: { net: "999.00", shown: "999.00" } } as StageSummaryCell;
    render(
      <table>
        <tbody>
          <tr>
            <SummaryCell cell={cell} />
          </tr>
        </tbody>
      </table>
    );
    expect(screen.getByRole("cell")).toHaveTextContent(label);
    expect(screen.getByRole("cell")).not.toHaveTextContent("999");
  });

  it("прочерк — простой знак с пояснением, «не оценивалась» — слова, «снято» — тревожный тег", () => {
    const render_ = (state: "absent" | "removed" | "not_evaluated") => {
      const cell = { ...sampleStageSummary.rows[0].cells[0], state, amount: null } as StageSummaryCell;
      return render(
      <table>
        <tbody>
          <tr>
            <SummaryCell cell={cell} />
          </tr>
        </tbody>
      </table>
      );
    };
    const dash = render_("absent");
    expect(screen.getByTestId("cell-dash")).toHaveTextContent("—");
    expect(screen.getByTestId("cell-dash")).toHaveAttribute("title", ABSENT_TITLE);
    expect(screen.getByRole("cell").querySelector(".bg-warning-soft")).toBeNull();
    dash.unmount();

    const notEvaluated = render_("not_evaluated");
    expect(screen.getByText("не оценивалась")).toHaveClass("text-fg-tertiary");
    expect(screen.getByRole("cell").querySelector(".bg-surface-sunken")).toBeNull();
    notEvaluated.unmount();

    render_("removed");
    expect(screen.queryByTestId("cell-dash")).not.toBeInTheDocument();
    expect(screen.getByText("снято")).toHaveClass("bg-warning-soft");
  });

  /** Неизвестная ставка гасит только число: состояние ячейки от ставки не зависит. */
  it.each([
    ["removed", "снято"],
    ["not_evaluated", "не оценивалась"],
    ["absent", "—"],
  ])(
    "amount_unavailable_reason не гасит state=%s — остаётся «%s», а не «нет базы НДС»",
    (state, label) => {
      const cell = {
        ...sampleStageSummary.rows[0].cells[0],
        state,
        amount: null,
        amount_unavailable_reason: "unknown_vat_base",
      } as StageSummaryCell;
      render(
        <table>
          <tbody>
            <tr>
              <SummaryCell cell={cell} />
            </tr>
          </tbody>
        </table>
      );
      expect(screen.getByRole("cell")).toHaveTextContent(label);
      expect(screen.getByRole("cell")).not.toHaveTextContent("нет базы НДС");
    }
  );

  it("amount_unavailable_reason гасит сумму ТОЛЬКО у state=amount — «нет базы НДС» вместо числа", () => {
    const cell = {
      ...sampleStageSummary.rows[0].cells[0],
      state: "amount",
      amount: { net: "999.00", shown: "999.00" },
      amount_unavailable_reason: "unknown_vat_base",
    } as StageSummaryCell;
    render(
      <table>
        <tbody>
          <tr>
            <SummaryCell cell={cell} />
          </tr>
        </tbody>
      </table>
    );
    expect(screen.getByRole("cell")).toHaveTextContent("нет базы НДС");
    expect(screen.getByRole("cell")).not.toHaveTextContent("999");
  });

  /** У агрегата нет состояний статьи: нулевой итог печатается числом. */
  it("SummaryTotalCell: нулевой итог печатается числом, а не пилюлей «снято» (§2.16, PR #34)", () => {
    const zeroTotal: StageSummaryTotalCell = {
      amount: { net: "0.00", shown: "0.00" },
      amount_unavailable_reason: null,
      rows: { row_count: 3, rows_with_amount: 3, rows_not_finite: 0 },
      change: { kind: "abs_only", pct: null, amount: { net: "0.00", shown: "0.00" }, direction: "flat", reason: null },
    };
    render(
      <table>
        <tbody>
          <tr>
            <SummaryTotalCell cell={zeroTotal} />
          </tr>
        </tbody>
      </table>
    );
    const cell = screen.getByRole("cell");
    expect(cell).toHaveTextContent("0,00 ₽");
    expect(cell).not.toHaveTextContent("снято");
    expect(cell.querySelector(".bg-warning-soft")).toBeNull();
  });

  it.each([
    ["appeared", "появилась"],
    ["reappeared", "вернулась"],
    ["disappeared", "нет в файле"],
    ["removed", "снято"],
  ])("change.kind=%s подписан «%s»", (kind, label) => {
    const cell = {
      ...sampleStageSummary.rows[0].cells[1],
      state: "amount",
      amount: { net: "5.00", shown: "5.00" },
      change: { kind, pct: null, amount: null, direction: null, reason: null },
    } as StageSummaryCell;
    render(
      <table>
        <tbody>
          <tr>
            <SummaryCell cell={cell} />
          </tr>
        </tbody>
      </table>
    );
    expect(screen.getByRole("cell")).toHaveTextContent(label);
  });

  /** Одно слово дважды в ячейке не пишется. */
  it("состояние и вид изменения не печатают одно слово дважды: «снято» в ячейке ровно один раз", () => {
    const cell = sampleStageSummary.rows[0].cells[1];
    expect(cell.state).toBe("removed");
    expect(cell.change.kind).toBe("removed");

    render(
      <table>
        <tbody>
          <tr>
            <SummaryCell cell={cell} />
          </tr>
        </tbody>
      </table>
    );
    const text = screen.getByRole("cell").textContent ?? "";
    expect(text.match(/снято/g)).toHaveLength(1);
    expect(screen.queryByTestId("change")).toBeNull();
  });

  /** Значок гасится только когда повторяет слово состояния, а не всегда, когда состояние есть. */
  it("значок гасится только при совпадении слова: absent + disappeared показывает и прочерк, и «нет в файле»", () => {
    const cell = sampleStageSummary.rows[1].children[0].cells[2];
    expect(cell.state).toBe("absent");
    expect(cell.change.kind).toBe("disappeared");

    render(
      <table>
        <tbody>
          <tr>
            <SummaryCell cell={cell} />
          </tr>
        </tbody>
      </table>
    );
    expect(screen.getByTestId("cell-dash")).toBeInTheDocument();
    expect(screen.getByTestId("change")).toHaveTextContent(KIND_LABEL.disappeared);
  });

  it.each([
    ["сумма", { state: "amount", amount: { net: "5.00", shown: "5.00" }, amount_unavailable_reason: null }],
    ["снято", { state: "removed", amount: null, amount_unavailable_reason: null }],
    ["не оценивалась", { state: "not_evaluated", amount: null, amount_unavailable_reason: null }],
    ["прочерк (статьи нет в файле)", { state: "absent", amount: null, amount_unavailable_reason: null }],
    ["сумма без базы НДС", { state: "amount", amount: null, amount_unavailable_reason: "unknown_vat_base" }],
  ])("ячейка «%s» выровнена по верху, как суммы соседних этапов", (_name, patch) => {
    const cell = { ...sampleStageSummary.rows[0].cells[0], ...patch } as StageSummaryCell;
    render(
      <table>
        <tbody>
          <tr>
            <SummaryCell cell={cell} />
          </tr>
        </tbody>
      </table>
    );
    expect(screen.getByRole("cell")).toHaveClass("align-top");
    expect(screen.getByRole("cell")).not.toHaveClass("align-middle");
  });

  it("extra=null не заводит второй строки, как и непереданный extra; узел — заводит", () => {
    const base = { ...sampleStageSummary.rows[0].cells[0], state: "not_evaluated", amount: null } as StageSummaryCell;
    const html = (extra?: ReactNode) => {
      const view = render(
      <table>
        <tbody>
          <tr>
            <SummaryCell cell={base} extra={extra} />
          </tr>
        </tbody>
      </table>
      );
      const result = screen.getByRole("cell").innerHTML;
      view.unmount();
      return result;
    };
    expect(html(null)).toBe(html());
    expect(html(<span data-testid="extra-node">разнести</span>)).toContain("extra-node");
  });

  it("правила макета: веса, подложки, перенос шапки, первая колонка без черты", async () => {
    const user = userEvent.setup();
    render(<StageSummaryTable summary={sampleStageSummary} {...TABLE_PROPS} />);
    await user.click(screen.getByRole("button", { name: /Раскрыть/ }));

    const root = screen.getByTestId("row-2");
    const child = screen.getByText("Прочее (фасады)").closest("tr") as HTMLElement;
    expect(child.querySelector("td")).toHaveClass("pl-[34px]");
    expect(root).toHaveClass("font-semibold");
    expect(child).not.toHaveClass("font-semibold");
    expect(child).toHaveClass("[&>td]:bg-section-header");

    const headers = screen.getAllByRole("columnheader");
    for (const th of headers) {
      expect(th).toHaveClass("font-medium");
      expect(th).toHaveClass("whitespace-normal");
    }
    for (const cell of Array.from(root.children).slice(1)) {
      expect(cell).toHaveClass("whitespace-nowrap");
    }

    const total = screen.getByTestId("row-total");
    const unallocated = screen.getByTestId("row-unallocated");
    expect(total).toHaveClass("font-semibold", "[&>td]:bg-surface-sunken");
    expect(unallocated).not.toHaveClass("font-semibold");
    expect(unallocated).not.toHaveClass("[&>td]:bg-surface-sunken");

    for (const cell of [headers[0], root.children[0], total.children[0], unallocated.children[0]]) {
      expect(cell).toHaveClass("sticky", "left-0");
      expect(cell).not.toHaveClass("border-r");
    }
    // Подпись под числом не толстеет вместе со строкой.
    expect(within(screen.getByTestId("row-6")).getAllByTestId("change")[0].closest(".font-normal")).not.toBeNull();
  });

  /** Изменение под суммой — подпись и мельче неё; в столбце «Изменение» это само значение. */
  it("строка изменения под суммой мельче суммы, значение «Изменения» — нет", () => {
    const cell = {
      ...sampleStageSummary.rows[0].cells[0],
      state: "amount",
      amount: { net: "5.00", shown: "5.00" },
      amount_unavailable_reason: null,
      change: { kind: "percent", pct: "-5.0", amount: null, direction: "down", reason: null },
    } as StageSummaryCell;
    const { unmount } = render(
      <table>
        <tbody>
          <tr>
            <SummaryCell cell={cell} />
          </tr>
        </tbody>
      </table>
    );
    // `closest`, а не `parentElement`: размер задаёт ЛЮБОЙ предок, и проверка
    // одного уровня пропустила бы обёртку этажом выше или ниже. Это не
    // придирка — первая редакция теста проверяла родителя и осталась зелёной,
    // когда проба обернула значок «Торга» в `text-2xs`.
    expect(screen.getByTestId("change").closest(".text-sm")).not.toBeNull();
    unmount();

    render(<StageSummaryTable summary={sampleStageSummary} {...TABLE_PROPS} />);
    const bargain = screen.getAllByTestId("bargain-cell")[0];
    expect(within(bargain).getByTestId("change").closest(".text-sm")).toBeNull();
  });

  it("«Изменение» и «Вклад в итог», числом, тегом или прочерком, стоят по верху", () => {
    const summary: StageSummary = structuredClone(sampleStageSummary);
    summary.rows[0].bargain = { kind: "removed", pct: null, amount: null, direction: null, reason: null };
    summary.rows[0].contribution = { value: { net: "-60.00", shown: "-60.00" }, direction: "down", reason: null };
    summary.rows[1].bargain = { kind: "percent", pct: "-25.0", amount: null, direction: "down", reason: null };
    summary.rows[1].contribution = { value: null, direction: null, reason: "absent_endpoint" };

    render(<StageSummaryTable summary={summary} {...TABLE_PROPS} />);
    const cells = [...screen.getAllByTestId("bargain-cell"), ...screen.getAllByTestId("contribution-cell")];
    expect(cells).toHaveLength(4);
    for (const cell of cells) expect(cell).toHaveClass("align-top");
  });

  it("ячейка «Итого» — по верху и с числом, и с погашенной суммой", () => {
    const base = sampleStageSummary.total.cells[0];
    const { rerender } = render(
      <table>
        <tbody>
          <tr>
            <SummaryTotalCell cell={{ ...base, amount_unavailable_reason: null } as StageSummaryTotalCell} />
          </tr>
        </tbody>
      </table>
    );
    expect(screen.getByRole("cell")).toHaveClass("align-top");

    rerender(
      <table>
        <tbody>
          <tr>
            <SummaryTotalCell
              cell={{ ...base, amount: null, amount_unavailable_reason: "unknown_vat_base" } as StageSummaryTotalCell}
            />
          </tr>
        </tbody>
      </table>
    );
    expect(screen.getByRole("cell")).toHaveClass("align-top");
    expect(screen.getByRole("cell")).toHaveTextContent("нет базы НДС");
  });

  /** Пустой слот читался бы как несчитанное значение. */
  it("«Изменение» при kind=none рисует прочерк; у соседней строки с настоящим изменением он не появляется", () => {
    const summary: StageSummary = structuredClone(sampleStageSummary);
    summary.rows[0].bargain = { kind: "none", pct: null, amount: null, direction: null, reason: "no_amounts" };
    expect(summary.rows[1].bargain.kind).toBe("percent");

    render(<StageSummaryTable summary={summary} {...TABLE_PROPS} />);
    const bargainCells = screen.getAllByTestId("bargain-cell");
    expect(bargainCells[0]).toHaveTextContent(/^—$/);
    // Вторая половина: прочерк не подменил настоящее значение соседа.
    expect(bargainCells[1]).not.toHaveTextContent(/^—$/);
    expect(bargainCells[1]).toHaveTextContent("%");
  });

  it("«снято» в «Изменении» окрашено тоном состояния, а «появилась» — нет", () => {
    const summary: StageSummary = structuredClone(sampleStageSummary);
    summary.rows[0].bargain = { kind: "removed", pct: null, amount: null, direction: null, reason: null };
    summary.rows[1].bargain = { kind: "appeared", pct: null, amount: null, direction: null, reason: null };

    render(<StageSummaryTable summary={summary} {...TABLE_PROPS} />);
    const cells = screen.getAllByTestId("bargain-cell");
    expect(cells[0].querySelector(".bg-warning-soft")).not.toBeNull();
    expect(cells[1].querySelector(".bg-warning-soft")).toBeNull();
    expect(within(cells[1]).getByText("появилась")).toHaveClass("bg-surface-sunken");
  });

  /**
   * Правило написано через сами словари (`changeRepeatsState` в `summaryModel`),
   * поэтому оно ровно настолько верно, насколько верно допущение о словарях:
   * совпадение подписи состояния и подписи вида — ОДНО, «снято». Если завтра
   * `cellCopy.ts` переименует «нет в файле» в «—», гашение молча съест значок
   * там, где он нужен, — этот тест покраснеет раньше.
   */
  it("в словарях ровно одно совпадение подписи состояния и подписи вида изменения — removed/removed", () => {
    const collisions: string[] = [];
    for (const [state, stateLabel] of Object.entries(STATE_LABEL)) {
      for (const [kind, kindLabel] of Object.entries(KIND_LABEL)) {
        if (stateLabel === kindLabel) collisions.push(`${state}/${kind}`);
      }
    }
    expect(collisions).toEqual(["removed/removed"]);
  });

  it.each([
    [{ kind: "percent", pct: "-50.0", amount: null, direction: "down", reason: null }, /−50,0 %/],
    [{ kind: "abs_only", pct: null, amount: { net: "-20.00", shown: "-20.00" }, direction: "down", reason: null }, /−20 ₽, без %/],
    [{ kind: "disappeared", pct: null, amount: null, direction: null, reason: null }, /нет в файле/],
    [{ kind: "none", pct: null, amount: null, direction: null, reason: "unknown_vat_base" }, /^—$/],
  ])("ChangeBadge исчерпывающе рисует %o (тот же компонент в «Изменении» строки «Итого»)", (change, expected) => {
    render(<ChangeBadge change={change as StageSummaryChange} dashOnNone />);
    expect(screen.getByTestId("change")).toHaveTextContent(expected);
  });

  it("изменение трёх направлений: подорожало красным, подешевело сине-зелёным, ноль без знака и цвета", () => {
    for (const [direction, pct, text, tone] of [
      ["up", "5.0", "+5,0 %", "text-delta-up"],
      ["down", "-5.0", "−5,0 %", "text-delta-down"],
      ["flat", "-0.0", "0,0 %", null],
    ] as const) {
      const cell = {
        ...sampleStageSummary.rows[0].cells[1],
        state: "amount",
        amount: { net: "5.00", shown: "5.00" },
        change: { kind: "percent", pct, amount: null, direction, reason: null },
      } as StageSummaryCell;
      const view = render(
      <table>
        <tbody>
          <tr>
            <SummaryCell cell={cell} />
          </tr>
        </tbody>
      </table>
      );
      const change = screen.getByTestId("change");
      expect(change.textContent).toBe(text);
      if (tone) expect(change).toHaveClass(tone);
      else expect(change.className).not.toMatch(/text-delta/);
      view.unmount();
    }
  });

  it("неполнота: значок и подсказка «учтено X из N строк», отдельно неконечные", () => {
    const cell = {
      ...sampleStageSummary.rows[0].cells[0],
      rows: { row_count: 40, rows_with_amount: 37, rows_not_finite: 1 },
    };
    render(
      <table>
        <tbody>
          <tr>
            <SummaryCell cell={cell} />
          </tr>
        </tbody>
      </table>
    );
    expect(screen.getByLabelText(/учтено 37 из 40 строк.*неконечных значений: 1/)).toBeInTheDocument();
  });

  it("сверка с файлом трёх состояний: молча сходится, расхождение с величиной, сверка невозможна", () => {
    const s = structuredClone(sampleStageSummary);
    s.columns[0].convergence = { ...s.columns[0].convergence, converged: true };
    s.columns[1].convergence = { ...s.columns[1].convergence, converged: false, delta: "-10.00" };
    s.columns[2].convergence = {
      categories_sum: "90.00",
      file_total: null,
      converged: null,
      delta: null,
      reason: "file_total_unavailable",
    };
    render(<StageSummaryTable summary={s} {...TABLE_PROPS} />);
    const total = screen.getByTestId("row-total");
    const marks = within(total).getAllByTestId("convergence");
    expect(marks).toHaveLength(2);
    expect(within(total).getAllByRole("cell")[1]).not.toContainElement(marks[0]);
    expect(marks[0]).toHaveTextContent("не сходится с файлом: −10 ₽");
    expect(marks[1]).toHaveTextContent("сверка невозможна");
    for (const mark of marks) expect(mark).toHaveClass("text-warning-text");

    const notes = screen.getByTestId("notes");
    expect(notes).toHaveTextContent(`Этап ${s.columns[1].stage_no}: сумма статей не сходится с итогом файла на −10 ₽.`);
    expect(notes).toHaveTextContent("в исходных суммах файла, с НДС, при любом виде таблицы");
    expect(notes).toHaveTextContent(`Этап ${s.columns[2].stage_no}: сверка невозможна`);
    expect(notes).not.toHaveTextContent("сходится с итогом файла.");
  });

  it("раскрытие статьи показывает детей и помечается aria-expanded", async () => {
    const user = userEvent.setup();
    render(<StageSummaryTable summary={sampleStageSummary} {...TABLE_PROPS} />);
    const toggle = screen.getByRole("button", { name: /Раскрыть: Фасадные работы/ });
    expect(screen.queryByText("Прочее (фасады)")).not.toBeInTheDocument();
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Прочее (фасады)")).toBeInTheDocument();
  });

  it("ручной разнос назван в шапке только у своего этапа, с числом и датой", () => {
    render(<StageSummaryTable summary={sampleStageSummary} {...TABLE_PROPS} />);
    const headers = screen.getAllByRole("columnheader");
    expect(headers[2]).toHaveTextContent("разнесено вручную: 1, 26.08.2026");
    expect(screen.getAllByText(/разнесено вручную/)).toHaveLength(1);
  });

  it("«Без статьи»: «без %» вместо процента — не читается как уступка", () => {
    render(<StageSummaryTable summary={sampleStageSummary} {...TABLE_PROPS} />);
    const unallocated = screen.getByTestId("row-unallocated");
    expect(unallocated).toHaveTextContent("Без статьи");
    expect(within(unallocated).getByText("без %")).toHaveAttribute("title", REASON_LABEL.unallocated);
  });

  it("пояснение строки «Без статьи» — видимый текст, а не подсказка по наведению", () => {
    render(<StageSummaryTable summary={sampleStageSummary} {...TABLE_PROPS} />);
    const note = screen.getByText("разделы, которым не нашлась статья классификатора");
    expect(screen.getByTestId("row-unallocated")).toContainElement(note);
    expect(note.closest(".sr-only")).toBeNull();
  });

  /**
   * Fix round 2, п.2: макет печатает код статьи классификатора ПЕРЕД
   * названием на каждой строке (`table.pass`, `<span class="code">`); ответ
   * несёт `row.code`, но страница его не рисовала — расхождение с
   * согласованным макетом без письменного долга запрещено правилом проекта.
   * Проверяются коды на трёх уровнях: корень («Котлован»/«Фасадные работы»),
   * ребёнок («Прочее (фасады)») и «Нераспределённое» (код-прочерк на макете).
   */
  it("код статьи классификатора печатается перед названием, как на макете", async () => {
    const user = userEvent.setup();
    render(<StageSummaryTable summary={sampleStageSummary} {...TABLE_PROPS} />);

    const kotlovan = sampleStageSummary.rows[0];
    const facades = sampleStageSummary.rows[1];
    expect(kotlovan.code).not.toBeNull();
    expect(facades.code).not.toBeNull();

    const kotlovanRow = screen.getByText(kotlovan.title).closest("tr") as HTMLElement;
    expect(within(kotlovanRow).getByTestId("row-code")).toHaveTextContent(kotlovan.code as string);
    const facadesRow = screen.getByText(facades.title).closest("tr") as HTMLElement;
    expect(within(facadesRow).getByTestId("row-code")).toHaveTextContent(facades.code as string);

    await user.click(screen.getByRole("button", { name: new RegExp(`Раскрыть: ${facades.title}`) }));
    const child = facades.children[0];
    expect(child.code).not.toBeNull();
    const childRow = screen.getByText(child.title).closest("tr") as HTMLElement;
    expect(within(childRow).getByTestId("row-code")).toHaveTextContent(child.code as string);

    // «Нераспределённое» не несёт кода классификатора (`code: null`), но
    // ячейка кода на его строке всё равно есть — как на макете («—»).
    expect(sampleStageSummary.unallocated.code).toBeNull();
    const unallocatedRow = screen.getByTestId("row-unallocated");
    expect(within(unallocatedRow).getByTestId("row-code")).toHaveTextContent("—");
  });

  it("Изменение и вклад обычной строки — знак, число и тон по направлению (rows[1] «Фасадные работы»)", () => {
    render(<StageSummaryTable summary={sampleStageSummary} {...TABLE_PROPS} />);
    const row = sampleStageSummary.rows[1];
    expect(row.bargain.kind).toBe("percent");
    expect(row.bargain.direction).toBe("down");
    expect(row.contribution.direction).toBe("down");

    const tr = screen.getByText(row.title).closest("tr") as HTMLElement;
    const bargainCell = within(tr).getByTestId("bargain-cell");
    const contributionCell = within(tr).getByTestId("contribution-cell");

    expect(bargainCell).toHaveTextContent("−25,0 %");
    expect(within(bargainCell).getByTestId("change")).toHaveClass("text-delta-down");

    expect(contributionCell).toHaveTextContent("−30 ₽");
    expect(within(contributionCell).getByTestId("contribution-value")).toHaveClass("text-delta-down");
  });

  it("Изменение и вклад ребёнка со снятой статьёй — структурная подпись и причина, не число/ноль (rows[1].children[0] «Прочее (фасады)»)", async () => {
    const user = userEvent.setup();
    render(<StageSummaryTable summary={sampleStageSummary} {...TABLE_PROPS} />);
    const parent = sampleStageSummary.rows[1];
    const child = parent.children[0];
    expect(child.bargain.kind).toBe("disappeared");
    expect(child.contribution.value).toBeNull();
    expect(child.contribution.reason).not.toBeNull();

    await user.click(screen.getByRole("button", { name: new RegExp(`Раскрыть: ${parent.title}`) }));

    const tr = screen.getByText(child.title).closest("tr") as HTMLElement;
    const bargainCell = within(tr).getByTestId("bargain-cell");
    const contributionCell = within(tr).getByTestId("contribution-cell");

    expect(bargainCell).toHaveTextContent(KIND_LABEL[child.bargain.kind as keyof typeof KIND_LABEL]);
    expect(bargainCell).not.toHaveTextContent(/\d/);

    // Вклад — прочерк (не «0»/«0,00»), причина названа атрибутом title:
    // тот же приём, что «Нераспределённое».bargain несёт REASON в title рядом
    // с коротким видимым «без %».
    expect(contributionCell).not.toHaveTextContent(/\d/);
    const contributionValue = within(contributionCell).getByTestId("contribution-value");
    expect(contributionValue.textContent?.trim()).toBe("—");
    expect(contributionValue).toHaveAttribute("title", REASON_LABEL[child.contribution.reason!]);
  });

  /** Ссылка зависит от числа строк ячейки, а не от суммы; ожидание — литерал, а не копия условия. */
  it("«разнести →» зовётся ровно для колонок с нераспределёнными строками, по round_id колонки", () => {
    const allocateLink = vi.fn((roundId: number) => <span data-testid={`allocate-${roundId}`}>разнести →</span>);
    render(<StageSummaryTable summary={sampleStageSummary} {...TABLE_PROPS} allocateLink={allocateLink} />);
    expect(allocateLink.mock.calls.map(([id]) => id)).toEqual([3001, 3002]);
    expect(sampleStageSummary.unallocated.cells.some((c) => c.rows.row_count > 0)).toBe(true); // предпосылка: положительный случай есть
    expect(sampleStageSummary.unallocated.cells.some((c) => c.rows.row_count === 0)).toBe(true); // и отрицательный тоже
  });

  /** Действие принадлежит ячейке своего этапа в строке «Без статьи» и никакой другой. */
  it("«разнести →» рендерится в ячейке своей колонки строки «Нераспределённое», а не в другой строке", () => {
    render(
      <StageSummaryTable
        summary={sampleStageSummary}
        {...TABLE_PROPS}
        allocateLink={(roundId) => <span data-testid={`allocate-${roundId}`}>разнести →</span>}
      />
    );
    const unallocatedRow = screen.getByTestId("row-unallocated");
    const unallocatedCells = within(unallocatedRow).getAllByRole("cell");
    // Ячейка 0 — подпись строки; 1..3 — по одной на колонку, в порядке
    // `columns`/`unallocated.cells` (та же индексация, что в реализации).
    expect(within(unallocatedCells[1]).getByTestId("allocate-3001")).toBeInTheDocument();
    expect(within(unallocatedCells[2]).getByTestId("allocate-3002")).toBeInTheDocument();
    // Колонка 2 (round_id 3004) без нераспределённых строк — в её ячейке
    // ссылки нет, и соседние колонки не просочились туда смещённым индексом.
    expect(within(unallocatedCells[3]).queryByText("разнести →")).toBeNull();

    // Негатив: действие принадлежит РОВНО строке «Нераспределённое» — ни одна
    // другая строка (статьи, «Итого») его не несёт.
    const otherRows = screen.getAllByRole("row").filter((row) => row !== unallocatedRow);
    expect(otherRows.length).toBeGreaterThan(0); // премиса: в таблице есть другие строки, негатив не пуст
    for (const row of otherRows) {
      expect(within(row).queryByText("разнести →")).toBeNull();
    }
  });

  /**
   * У колонки с неизвестной базой НДС (`stageSummaryWithUnknownSecondColumn`,
   * колонка индекса 1) сумма скрыта причиной `unknown_vat_base`, но её
   * `rows.row_count` не меняется этой фикстурой (та же неполнота, что и в
   * `sampleStageSummary`, откуда `stageSummaryWithUnknownSecondColumn` берёт
   * базу через `JSON.parse(JSON.stringify(...))`) — строки остаются
   * разносимыми, и ссылка обязана появиться, хотя ячейка не печатает суммы.
   */
  it("у колонки с неизвестной базой НДС ссылка есть — строки разносимы, хотя сумма скрыта", () => {
    const allocateLink = vi.fn(() => <span>разнести →</span>);
    render(
      <StageSummaryTable
        summary={stageSummaryWithUnknownSecondColumn()}
        {...TABLE_PROPS}
        allocateLink={allocateLink}
      />
    );
    expect(allocateLink).toHaveBeenCalledWith(stageSummaryWithUnknownSecondColumn().columns[1].round_id);
  });
});

/**
 * Кнопка «Работы · N» и вложенные раскрытия (спека
 * 2026-08-30-position-drilldown-design.md §2.1, §2.12, §6.3; задача 11 плана).
 *
 * `useStagePositions` замокан на весь файл (см. `vi.mock` выше) — сеть считает
 * тест хука самого запроса (Task 8, `queries.test.ts`); здесь проверяется
 * поведение ЭКРАНА: три ключа раскрытия (`expandedIds` — уже существующий,
 * `worksOpenIds`, `worksMountedIds`) не путают друг друга, а блок работ
 * ПОДСТАТЬИ переживает потерю монтажа при сворачивании предка. Счётчик N
 * (ветка `feat/drilldown-polish`) сюда больше не относится: он приходит не из
 * блока работ и не из этого хука, а прямо из поля `drilldown_group_count`
 * строки сводки, и «переживает сворачивание» проверяется этим же файлом как
 * тривиальное следствие того, что N — не состояние блока вовсе.
 */
describe("Кнопка «Работы · N» и вложенные раскрытия (§2.1, §6.3)", () => {
  /**
   * Рекурсивный вариант чернового хелпера брифа: черновик патчил только
   * ВЕРХНИЙ уровень `rows`, а последнему тесту блока (мount-loss у ребёнка)
   * нужно включить `has_drilldown_rows` у ребёнка «6.99» — единственного
   * ребёнка, который фикстура уже несёт (Task 10 завёл его специально с
   * `false`, ради теста «по полю, а не по children» выше). Patch по коду на
   * любой глубине — то же дерево, что строит `CategoryRowGroup`.
   *
   * Ветка `feat/drilldown-polish`: рядом с `has_drilldown_rows` патчится и
   * `drilldown_group_count` — поля не могут разойтись (тот же инвариант, что
   * несёт backend-тест `test_has_drilldown_rows_agrees_with_drilldown_group_count`),
   * а кнопка теперь читает именно `drilldown_group_count`. Включение флага у
   * строки, чей фикстурный счётчик и так 0 (например, «6.99»), берёт условное
   * число 3 — само число не важно ни одному тесту этого блока, важно только
   * то, что оно СОГЛАСОВАНО с флагом.
   */
  function summaryWith(flags: Record<string, boolean>): StageSummary {
    function patch(rows: StageSummaryRow[]): StageSummaryRow[] {
      return rows.map((row) => {
        const hasDrilldown = flags[row.code ?? ""] ?? row.has_drilldown_rows;
        return {
          ...row,
          has_drilldown_rows: hasDrilldown,
          drilldown_group_count: hasDrilldown ? row.drilldown_group_count || 3 : 0,
          children: patch(row.children),
        };
      });
    }
    return { ...sampleStageSummary, rows: patch(sampleStageSummary.rows) };
  }

  function renderTable(summary: StageSummary = sampleStageSummary) {
    return render(<StageSummaryTable summary={summary} {...TABLE_PROPS} />);
  }

  /** Найти строку фикстуры по коду классификатора на любой глубине. */
  function findRowByCode(rows: StageSummaryRow[], code: string): StageSummaryRow | undefined {
    for (const row of rows) {
      if (row.code === code) return row;
      const found = findRowByCode(row.children, code);
      if (found) return found;
    }
    return undefined;
  }

  /**
   * `rowTestId(code)` — не черновой `rowIdByCode` брифа: находит строку
   * фикстуры по коду и возвращает `row-${work_category_id}`, ровно как
   * строит `data-testid` сам `CategoryRowGroup` (`row-${row.work_category_id
   * ?? row.code ?? "row"}`).
   */
  function rowTestId(code: string): string {
    const row = findRowByCode(sampleStageSummary.rows, code);
    if (!row) throw new Error(`Фикстурная строка с кодом "${code}" не найдена`);
    return `row-${row.work_category_id ?? row.code ?? "row"}`;
  }

  /** Код ПЕРВОГО ребёнка строки фикстуры с данным кодом. */
  function childCodeOf(code: string): string {
    const row = findRowByCode(sampleStageSummary.rows, code);
    const child = row?.children[0];
    if (!child?.code) throw new Error(`У строки "${code}" нет ребёнка с кодом`);
    return child.code;
  }

  function successStagePositions() {
    mockedUseStagePositions.mockReturnValue({
      isPending: false,
      isError: false,
      data: sampleStagePositions,
      refetch: vi.fn(),
    } as never);
  }

  it("кнопка рисуется по has_drilldown_rows, а не по children", () => {
    // «6» в фикстуре — с детьми; выключаем её флаг, включаем у бездетной «2»:
    // при правиле «по children» обе проверки ниже были бы красными.
    renderTable(summaryWith({ "6": false, "2": true }));
    expect(within(screen.getByTestId(rowTestId("2"))).getByRole("button", { name: /Работы/ })).toBeInTheDocument();
    expect(within(screen.getByTestId(rowTestId("6"))).queryByRole("button", { name: /Работы/ })).toBeNull();
  });

  /** Свойства кнопки читаются из правила макета: дописанное там, но не перенесённое сюда, красит тест. */
  const WORKS_RULE: Record<string, string[]> = {
    flex: ["flex-none"],
    "min-height": ["min-h-6"],
    padding: ["px-2", "py-px"],
    border: ["border", "border-border-default"],
    "border-radius": ["rounded-md"],
    "font-size": ["text-sm"],
    color: ["text-fg-secondary"],
    "white-space": ["whitespace-nowrap"],
    background: ["bg-surface"],
  };
  const WORKS_HOVER_RULE: Record<string, string[]> = {
    background: ["hover:bg-key", "aria-expanded:bg-key", "dark:hover:bg-key"],
    color: ["hover:text-key-fg", "aria-expanded:text-key-fg"],
  };

  function ruleProperties(selector: RegExp): string[] {
    const css = readFileSync("../docs/superpowers/design/2026-12-27-tender-card/card.css", "utf8");
    const match = css.match(selector);
    if (!match) throw new Error(`Правило ${selector} не найдено в стилях макета`);
    return match[1]
      .split(";")
      .filter(Boolean)
      .map((declaration) => declaration.split(":")[0].trim());
  }

  const worksButton = () => {
    renderTable(summaryWith({ "6": false, "2": true }));
    return within(screen.getByTestId(rowTestId("2"))).getByRole("button", { name: /Работы/ });
  };

  it("правило .wb макета перенесено на кнопку «Работы» целиком", () => {
    expect(Object.keys(WORKS_RULE).sort()).toEqual(ruleProperties(/\.wb\{([^}]*)\}/).sort());
    const button = worksButton();
    for (const classes of Object.values(WORKS_RULE)) expect(button).toHaveClass(...classes);
  });

  it("наведение и раскрытое состояние кнопки «Работы» — по правилу макета", () => {
    const selector = /\.wb:hover,\.wb\[aria-expanded=true\]\{([^}]*)\}/;
    expect(Object.keys(WORKS_HOVER_RULE).sort()).toEqual(ruleProperties(selector).sort());
    const button = worksButton();
    for (const classes of Object.values(WORKS_HOVER_RULE)) expect(button).toHaveClass(...classes);
  });

  /**
   * Раскрытие ЛЕНИВОЕ (§2.1): монтаж `PositionDrilldown`, а значит и вызов
   * `useStagePositions`, обязан ждать ПЕРВОГО клика по кнопке КОНКРЕТНОЙ
   * строки — до этого ни одна статья, включая ту, что показывает кнопку, не
   * должна посылать запрос. Проверяется ИМЕННО этот сценарий, а не просто
   * факт ненулевого счётчика вызовов: до клика утверждается «не вызван ни
   * разу», после — «вызван С work_category_id ЭТОЙ строки» (2, статья
   * «Котлован»), а не любой. Версия, монтирующая блок каждой статьи сразу
   * (по `worksId !== null`, без `worksMountedIds`), тоже дала бы ненулевой
   * счётчик после рендера — поэтому первая часть проверки обязана быть «до
   * клика вызовов нет вовсе», а не «после клика вызов один».
   */
  it("блок работ не шлёт запрос, пока статью не раскрыли хоть раз (§2.1: раскрытие ленивое)", async () => {
    const user = userEvent.setup();
    successStagePositions();
    mockedUseStagePositions.mockClear();
    renderTable();
    // До ЛЮБОГО клика — ни одна статья (включая обе с кнопкой, «2» и «6») не
    // должна была спросить разложение.
    expect(mockedUseStagePositions).not.toHaveBeenCalled();
    const row = screen.getByTestId(rowTestId("2"));
    await user.click(within(row).getByRole("button", { name: /Работы/ }));
    // После клика — вызван РОВНО с work_category_id раскрытой статьи (2), не
    // просто «вызван хоть раз»: подмена условия монтажа на «id не null»
    // (без `worksMountedIds`) тоже прошла бы проверку «вызван», но не эту.
    expect(mockedUseStagePositions).toHaveBeenCalledWith(300, 2, [7001, 7002], true);
  });

  /**
   * Отступление от чернового теста брифа: черновик искал кнопку ГЛОБАЛЬНО
   * (`screen.getByRole("button", { name: /Работы/ })`) в расчёте, что кнопка
   * будет ровно одна. Фикстура с задачи 10 несёт `has_drilldown_rows: true`
   * УЖЕ у обеих корневых строк («2» и «6») по умолчанию — глобальный запрос
   * упал бы на «found multiple elements», прежде чем дошёл бы до проверки
   * поведения. Здесь и в трёх следующих тестах кнопка ищется `within`
   * КОНКРЕТНОЙ строки (`rowTestId`), а не по всему экрану.
   */
  it("клик открывает блок; сворачивание и повторное раскрытие хук не выключают (один запрос — кэш ключа)", async () => {
    const user = userEvent.setup();
    successStagePositions();
    renderTable();
    const row = screen.getByTestId(rowTestId("2"));
    const button = within(row).getByRole("button", { name: /Работы/ });
    await user.click(button);
    expect(screen.getByText(worksHeading("2"))).toBeInTheDocument();
    await user.click(button); // свернуть
    expect(screen.queryByText(worksHeading("2"))).toBeNull();
    await user.click(button); // раскрыть снова
    // хук всё время вызывался с enabled=true — запрос не пересоздаётся,
    // данные из кэша (staleTime: Infinity, Task 8)
    expect(mockedUseStagePositions).toHaveBeenLastCalledWith(300, expect.any(Number), [7001, 7002], true);
  });

  /**
   * Ветка `feat/drilldown-polish`: N — теперь ЧИСТАЯ функция строки сводки
   * (`row.drilldown_group_count`), а не поздний репорт загрузившегося блока
   * разложения. Это проверяется буквально — счётчик виден ДО ЛЮБОГО клика,
   * `useStagePositions` при этом не настроен вовсе (мок молчит, никакого
   * `successStagePositions()` здесь нет): будь число всё ещё завязано на
   * блок, компонент либо не смог бы отрисовать кнопку с числом без данных
   * хука, либо тест обманул бы себя, случайно настроив мок раньше.
   */
  it("кнопка несёт «Работы · N» уже на первом рендере — до любого клика (§2.1, ветка feat/drilldown-polish)", () => {
    renderTable();
    const row = screen.getByTestId(rowTestId("2"));
    const n = sampleStageSummary.rows[0].drilldown_group_count;
    expect(n).toBeGreaterThan(0); // иначе тест не отличил бы «есть число» от «числа нет»
    expect(within(row).getByRole("button", { name: `Работы · ${n}` })).toBeInTheDocument();
  });

  /**
   * Второе требование брифа фичи (§2.1) — N не пропадает при сворачивании.
   * С переездом счётчика в сводку это утверждение стало ТРИВИАЛЬНО верным
   * (число — проп самой строки, блок разложения на него не влияет), но
   * требование само по себе никуда не делось, и тест остаётся его сторожем:
   * если завтра кто-то попробует снова читать N из блока (см. историю правки
   * в докстроке `WorksProps`), это ровно тот тест, который должен покраснеть
   * первым.
   */
  it("N не пропадает при раскрытии и сворачивании блока работ (§2.1)", async () => {
    const user = userEvent.setup();
    successStagePositions();
    renderTable();
    const row = screen.getByTestId(rowTestId("2"));
    const n = sampleStageSummary.rows[0].drilldown_group_count;
    const button = within(row).getByRole("button", { name: `Работы · ${n}` });
    await user.click(button); // раскрыть
    expect(within(row).getByRole("button", { name: `Работы · ${n}` })).toBeInTheDocument();
    await user.click(within(row).getByRole("button", { name: `Работы · ${n}` })); // свернуть
    expect(within(row).getByRole("button", { name: `Работы · ${n}` })).toBeInTheDocument();
  });

  /**
   * Ревью PR #35, finding 4, на уровне экрана — где дефект реально виден
   * пользователю. `unknown_vat_base` несёт пустой `rows` не потому, что в
   * поддереве нет работ, а потому что сервер отказался их оценить (§2.8).
   * Раньше это означало, что кнопка не могла узнать N вовсе (число шло из
   * блока, а блок в этом состоянии отказывался его сообщать) — и правильным
   * итогом было держать кнопку без «·». Ветка `feat/drilldown-polish` меняет
   * это: N — поле сводки, независимое от того, смог ли сервер ОЦЕНИТЬ суммы
   * поддерева (§2.8 отвечает только за суммы, не за то, сколько работ там
   * лежит) — кнопка обязана показать число И ДО, И ПОСЛЕ загрузки, а блок
   * разложения при этом продолжает честно отказываться печатать строки.
   */
  it("reason=unknown_vat_base: кнопка всё равно несёт «Работы · N», блок при этом отказывается печатать строки (§2.8)", async () => {
    const user = userEvent.setup();
    mockedUseStagePositions.mockReturnValue({
      isPending: false,
      isError: false,
      data: { ...sampleStagePositions, rows: [], convergence: [], reason: "unknown_vat_base" },
      refetch: vi.fn(),
    } as never);
    renderTable();
    const row = screen.getByTestId(rowTestId("2"));
    const n = sampleStageSummary.rows[0].drilldown_group_count;
    const button = within(row).getByRole("button", { name: `Работы · ${n}` });
    // Число — ДО клика: сводка его несёт независимо от того, что вернёт хук.
    expect(button).toBeInTheDocument();
    await user.click(button);
    // Число НЕ меняется на «· 0» и никуда не пропадает после загрузки отказа.
    expect(within(row).getByRole("button", { name: `Работы · ${n}` })).toBeInTheDocument();
    // Сам блок при этом честно отказывается — строк нет, есть только причина.
    expect(screen.getByText(REASON_LABEL.unknown_vat_base)).toBeInTheDocument();
  });

  it("шеврон корня гасит и подстатьи, и работы; их собственные ключи независимы", async () => {
    const user = userEvent.setup();
    successStagePositions();
    renderTable(); // «6» — с детьми и с работами по умолчанию
    const parent = screen.getByTestId(rowTestId("6"));
    await user.click(within(parent).getByRole("button", { name: /Раскрыть/ }));
    await user.click(within(parent).getByRole("button", { name: /Работы/ }));
    expect(screen.getByText(worksHeading("6"))).toBeInTheDocument();
    // Сворачиваем ПОДСТАТЬИ — блок работ остаётся
    await user.click(within(parent).getByRole("button", { name: /Свернуть/ }));
    expect(screen.getByText(worksHeading("6"))).toBeInTheDocument();
  });

  /** У «Без статьи» нет статьи классификатора, и разложение адресовать нечем. */
  it("у «Без статьи» кнопки «Работы» нет", () => {
    expect(sampleStageSummary.unallocated.has_drilldown_rows).toBe(false);
    renderTable();
    expect(within(screen.getByTestId("row-unallocated")).queryByRole("button", { name: /Работы/ })).toBeNull();
  });

  /**
   * Единственный путь, которым блок ДЕЙСТВИТЕЛЬНО теряет монтаж (не просто
   * визуально сворачивается): работы открываются у РЕБЁНКА, затем сворачивается
   * ПРЕДОК — ребёнок вместе со своим блоком работ пропадает из DOM целиком
   * (`isOpen &&` предка не рендерит детей вовсе), а не просто прячется.
   * Раскрытие предка обратно обязано вернуть и раскрытые подстатьи, и открытый
   * блок работ ребёнка — без нового запроса (`gcTime`/`staleTime: Infinity`,
   * Task 8). Хук здесь замокан и всегда отдаёт успех синхронно, поэтому тест
   * доказывает ровно то, что два ключа раскрытия живут в состоянии
   * `StageSummaryTable` НАД рекурсией и переживают размонтирование потомка —
   * а не что-либо про сеть или про скелет: с синхронно резолвящимся моком
   * скелет и не мог бы появиться, и тест о нём ничего не утверждает. Счётчик N
   * этот сценарий вообще не испытывает (ветка `feat/drilldown-polish`): он —
   * проп строки сводки, а не состояние, которое можно потерять вместе с
   * блоком, и это отдельно проверяет тест «N не пропадает при раскрытии и
   * сворачивании» выше; здесь он утверждается лишь как дополнительный сигнал
   * того, что строка ребёнка — та же самая, а не пересозданная заново.
   *
   * Ребёнок «6.99» уже есть в фикстуре (Task 10, `has_drilldown_rows: false`) —
   * добавлять третьего ребёнка не потребовалось: `summaryWith` включает его
   * флаг (и заодно согласованный счётчик — см. докстрок `summaryWith`)
   * локально, для этого теста, не трогая фикстуру и не задевая тест «по полю,
   * а не по children» выше.
   */
  it("работы ПОДСТАТЬИ переживают сворачивание предка: раскрытие и данные возвращаются из состояния таблицы", async () => {
    const user = userEvent.setup();
    successStagePositions();
    const summary = summaryWith({ "6.99": true });
    renderTable(summary);
    const childCode = childCodeOf("6");
    const n = findRowByCode(summary.rows, childCode)!.drilldown_group_count;
    expect(n).toBeGreaterThan(0); // иначе тест не отличил бы «есть число» от «числа нет»

    const parent = screen.getByTestId(rowTestId("6"));
    await user.click(within(parent).getByRole("button", { name: /Раскрыть/ }));
    const child = screen.getByTestId(rowTestId(childCode));
    await user.click(within(child).getByRole("button", { name: `Работы · ${n}` }));
    expect(screen.getByText(worksHeading(childCode))).toBeInTheDocument();

    await user.click(within(parent).getByRole("button", { name: /Свернуть/ }));
    expect(screen.queryByText(worksHeading(childCode))).toBeNull(); // блок ушёл вместе со строкой
    await user.click(within(parent).getByRole("button", { name: /Раскрыть/ }));
    // Раскрытие блока работ ребёнка восстанавливается из состояния таблицы
    // (worksOpenIds/worksMountedIds) и кэша запроса (Task 8); счётчик — из
    // строки сводки, которую передал сам вызывающий тест выше, и её потерять
    // размонтированием ребёнка нечем.
    expect(screen.getByText(worksHeading(childCode))).toBeInTheDocument();
    expect(screen.getByRole("button", { name: `Работы · ${n}` })).toBeInTheDocument();
  });
});

/**
 * Сервер отдаёт суммы в двух видах. Экран печатает «в ставке КП», а без неё
 * (разные ставки) — нетто; числа двух видов в этих входах намеренно различны.
 */
describe("Суммы свода — «в ставке КП», а без неё нетто", () => {
  const money = (net: string, shown: string | null) => ({ net, shown });

  function summaryWith(view: (net: string, shown: string) => MoneyPair): StageSummary {
    const summary: StageSummary = structuredClone(sampleStageSummary);
    const row = summary.rows[0];
    row.cells[0] = { ...row.cells[0], amount: view("101.00", "121.00") };
    row.bargain = { kind: "abs_only", pct: null, amount: view("-7.00", "-8.40"), direction: "down", reason: null };
    row.contribution = { value: view("-31.00", "-37.20"), direction: "down", reason: null };
    summary.total.cells[0] = { ...summary.total.cells[0], amount: view("205.00", "246.00") };
    return summary;
  }

  it.each([
    ["есть ставка КП", (net: string, shown: string) => money(net, shown), ["121,00", "−8 ₽", "−37 ₽", "246,00"], ["101,00", "−7 ₽", "−31 ₽", "205,00"]],
    ["ставки разные", (net: string) => money(net, null), ["101,00", "−7 ₽", "−31 ₽", "205,00"], ["121,00", "−8 ₽", "−37 ₽", "246,00"]],
  ])("%s: ячейка, «первый → последний», вклад и «Итого»", (_label, view, present, absent) => {
    render(<StageSummaryTable summary={summaryWith(view)} {...TABLE_PROPS} />);
    const row = screen.getByText(sampleStageSummary.rows[0].title).closest("tr") as HTMLElement;
    const total = screen.getByTestId("row-total");
    expect(within(row).getAllByRole("cell")[1]).toHaveTextContent(present[0]);
    expect(within(row).getByTestId("bargain-cell")).toHaveTextContent(present[1]);
    expect(within(row).getByTestId("contribution-cell")).toHaveTextContent(present[2]);
    expect(within(total).getAllByRole("cell")[1]).toHaveTextContent(present[3]);
    for (const text of absent) {
      expect(screen.queryByText(new RegExp(text))).toBeNull();
    }
  });
});

describe("Таблица свода — порядок, отбор, полоски и остаток", () => {
  const titles = () => screen.getAllByTestId("row-title").map((node) => node.textContent);

  /** Вклады 30 и −60: по вкладу вторая статья встаёт выше первой. */
  function reordered(): StageSummary {
    const summary = structuredClone(sampleStageSummary);
    summary.rows[0].contribution = { value: { net: "-30.00", shown: "-30.00" }, direction: "down", reason: null };
    summary.rows[1].contribution = { value: { net: "60.00", shown: "60.00" }, direction: "up", reason: null };
    return summary;
  }

  it("по вкладу статьи идут по величине, «Без статьи» остаётся последней", () => {
    render(<StageSummaryTable summary={reordered()} {...TABLE_PROPS} order="contribution" />);
    expect(titles()).toEqual(["Фасадные работы", "Котлован"]);
    const rows = screen.getAllByRole("row");
    expect(rows[rows.length - 1]).toHaveTextContent("Без статьи");
  });

  it("«только изменившиеся» прячет статью с равными суммами, но не «Итого» и не «Без статьи»", () => {
    const summary = structuredClone(sampleStageSummary);
    const flat = { kind: "percent", pct: "0.0", amount: null, direction: "flat", reason: null } as const;
    summary.rows[1].bargain = flat;
    summary.rows[1].cells = summary.rows[1].cells.map((cell) => ({ ...cell, state: "amount", change: flat }));

    render(<StageSummaryTable summary={summary} {...TABLE_PROPS} onlyChanged />);
    expect(titles()).toEqual(["Котлован"]);
    expect(screen.getByTestId("row-total")).toBeInTheDocument();
    expect(screen.getByTestId("row-unallocated")).toBeInTheDocument();
  });

  it("статья без сумм во всех этапах не занимает строку и названа под таблицей", () => {
    const summary = structuredClone(sampleStageSummary);
    summary.rows[0].cells = summary.rows[0].cells.map((cell) => ({ ...cell, state: "absent", amount: null }));
    render(<StageSummaryTable summary={summary} {...TABLE_PROPS} />);
    expect(titles()).toEqual(["Фасадные работы"]);
    expect(screen.getByTestId("notes")).toHaveTextContent("Нет сумм: Котлован.");
  });

  it("полоска вклада: минус слева, плюс справа, длина от наибольшего; ноль без полоски, знака и цвета", () => {
    const summary = reordered();
    summary.unallocated.contribution = { value: { net: "-0.00", shown: "-0.00" }, direction: "flat", reason: null };
    render(<StageSummaryTable summary={summary} {...TABLE_PROPS} />);
    const [down, up] = screen.getAllByTestId("contribution-cell");
    const bar = (cell: HTMLElement) => cell.querySelector<HTMLElement>("[data-bar]")!;
    expect(bar(down).dataset.bar).toBe("down");
    expect(bar(down)).toHaveClass("right-1/2", "bg-delta-down-bar");
    expect(bar(down).style.width).toBe("25%");
    expect(bar(up).dataset.bar).toBe("up");
    expect(bar(up)).toHaveClass("left-1/2", "bg-delta-up-bar");
    expect(bar(up).style.width).toBe("50%");

    const zero = screen.getByTestId("row-unallocated");
    expect(zero.querySelector("[data-bar]")).toBeNull();
    const value = within(zero).getByTestId("contribution-value");
    expect(value).toHaveTextContent(/^0 ₽$/);
    expect(value.className).not.toMatch(/text-delta/);
  });

  it("у каждой статьи своя единица, общая на все этапы строки", () => {
    const summary = structuredClone(sampleStageSummary);
    const money = (value: string) => ({ net: value, shown: value });
    summary.rows[0].cells[0] = { ...summary.rows[0].cells[0], state: "amount", amount: money("2000000000.00") };
    summary.rows[0].cells[1] = { ...summary.rows[0].cells[1], state: "amount", amount: money("500000.00") };
    render(<StageSummaryTable summary={summary} {...TABLE_PROPS} />);
    const cells = within(screen.getByTestId("row-2")).getAllByRole("cell");
    expect(cells[1]).toHaveTextContent("2,00 млрд ₽");
    expect(cells[2]).toHaveTextContent("0,00 млрд ₽");
    expect(within(screen.getByTestId("row-6")).getAllByRole("cell")[1]).toHaveTextContent("120,00 ₽");
  });

  it("вид «без НДС» берёт суммы без налога во всех числах таблицы", () => {
    const summary = structuredClone(sampleStageSummary);
    summary.total.cells[0] = { ...summary.total.cells[0], amount: { net: "205.00", shown: "246.00" } };
    render(<StageSummaryTable summary={summary} {...TABLE_PROPS} view="net" />);
    expect(within(screen.getByTestId("row-total")).getAllByRole("cell")[1]).toHaveTextContent("205,00 ₽");
  });

  it.each([
    ["остаток и «Без статьи»", { amount: "-4.00", unallocated: "-3.00" }, /Ещё −4 ₽.*и строка «Без статьи» \(−3 ₽\)/],
    ["только статьи", { amount: "-4.00", unallocated: null }, /Ещё −4 ₽.*между этапами: вклад у них не считаем/],
    ["нулевая «Без статьи»", { amount: "-4.00", unallocated: "0.00" }, /между этапами: вклад у них не считаем/],
  ])("остаток под таблицей: %s", (_name, values, text) => {
    const summary = structuredClone(sampleStageSummary);
    const money = (value: string | null) => (value === null ? null : { net: value, shown: value });
    summary.remainder = { amount: money(values.amount)!, unallocated: money(values.unallocated) };
    render(<StageSummaryTable summary={summary} {...TABLE_PROPS} />);
    expect(screen.getByTestId("remainder")).toHaveTextContent(text);
    if (values.unallocated !== "-3.00") {
      expect(screen.getByTestId("remainder")).not.toHaveTextContent("Без статьи");
    }
  });

  it.each([
    ["ноль", { amount: { net: "0.00", shown: "0.00" }, unallocated: null }],
    ["ноль со знаком", { amount: { net: "-0.00", shown: "-0.00" }, unallocated: null }],
    ["итог конца неизвестен", null],
  ])("строки остатка нет: %s", (_name, remainder) => {
    render(<StageSummaryTable summary={{ ...sampleStageSummary, remainder }} {...TABLE_PROPS} />);
    expect(screen.queryByTestId("remainder")).toBeNull();
  });

  it("у этапа без строк без статьи — «нет», а не сумма", () => {
    render(<StageSummaryTable summary={sampleStageSummary} {...TABLE_PROPS} />);
    expect(within(screen.getByTestId("row-unallocated")).getAllByRole("cell")[3]).toHaveTextContent(/^нет$/);
  });

  it("под таблицей — сходимость, счётчики КП и номинальные цены", () => {
    render(<StageSummaryTable summary={sampleStageSummary} {...TABLE_PROPS} />);
    const notes = screen.getByTestId("notes");
    expect(notes).toHaveTextContent("Сумма статей на каждом этапе сходится с итогом файла.");
    expect(notes).toHaveTextContent("Строк в последнем КП: 1, суммы есть у 1 статей из 2.");
    expect(notes).toHaveTextContent("Цены номинальные, к уровню месяца не приведены.");
  });
});
