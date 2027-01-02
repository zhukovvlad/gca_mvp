import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, http, HttpResponse } from "msw";
import { Route, Routes, useLocation } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { useUpdateInflationSeries } from "@/services/queries";
import { sampleEstimate, sampleSheet } from "@/test/fixtures";
import { server } from "@/test/server";
import { DEFAULT_TEST_USER, renderWithProviders } from "@/test/utils";
import type { SheetEstimate } from "@/types/sheets";

import SheetCheckPage from "./SheetCheckPage";
import SheetEstimatePage from "./SheetEstimatePage";

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

function show(
  estimate: (seriesId: string | null) => SheetEstimate = () => sampleEstimate(),
  route = "/sheets/1/estimate",
  role: "admin" | "member" = "admin"
) {
  const user = { ...DEFAULT_TEST_USER, role };
  server.use(
    http.get("/api/auth/me", () => HttpResponse.json(user)),
    http.get("/api/v1/sheets/1/estimate", ({ request }) =>
      HttpResponse.json(estimate(new URL(request.url).searchParams.get("series_id")))
    )
  );
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/sheets/:sheetId" element={<SheetCheckPage />} />
        <Route path="/sheets/:sheetId/estimate" element={<SheetEstimatePage />} />
      </Routes>
      <LocationProbe />
    </>,
    { initialRoute: route, initialUser: user }
  );
}

const summary = () => screen.findByRole("region", { name: "Ориентир стоимости" });
const scale = () => screen.getByRole("list", { name: "Договоры по цене за м²" });
const table = () => screen.getByRole("table", { name: "По статьям" });
const point = (n: number) => within(scale()).getByText(`Объект пример ${n}`).closest("li")!;

describe("Ориентир: сумма и оговорки", () => {
  it("частичная подпись, вилка, середина и ставка", async () => {
    show();
    const box = await summary();
    expect(box).toHaveTextContent("По 2 статьям из 4, с НДС 22 %");
    expect(box).toHaveTextContent("3,6–5,4 млрд ₽");
    expect(box).toHaveTextContent("середина 4,5 млрд ₽, 150 тыс. ₽/м²");
    expect(box).toHaveTextContent("Цены договоров к декабрю 2026");
  });

  it("полная подпись — «Работы по ведомости»", async () => {
    show(() => sampleEstimate({ is_full: true, counted: 4, total: 4, sections_without_article: 0 }));
    expect(await summary()).toHaveTextContent("Работы по ведомости, с НДС 22 %");
    expect(screen.queryByText(/без статьи/)).not.toBeInTheDocument();
  });

  it("непосчитанные статьи названы с причинами, разделы без статьи — числом", async () => {
    show();
    const box = await summary();
    expect(box).toHaveTextContent("Котлован: не считаем по договорам");
    expect(box).toHaveTextContent("Лифты: мало договоров: 2");
    expect(box).toHaveTextContent("3 раздела без статьи");
    expect(box).toHaveTextContent("30 000 м², с карточки объекта");
  });

  it("пропущенные договоры названы с причинами человеческими словами", async () => {
    show();
    const box = await summary();
    expect(box).toHaveTextContent("Объект пример 7: нет сметы");
    expect(box).toHaveTextContent("Объект пример 8: нет общей площади");
    expect(box).not.toHaveTextContent("no_");
  });

  it("точность: «сопоставить нельзя» не входит в «N из M», крупные ошибки названы", async () => {
    show();
    const box = await summary();
    expect(box).toHaveTextContent("Проверили на 2 договорах: в 1 ошибка была до 20 %.");
    expect(box).toHaveTextContent("Сильнее ошиблись на Объект пример 2 (−36 %).");
    expect(box).toHaveTextContent("Сопоставить нельзя: Объект пример 3.");
  });

  it("проверить не на чем — так и сказано", async () => {
    show(() =>
      sampleEstimate({
        accuracy: { limit: "0.2", compared: 0, within: 0, contracts: [] },
      })
    );
    expect(await summary()).toHaveTextContent("Проверить точность не на чем");
  });

  it("ничего не посчитано — вилки нет, причины есть", async () => {
    show(() =>
      sampleEstimate({
        low: null,
        high: null,
        middle: null,
        middle_per_sqm: null,
        counted: 0,
        points: [],
        articles: sampleEstimate().articles.filter((a) => a.median === null),
      })
    );
    const box = await summary();
    expect(box).toHaveTextContent("Ни одну статью посчитать не по чему");
    expect(box).toHaveTextContent("Лифты: мало договоров: 2");
    expect(screen.queryByRole("list", { name: "Договоры по цене за м²" })).not.toBeInTheDocument();
  });

  const withoutIndex = (years: number[], patch: Partial<SheetEstimate> = {}) =>
    sampleEstimate({
      month: "2027-01",
      low: null,
      high: null,
      middle: null,
      middle_per_sqm: null,
      counted: 0,
      points: [],
      articles: [{ ...sampleEstimate().articles[3], contracts: 0 }],
      accuracy: { limit: "0.2", compared: 0, within: 0, contracts: [] },
      missing_index_years: years,
      skipped: [
        { contract_id: 1, label: "Объект пример 1", reason: "no_index", years },
        { contract_id: 2, label: "Объект пример 2", reason: "no_index", years },
        { contract_id: 8, label: "Объект пример 8", reason: "no_area", years: [] },
      ],
      ...patch,
    });

  it("нет индекса за год — назван год, а не «мало договоров»; администратору ссылка", async () => {
    show(() => withoutIndex([2027]));
    const box = await summary();
    expect(box).toHaveTextContent("Нет индекса инфляции за 2027 год");
    expect(box).toHaveTextContent("вне расчёта 2 договора: их цены не привести к январю 2027. Ряд «ИПЦ».");
    expect(box).toHaveTextContent("Ещё вне расчёта:Объект пример 8: нет общей площади");
    expect(box).not.toHaveTextContent(/По 0 статьям|Ни одну статью|мало договоров|Объект пример 1|Проверить точность/);
    expect(await within(box).findByRole("link", { name: "Добавить год в справочник" })).toHaveAttribute(
      "href",
      "/standards?tab=inflation"
    );
    expect(within(box).getByRole("button", { name: "Фактическая инфляция" })).toBeInTheDocument();
  });

  it("не администратору — к кому идти, без ссылки; лет несколько", async () => {
    show(() => withoutIndex([2023, 2026, 2027]), undefined, "member");
    const box = await summary();
    expect(box).toHaveTextContent("Нет индекса инфляции за 2023, 2026 и 2027 годы");
    expect(box).toHaveTextContent("Год в справочник добавляет администратор.");
    expect(within(box).queryByRole("link")).not.toBeInTheDocument();
  });

  it("индекса нет только у части договоров — вилка на месте, год назван у договора", async () => {
    show(() =>
      sampleEstimate({
        missing_index_years: [2023],
        skipped: [{ contract_id: 7, label: "Объект пример 7", reason: "no_index", years: [2023] }],
      })
    );
    const box = await summary();
    expect(box).toHaveTextContent("3,6–5,4 млрд ₽");
    expect(box).toHaveTextContent("Объект пример 7: нет индекса инфляции за 2023 год");
    expect(box).toHaveTextContent("Лифты: мало договоров: 2");
  });

  it.each([
    ["no_work_type", "Не заведён вид работ"],
    ["no_series", "Нет ряда инфляции"],
  ] as const)("нет расчёта: %s", async (reason, text) => {
    show(() => sampleEstimate({ reason, low: null, high: null, points: [], articles: [], accuracy: null }));
    expect(await screen.findByText(new RegExp(text))).toBeInTheDocument();
    expect(screen.queryByText(reason)).not.toBeInTheDocument();
  });

  it("нет площади — форма здесь же, после ввода расчёт перечитывается", async () => {
    const user = userEvent.setup();
    let ready = false;
    const bodies: unknown[] = [];
    server.use(
      http.put("/api/v1/sheets/1/target", async ({ request }) => {
        bodies.push(await request.json());
        ready = true;
        return HttpResponse.json(sampleSheet({ object: null, area: "1000" }));
      })
    );
    show(() =>
      ready
        ? sampleEstimate()
        : sampleEstimate({ reason: "no_area", area: null, low: null, high: null, points: [], articles: [], accuracy: null })
    );
    await user.type(await screen.findByLabelText("Общая площадь, м²"), "1000");
    await user.click(screen.getByRole("button", { name: "Посчитать" }));
    expect(await summary()).toHaveTextContent("3,6–5,4 млрд ₽");
    expect(bodies).toEqual([{ area: "1000" }]);
  });
});

describe("Ориентир: шкала и разбивка", () => {
  it("точки договоров; неполный — полый и «без 1 статьи»", async () => {
    show();
    await summary();
    expect(within(scale()).getAllByRole("listitem")).toHaveLength(3);
    expect(point(3)).toHaveTextContent("без 1 статьи");
    expect(point(3).querySelector("[data-dot]")).toHaveAttribute("data-hollow", "true");
    expect(point(1).querySelector("[data-dot]")).toHaveAttribute("data-hollow", "false");
    expect(point(1)).toHaveTextContent("133 тыс. ₽/м²");
  });

  it("у статьи — точки ставок, разброс, середина и сумма на объект; внизу итог", async () => {
    show();
    await summary();
    const row = within(table()).getByRole("row", { name: /Подготовительные работы/ });
    expect(row.querySelectorAll("[data-rate]")).toHaveLength(3);
    expect(row).toHaveTextContent("13,2–37,2");
    expect(row).toHaveTextContent("20,0");
    expect(row).toHaveTextContent("600");
    const total = within(table()).getByRole("row", { name: /Вместе/ });
    expect(total).toHaveTextContent("150,0");
    expect(total).toHaveTextContent("4 500");
    expect(within(table()).queryByRole("row", { name: /Лифты/ })).not.toBeInTheDocument();
  });

  it("выделенный договор подсвечен в каждой строке или «нет в договоре»", async () => {
    const user = userEvent.setup();
    show();
    await summary();
    const chip = within(screen.getByRole("group", { name: "Выделить договор" })).getByRole("button", {
      name: "Объект пример 3",
    });
    await user.click(chip);
    expect(chip).toHaveAttribute("aria-pressed", "true");
    expect(within(table()).getByRole("row", { name: /Подготовительные/ })).toHaveTextContent("Объект пример 3: 37,2");
    expect(within(table()).getByRole("row", { name: /Несущие/ })).toHaveTextContent("нет в договоре");
    expect(table().querySelectorAll('[data-rate][data-hot="true"]')).toHaveLength(1);
    await user.click(chip);
    expect(table()).not.toHaveTextContent("нет в договоре");
  });

  it("у всех договоров одна точка — шкала не ломается", async () => {
    const same = { net: "1", shown: "150000.00" };
    show(() =>
      sampleEstimate({
        points: [1, 2, 3].map((n) => ({ contract_id: n, label: `Объект пример ${n}`, per_sqm: same, missing: [] })),
      })
    );
    await summary();
    const lefts = within(scale())
      .getAllByRole("listitem")
      .map((li) => li.querySelector<HTMLElement>("[data-dot]")!.style.left);
    expect(new Set(lefts).size).toBe(1);
    expect(lefts[0]).not.toContain("NaN");
  });
});

describe("Ориентир: ряд и переход", () => {
  it("смена ряда — в адресе, прежние числа под серым слоем", async () => {
    const user = userEvent.setup();
    const seen: (string | null)[] = [];
    server.use(
      http.get("/api/v1/sheets/1/estimate", async ({ request }) => {
        const series = new URL(request.url).searchParams.get("series_id");
        seen.push(series);
        if (series === "2") await delay(80);
        return HttpResponse.json(
          series === "2" ? sampleEstimate({ low: { net: "1", shown: "4000000000.00" } }) : sampleEstimate()
        );
      })
    );
    renderWithProviders(
      <>
        <Routes>
          <Route path="/sheets/:sheetId/estimate" element={<SheetEstimatePage />} />
        </Routes>
        <LocationProbe />
      </>,
      { initialRoute: "/sheets/1/estimate" }
    );
    await summary();
    await user.click(screen.getByRole("button", { name: "Фактическая инфляция" }));
    expect(screen.getByTestId("location")).toHaveTextContent("series=2");
    expect(screen.getByTestId("recalc-overlay")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Ориентир стоимости" })).toHaveTextContent("3,6–5,4");
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
    expect(screen.getByRole("region", { name: "Ориентир стоимости" })).toHaveTextContent("4,0–5,4");
    expect(seen).toEqual([null, "2"]);
  });

  it("переключатель ведёт в обе стороны и сохраняет отбор замечаний", async () => {
    const user = userEvent.setup();
    show(undefined, "/sheets/1?kind=question");
    await user.click(await screen.findByRole("link", { name: "Ориентир стоимости" }));
    await summary();
    expect(screen.getByTestId("location")).toHaveTextContent("/sheets/1/estimate?kind=question");
    await user.click(screen.getByRole("link", { name: "Замечания" }));
    expect(await screen.findByRole("region", { name: "Замечания" })).toBeInTheDocument();
    expect(screen.getByTestId("location")).toHaveTextContent("/sheets/1?kind=question");
  });

  it("текущий раздел переключателя помечен, заголовок страницы тот же", async () => {
    show();
    await summary();
    expect(screen.getByRole("link", { name: "Ориентир стоимости" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Проверка ведомости");
  });

  it("год внесли в справочник — ориентир перечитывается", async () => {
    let reads = 0;
    server.use(http.patch("/api/v1/inflation-series/1", () => HttpResponse.json({})));
    const estimate = () => (reads++, sampleEstimate());
    function Save() {
      const update = useUpdateInflationSeries();
      return <button onClick={() => update.mutate({ id: 1, input: {} })}>Сохранить ряд</button>;
    }
    server.use(http.get("/api/v1/sheets/1/estimate", () => HttpResponse.json(estimate())));
    renderWithProviders(
      <>
        <Save />
        <Routes>
          <Route path="/sheets/:sheetId/estimate" element={<SheetEstimatePage />} />
        </Routes>
      </>,
      { initialRoute: "/sheets/1/estimate" }
    );
    await summary();
    expect(reads).toBe(1);
    await userEvent.click(screen.getByRole("button", { name: "Сохранить ряд" }));
    await waitFor(() => expect(reads).toBe(2));
  });

  it("ведомости нет — так и сказано", async () => {
    show(undefined, "/sheets/5/estimate");
    expect(await screen.findByText("Ведомость не найдена")).toBeInTheDocument();
  });
});
