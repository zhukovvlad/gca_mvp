import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { TopNav } from "./TopNav";
import { renderWithProviders } from "@/test/utils";

const CATALOG = "Каталог и настройки";
const ACTIVE = "bg-nav-fg/13";
const MEMBER = { id: 2, email: "member@example.com", role: "member" as const };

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

  it("этап, КП участника и файл подрядчику — container-wide; карточка тендера и свод — тоже, список тендеров — нет", () => {
    const stage = "/tenders/5/rounds/31/our-price";
    const offer = `${stage}/offers/7001`;
    for (const route of [stage, offer, `${offer}/file`, "/tenders/5", "/tenders/5/summary"]) {
      const { container, unmount } = renderWithProviders(<TopNav />, { initialRoute: route });
      expect(wrapper(container)).toHaveClass("container-wide");
      unmount();
    }

    for (const route of ["/tenders", "/tenders/abc", `${stage}/offers/abc`, `${stage}/file`]) {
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

  it("на «Ведомостях» и проверке — container-wide; на /sheets-x — container-page", () => {
    for (const route of ["/sheets", "/sheets/7", "/sheets/7/estimate"]) {
      const { container, unmount } = renderWithProviders(<TopNav />, { initialRoute: route });
      expect(wrapper(container)).toHaveClass("container-wide");
      unmount();
    }
    const narrow = renderWithProviders(<TopNav />, { initialRoute: "/sheets-x" });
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

  it("admin: шесть прямых пунктов по порядку, затем меню «Каталог и настройки» с четырьмя", async () => {
    const user = userEvent.setup();
    renderWithProviders(<TopNav />);

    const nav = screen.getByRole("navigation");
    const links = within(nav).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual(["Главная", "Объекты", "Тендеры", "Договоры", "Цены работ", "Ведомости"]);
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/", "/objects", "/tenders", "/contracts", "/work-prices", "/sheets",
    ]);

    const trigger = screen.getByRole("button", { name: CATALOG });
    expect(nav.compareDocumentPosition(trigger) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(trigger);
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Ручной матчинг", "Семьи и контексты", "Справочники", "Пользователи",
    ]);
    expect(items.map((item) => item.getAttribute("href"))).toEqual([
      "/review", "/families", "/standards", "/admin/users",
    ]);
  });

  it("member: меню каталога нет, «Ручной матчинг» — прямой пункт, трёх остальных нет нигде", async () => {
    const user = userEvent.setup();
    renderWithProviders(<TopNav />, { initialUser: MEMBER });

    const links = within(screen.getByRole("navigation")).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual([
      "Главная", "Объекты", "Тендеры", "Договоры", "Цены работ", "Ведомости", "Ручной матчинг",
    ]);
    expect(screen.queryByRole("button", { name: CATALOG })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Открыть меню разделов" }));
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Главная", "Объекты", "Тендеры", "Договоры", "Цены работ", "Ведомости", "Ручной матчинг",
    ]);
  });

  it.each(["/review", "/families", "/families/42", "/standards", "/admin/users", "/admin/users/new"])(
    "меню «Каталог и настройки» подсвечено на %s",
    (route) => {
      renderWithProviders(<TopNav />, { initialRoute: route });
      expect(screen.getByRole("button", { name: CATALOG })).toHaveClass(ACTIVE);
    }
  );

  it.each(["/", "/tenders", "/contracts", "/families-x"])("меню «Каталог и настройки» не подсвечено на %s", (route) => {
    renderWithProviders(<TopNav />, { initialRoute: route });
    expect(screen.getByRole("button", { name: CATALOG })).not.toHaveClass(ACTIVE);
  });

  it("на /work-prices и подпутях пункт «Цены работ» активен, на /contracts — нет", () => {
    const on = renderWithProviders(<TopNav />, { initialRoute: "/work-prices/701" });
    expect(screen.getByRole("link", { name: "Цены работ" })).toHaveClass(ACTIVE);
    on.unmount();
    renderWithProviders(<TopNav />, { initialRoute: "/contracts" });
    expect(screen.getByRole("link", { name: "Цены работ" })).not.toHaveClass(ACTIVE);
  });

  it.each(["/sheets", "/sheets/7", "/sheets/7/estimate"])("раздел «Ведомости» подсвечен на %s", (route) => {
    renderWithProviders(<TopNav />, { initialRoute: route });
    expect(screen.getByRole("link", { name: "Ведомости" })).toHaveClass(ACTIVE);
  });

  it("member видит «Ведомости»", () => {
    renderWithProviders(<TopNav />, { initialUser: MEMBER });
    expect(screen.getByRole("link", { name: "Ведомости" })).toHaveAttribute("href", "/sheets");
  });

  it("неработающих «Поиска» и «Уведомлений» нет", () => {
    renderWithProviders(<TopNav />);
    expect(screen.queryByRole("button", { name: "Поиск" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Уведомления" })).not.toBeInTheDocument();
  });
});

describe("TopNav: меню разделов для узкого окна", () => {
  it("несёт все пункты роли и помечает текущий", async () => {
    const user = userEvent.setup();
    renderWithProviders(<TopNav />, { initialRoute: "/standards" });

    await user.click(screen.getByRole("button", { name: "Открыть меню разделов" }));

    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Главная", "Объекты", "Тендеры", "Договоры", "Цены работ", "Ведомости",
      "Ручной матчинг", "Семьи и контексты", "Справочники", "Пользователи",
    ]);
    expect(screen.getByRole("menuitem", { name: "Справочники" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("menuitem", { name: "Главная" })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("menuitem", { name: "Объекты" })).toHaveAttribute("href", "/objects");
  });
});
