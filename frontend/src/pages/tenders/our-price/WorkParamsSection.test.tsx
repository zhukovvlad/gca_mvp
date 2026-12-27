import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ourPriceParamFixture } from "@/test/fixtures";
import { renderWithProviders } from "@/test/utils";
import type { LineParam, LineRule, ParamsBasis } from "@/types/domain";

import { WorkParamsSection } from "./WorkParamsSection";

const MATCH_HINT =
  "Не учитывается — значение не сравнивается; сборные строки договоров при этом не берутся. Нужен такой же набор — строка договора должна быть сборной из тех же частей.";
const PATH_NOTE =
  "Значение «из разделов смет» общее для строк каталога с этим наименованием; они бывают из разных разделов и смет, какой раздел дал значение — не хранится.";

function renderSection(
  params: LineParam[],
  options: { basis?: ParamsBasis | null; kind?: "work" | "system" } = {}
) {
  return renderWithProviders(
    <WorkParamsSection params={params} basis={options.basis === undefined ? "rung" : options.basis} kind={options.kind ?? "work"} />
  );
}

const rows = () => screen.getAllByTestId("work-param-row");

describe("WorkParamsSection: состав раздела", () => {
  it("параметров нет — раздела нет", () => {
    renderSection([]);
    expect(screen.queryByTestId("sheet-work-params")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Параметры при подборе" })).not.toBeInTheDocument();
  });

  it("заголовок «Параметры при подборе» и три колонки; «У аналогов» — строкой под значением строки", () => {
    renderSection([ourPriceParamFixture()]);
    const section = screen.getByTestId("sheet-work-params");
    expect(within(section).getByRole("heading", { name: "Параметры при подборе" })).toBeInTheDocument();
    const headers = within(section)
      .getAllByRole("columnheader")
      .map((h) => h.textContent);
    expect(headers).toEqual(["Параметр", "В строке КПУ аналогов", "Должен совпасть"]);
    // Таблица прокручивается в себе: узкая панель не растягивает страницу.
    expect(screen.getByTestId("work-params-scroll").className).toContain("overflow-x-auto");
  });

  it("строка: название с источником, значение, галочка и итог подбора — по порядку params", () => {
    renderSection([
      ourPriceParamFixture({ name: "Параметр А", value: "значение А", source: "name", match: "required" }),
      ourPriceParamFixture({ name: "Параметр Б", value: "значение Б", source: "manual", match: "same_set" }),
    ]);
    const [a, b] = rows();
    expect(within(a).getAllByRole("cell").map((c) => c.textContent)).toEqual([
      "Параметр Аиз наименования",
      "значение АУ аналогов: совпал",
      "",
    ]);
    expect(within(b).getAllByRole("cell").map((c) => c.textContent)).toEqual([
      "Параметр Бзадано вручную",
      "значение БУ аналогов: нужен такой же набор",
      "",
    ]);
  });

  it("у второстепенного под названием «второстепенный», у главного — нет", () => {
    renderSection([
      ourPriceParamFixture({ name: "Главный", role: "main" }),
      ourPriceParamFixture({ name: "Побочный", role: "secondary", match: "ignored" }),
    ]);
    const [main, secondary] = rows();
    expect(main).not.toHaveTextContent("второстепенный");
    expect(secondary).toHaveTextContent("второстепенный · из наименования");
    // У второстепенного вместо галочки — прочерк.
    expect(within(secondary).queryByRole("checkbox")).not.toBeInTheDocument();
    expect(within(secondary).getAllByRole("cell")[2]).toHaveTextContent("—");
  });

  it("колонка «При подборе»: «ближайшее: B40» и «совпал»", () => {
    renderSection([
      ourPriceParamFixture({ name: "Класс", match: "nearest", nearest: { values: ["B40"], without_value: false } }),
      ourPriceParamFixture({ name: "Марка", match: "matched" }),
    ]);
    const [near, matched] = rows();
    expect(within(near).getByTestId("work-param-match")).toHaveTextContent("ближайшее: B40");
    expect(within(matched).getByTestId("work-param-match")).toHaveTextContent("совпал");
  });

  it("отпускаемый главный при rung: «совпал — отпускается, только когда точных нет»; неотпускаемый — «совпал»", () => {
    renderSection(
      [
        ourPriceParamFixture({ name: "Марка", match: "required", releasable: true }),
        ourPriceParamFixture({ name: "Толщина", match: "required", releasable: false }),
      ],
      { basis: "rung" }
    );
    const [released, plain] = rows();
    expect(within(released).getByTestId("work-param-match")).toHaveTextContent("совпал — отпускается, только когда точных нет");
    expect(within(plain).getByTestId("work-param-match")).toHaveTextContent(/^У аналогов: совпал$/);
  });

  it("значение — по общим текстам: не уточнено, расходится по разделам, прежнее", () => {
    renderSection([
      ourPriceParamFixture({ name: "П1", value: null, source: "none", match: null }),
      ourPriceParamFixture({ name: "П2", value: null, source: "path_conflict", match: "required" }),
      ourPriceParamFixture({ name: "П3", value: "W6", source: "stale", catalog_value: "W8", match: "required" }),
    ]);
    const [none, conflict, stale] = rows();
    expect(within(none).getAllByRole("cell")[1]).toHaveTextContent("не уточнено");
    expect(within(none).getByTestId("work-param-match")).toHaveTextContent("—");
    expect(within(conflict).getAllByRole("cell")[1]).toHaveTextContent("расходится по разделам");
    expect(within(stale).getAllByRole("cell")[1]).toHaveTextContent("W6 — прежнее");
    expect(within(stale).getAllByRole("cell")[0]).toHaveTextContent("в каталоге уже: «W8»");
  });

  it("предупреждающий цвет — только у значения, которому он положен", () => {
    renderSection([
      ourPriceParamFixture({ name: "П1", value: "норма", source: "name" }),
      ourPriceParamFixture({ name: "П2", value: null, source: "none", match: null }),
    ]);
    const [ok, warn] = screen.getAllByTestId("work-param-value");
    expect(ok.classList.contains("text-warning")).toBe(false);
    expect(warn.classList.contains("text-warning")).toBe(true);
  });
});

describe("WorkParamsSection: основание подбора", () => {
  it("rung: заголовок без пояснения каталога, «не учитывается»", () => {
    renderSection([ourPriceParamFixture({ match: "ignored" })], { basis: "rung" });
    expect(screen.getByRole("columnheader", { name: /У аналогов/ })).not.toHaveTextContent("настройка каталога");
    expect(within(rows()[0]).getByTestId("work-param-match")).toHaveTextContent(/^У аналогов: не учитывается$/);
  });

  it("catalog: в заголовке «(аналогов нет — настройка каталога)», «можно не учитывать»", () => {
    renderSection([ourPriceParamFixture({ match: "ignored" })], { basis: "catalog" });
    expect(screen.getByRole("columnheader", { name: /У аналогов/ })).toHaveTextContent(
      "(аналогов нет — настройка каталога)"
    );
    expect(within(rows()[0]).getByTestId("work-param-match")).toHaveTextContent(/^У аналогов: можно не учитывать$/);
  });

  it("catalog: подсказка — отдельным блоком под заголовком «У аналогов»", () => {
    renderSection([ourPriceParamFixture({ match: "ignored" })], { basis: "catalog" });
    const head = screen.getByRole("columnheader", { name: /У аналогов/ });
    const hint = screen.getByText("(аналогов нет — настройка каталога)");
    expect(hint).not.toBe(head);
    expect(hint.classList.contains("block")).toBe(true);
  });

  it("basis = null (система без ступени): правил нет, «—», пояснения каталога нет", () => {
    renderSection([ourPriceParamFixture({ match: null })], { basis: null, kind: "system" });
    expect(within(rows()[0]).getByTestId("work-param-match")).toHaveTextContent(/^У аналогов: —$/);
    expect(screen.getByRole("columnheader", { name: /У аналогов/ })).not.toHaveTextContent("настройка каталога");
  });
});

describe("WorkParamsSection: подсказка и примечание", () => {
  it("подсказка заголовка «При подборе» — у работы, дословно §2.3", () => {
    renderSection([ourPriceParamFixture()], { kind: "work" });
    const header = screen.getByRole("columnheader", { name: /У аналогов/ });
    expect(within(header).getByTitle(MATCH_HINT)).toBeInTheDocument();
  });

  it("у системы подсказки нет", () => {
    renderSection([ourPriceParamFixture()], { kind: "system" });
    const header = screen.getByRole("columnheader", { name: /У аналогов/ });
    expect(within(header).queryByTitle(MATCH_HINT)).not.toBeInTheDocument();
  });

  it("обязательный параметр с точными аналогами: «У аналогов» называет итог — «совпал», требование — галочка", () => {
    renderSection([ourPriceParamFixture({ name: "Класс", role: "main", match: "required" })], { basis: "rung" });
    const row = rows()[0];
    expect(within(row).getByTestId("work-param-match")).toHaveTextContent(/^У аналогов: совпал$/);
    expect(row).not.toHaveTextContent("должен совпасть");
    // Правила нет — галочка недоступна и стоит в положении каталога.
    const box = within(row).getByRole("checkbox", { name: "Класс: должен совпасть — настройка каталога" });
    expect(box).toHaveAttribute("aria-disabled", "true");
    expect(box).toHaveAttribute("aria-checked", "true");
  });

  it("есть параметр из разделов смет — под таблицей примечание, одно", () => {
    renderSection([
      ourPriceParamFixture({ name: "П1", source: "name" }),
      ourPriceParamFixture({ name: "П2", source: "path" }),
      ourPriceParamFixture({ name: "П3", source: "path" }),
    ]);
    expect(screen.getAllByText(PATH_NOTE)).toHaveLength(1);
  });

  it("параметров из разделов нет (path_conflict — не path) — примечания нет", () => {
    renderSection([
      ourPriceParamFixture({ name: "П1", source: "name" }),
      ourPriceParamFixture({ name: "П2", value: null, source: "path_conflict" }),
    ]);
    expect(screen.queryByText(PATH_NOTE)).not.toBeInTheDocument();
  });
});

describe("WorkParamsSection: галочка «Должен совпасть» (спека А12 §5, дизайн §4.4)", () => {
  const rule: LineRule = { catalog_ignored: [2], preview: null };
  const main = (over: Partial<LineParam>) => ourPriceParamFixture({ role: "main", ...over });
  const render = (
    params: LineParam[],
    over: { rule?: LineRule | null; ignored?: number[]; onToggle?: (id: number, ignored: boolean) => void } = {}
  ) =>
    renderWithProviders(
      <WorkParamsSection
        params={params}
        basis="rung"
        kind="work"
        rule={over.rule === undefined ? rule : over.rule}
        ignored={over.ignored}
        onToggle={over.onToggle}
      />
    );
  const box = (row: HTMLElement) => within(row).getByRole("checkbox");

  it("rule === null — галочка недоступна, стоит в положении каталога", () => {
    render([main({ parameter_id: 1, name: "П1", match: "required" })], { rule: null });
    expect(box(rows()[0])).toHaveAttribute("aria-disabled", "true");
    expect(box(rows()[0])).toHaveAttribute("aria-checked", "true");
  });

  it("галочка только у главного; положение — catalog_ignored, если набор не передан", () => {
    render([
      main({ parameter_id: 1, name: "П1" }),
      main({ parameter_id: 2, name: "П2", match: "ignored" }),
      ourPriceParamFixture({ parameter_id: 3, name: "П3", role: "secondary", match: "ignored" }),
    ]);
    const [a, b, c] = rows();
    expect(box(a)).toHaveAttribute("aria-checked", "true");
    expect(box(b)).toHaveAttribute("aria-checked", "false");
    expect(within(c).queryByRole("checkbox")).not.toBeInTheDocument();
    expect(within(c).getByTestId("work-param-match")).toHaveTextContent("не учитывается");
  });

  it("снять галочку вызывает onToggle(id, true), поставить — onToggle(id, false)", async () => {
    const onToggle = vi.fn();
    render([main({ parameter_id: 1, name: "П1" }), main({ parameter_id: 2, name: "П2", match: "ignored" })], {
      onToggle,
    });
    const [a, b] = rows();
    await userEvent.click(box(a));
    expect(onToggle).toHaveBeenLastCalledWith(1, true);
    await userEvent.click(box(b));
    expect(onToggle).toHaveBeenLastCalledWith(2, false);
    expect(onToggle).toHaveBeenCalledTimes(2);
  });

  it("подпись применения под снятой галочкой и пометка изменённого с «в каталоге: …»", () => {
    render([main({ parameter_id: 1, name: "П1", match: "required" })], { ignored: [1, 2] });
    const row = rows()[0];
    expect(box(row)).toHaveAttribute("aria-checked", "false");
    expect(row).toHaveTextContent("сейчас совпал: найдены точные аналоги");
    expect(within(row).getByTestId("param-changed")).toHaveTextContent("изменено вами");
    expect(within(row).getByTestId("param-changed")).toHaveTextContent("в каталоге: должен совпасть");
  });

  it("положение каталога — пометки нет", () => {
    render([main({ parameter_id: 2, name: "П2", match: "ignored" })], { ignored: [2] });
    expect(rows()[0]).not.toHaveTextContent("изменено вами");
  });
});
