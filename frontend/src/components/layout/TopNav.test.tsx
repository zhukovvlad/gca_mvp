import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { TopNav } from "./TopNav";
import { renderWithProviders } from "@/test/utils";

/**
 * Навигация верхнего меню (Ф6 фазы 7, задача 11, §2.13).
 *
 * До этого файла ни один тест не рендерил `AppShell`/`TopNav` целиком: снятие
 * трёх пунктов (Матрица, Отчёты, Настройки) из `NAV` не завалило бы ни одной
 * существующей проверки, и требование §2.13 осталось бы без исполнителя.
 *
 * Второй тест ниже — не дублирование первого, а его необходимое дополнение:
 * первый тест прошёл бы и на ПУСТОЙ навигации (там тоже нет «Матрица»,
 * «Отчёты», «Настройки»), поэтому ожидание «эти пункты остались» не выводимо
 * из того, что ломает счётчик-пример первого теста, — его нужно проверять
 * отдельно и явно.
 */
describe("TopNav: ширина контейнера", () => {
  const wrapper = (c: HTMLElement) => c.querySelector("header > div")!;

  it("на /families и её подпутях — container-wide", () => {
    for (const route of ["/families", "/families/42"]) {
      const { container, unmount } = renderWithProviders(<TopNav />, { initialRoute: route });
      expect(wrapper(container)).toHaveClass("container-wide");
      expect(wrapper(container)).not.toHaveClass("container-page");
      unmount();
    }
  });

  it("на /review — container-wide, на /review-x — container-page", () => {
    const wide = renderWithProviders(<TopNav />, { initialRoute: "/review" });
    expect(wrapper(wide.container)).toHaveClass("container-wide");
    expect(wrapper(wide.container)).not.toHaveClass("container-page");
    wide.unmount();

    const narrow = renderWithProviders(<TopNav />, { initialRoute: "/review-x" });
    expect(wrapper(narrow.container)).toHaveClass("container-page");
    expect(wrapper(narrow.container)).not.toHaveClass("container-wide");
    narrow.unmount();
  });

  it("на странице участника «Против нашей цены» — container-wide; на экране этапа и файле — container-page", () => {
    const offer = "/tenders/5/rounds/31/our-price/offers/7001";
    const wide = renderWithProviders(<TopNav />, { initialRoute: offer });
    expect(wrapper(wide.container)).toHaveClass("container-wide");
    wide.unmount();

    for (const route of ["/tenders/5/rounds/31/our-price", `${offer}/file`, "/tenders/5/rounds/31/our-price/offers/abc"]) {
      const { container, unmount } = renderWithProviders(<TopNav />, { initialRoute: route });
      expect(wrapper(container)).toHaveClass("container-page");
      unmount();
    }
  });

  it("на «Цены работ» и карточке семьи — container-wide; на /work-prices-x — container-page", () => {
    for (const route of ["/work-prices", "/work-prices/701"]) {
      const { container, unmount } = renderWithProviders(<TopNav />, { initialRoute: route });
      expect(wrapper(container)).toHaveClass("container-wide");
      expect(wrapper(container)).not.toHaveClass("container-page");
      unmount();
    }
    const narrow = renderWithProviders(<TopNav />, { initialRoute: "/work-prices-x" });
    expect(wrapper(narrow.container)).toHaveClass("container-page");
    narrow.unmount();
  });

  it("на других путях — container-page (в том числе на /families-x)", () => {
    for (const route of ["/", "/contracts", "/families-x"]) {
      const { container, unmount } = renderWithProviders(<TopNav />, { initialRoute: route });
      expect(wrapper(container)).toHaveClass("container-page");
      expect(wrapper(container)).not.toHaveClass("container-wide");
      unmount();
    }
  });
});

describe("TopNav", () => {
  it("в навигации нет «Матрица», «Отчёты», «Настройки»", () => {
    renderWithProviders(<TopNav />);

    expect(screen.queryByText("Матрица")).not.toBeInTheDocument();
    expect(screen.queryByText("Отчёты")).not.toBeInTheDocument();
    expect(screen.queryByText("Настройки")).not.toBeInTheDocument();
  });

  it("в навигации есть «Главная», «Договоры», «Ручной матчинг», «Справочники», «Пользователи»", () => {
    // Справочники и Пользователи — adminOnly: видны благодаря дефолтному
    // тестовому пользователю (admin) из renderWithProviders.
    renderWithProviders(<TopNav />);

    expect(screen.getByText("Главная")).toBeInTheDocument();
    expect(screen.getByText("Договоры")).toBeInTheDocument();
    expect(screen.getByText("Ручной матчинг")).toBeInTheDocument();
    expect(screen.getByText("Справочники")).toBeInTheDocument();
    expect(screen.getByText("Пользователи")).toBeInTheDocument();
  });

  /**
   * Тендер предшествует договору в самом домене (спека контура §2.13) —
   * пункт «Тендеры» обязан стоять МЕЖДУ «Договоры» и «Ручной матчинг», а не
   * просто где-то в списке: `getByText` выше прошёл бы и при пункте,
   * закинутом в конец меню.
   */
  it("«Тендеры» стоит между «Договоры» и «Ручной матчинг»", () => {
    renderWithProviders(<TopNav />);

    const labels = screen.getAllByRole("link").map((link) => link.textContent);
    const contractsIdx = labels.findIndex((l) => l === "Договоры");
    const tendersIdx = labels.findIndex((l) => l === "Тендеры");
    const reviewIdx = labels.findIndex((l) => l === "Ручной матчинг");

    expect(tendersIdx).toBeGreaterThan(contractsIdx);
    expect(tendersIdx).toBeLessThan(reviewIdx);
  });

  it("admin видит «Объекты» вторым, после «Главная», и «Справочники» вместо «Нормативы»", () => {
    renderWithProviders(<TopNav />);

    const labels = screen.getAllByRole("link").map((link) => link.textContent);
    expect(labels.indexOf("Объекты")).toBe(labels.indexOf("Главная") + 1);
    expect(screen.getByRole("link", { name: "Объекты" })).toHaveAttribute("href", "/objects");
    expect(screen.getByRole("link", { name: "Справочники" })).toHaveAttribute("href", "/standards");
    expect(screen.queryByText("Нормативы")).not.toBeInTheDocument();
  });

  it("member видит «Объекты» и не видит «Справочники»", () => {
    renderWithProviders(<TopNav />, {
      initialUser: { id: 2, email: "member@example.com", role: "member" },
    });

    expect(screen.getByRole("link", { name: "Объекты" })).toBeInTheDocument();
    expect(screen.queryByText("Справочники")).not.toBeInTheDocument();
    expect(screen.queryByText("Пользователи")).not.toBeInTheDocument();
  });

  it("«Цены работ» видны и admin, и member, ведут на /work-prices и стоят сразу после «Договоры»", () => {
    const admin = renderWithProviders(<TopNav />);
    let labels = screen.getAllByRole("link").map((link) => link.textContent);
    expect(labels.indexOf("Цены работ")).toBe(labels.indexOf("Договоры") + 1);
    expect(screen.getByRole("link", { name: "Цены работ" })).toHaveAttribute("href", "/work-prices");
    admin.unmount();

    renderWithProviders(<TopNav />, { initialUser: { id: 2, email: "member@example.com", role: "member" } });
    labels = screen.getAllByRole("link").map((link) => link.textContent);
    expect(labels.indexOf("Цены работ")).toBe(labels.indexOf("Договоры") + 1);
    expect(screen.getByRole("link", { name: "Цены работ" })).toHaveAttribute("href", "/work-prices");
  });

  it("на /work-prices и подпутях пункт «Цены работ» активен, на /contracts — нет", () => {
    const on = renderWithProviders(<TopNav />, { initialRoute: "/work-prices/701" });
    expect(screen.getByRole("link", { name: "Цены работ" })).toHaveClass("bg-surface-hover");
    on.unmount();
    renderWithProviders(<TopNav />, { initialRoute: "/contracts" });
    expect(screen.getByRole("link", { name: "Цены работ" })).not.toHaveClass("bg-surface-hover");
  });
});

describe("TopNav: меню разделов для узкого окна", () => {
  it("несёт те же пункты, что строка, и помечает текущий", async () => {
    const user = userEvent.setup();
    renderWithProviders(<TopNav />, { initialRoute: "/work-prices/701" });
    const inline = screen.getAllByRole("link").map((link) => link.textContent).filter(Boolean);

    await user.click(screen.getByRole("button", { name: "Открыть меню разделов" }));

    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual(inline.filter((label) => !label?.includes("расценок")));
    expect(screen.getByRole("menuitem", { name: "Цены работ" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("menuitem", { name: "Главная" })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("menuitem", { name: "Объекты" })).toHaveAttribute("href", "/objects");
  });
});
