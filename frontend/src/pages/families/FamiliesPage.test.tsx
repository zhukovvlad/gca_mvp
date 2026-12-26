import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Route, Routes } from "react-router-dom";

import { RequireAdmin } from "@/App";
import { TopNav } from "@/components/layout/TopNav";
import FamiliesPage from "@/pages/families/FamiliesPage";
import { server } from "@/test/server";
import { renderWithProviders } from "@/test/utils";
import { showDrafts } from "@/test/showDrafts";
import type { User } from "@/types/auth";

/**
 * Экран `/families` целиком (спека 2026-09-22-catalog-families-design.md
 * §2.10). Право проверяется ТЕМ ЖЕ входом, что и `RequireAdmin.test.tsx`
 * (план задачи 13, «Утверждения»: «тем же входом, которым он проверен у
 * /standards» — /standards не заводит собственного теста guard'а, только
 * общий `RequireAdmin.test.tsx`, поэтому здесь — тот же приём для `/families`).
 */

const ADMIN: User = { id: 1, email: "admin@example.com", role: "admin" };
const MEMBER: User = { id: 2, email: "member@example.com", role: "member" };

function FamiliesRoutes() {
  return (
    <Routes>
      <Route path="/" element={<div>Главная страница</div>} />
      <Route element={<RequireAdmin />}>
        <Route path="/families" element={<FamiliesPage />} />
      </Route>
    </Routes>
  );
}

describe("FamiliesPage", () => {
  it("admin видит экран «Семьи и контексты»", async () => {
    renderWithProviders(<FamiliesRoutes />, { initialRoute: "/families", initialUser: ADMIN });
    await waitFor(() => {
      expect(screen.getByText("Семьи и контексты")).toBeInTheDocument();
    });
  });

  it("страница раздела и шапка приложения стоят в одном широком контейнере", async () => {
    const { container } = renderWithProviders(
      <>
        <TopNav />
        <FamiliesRoutes />
      </>,
      { initialRoute: "/families", initialUser: ADMIN }
    );
    const title = await screen.findByText("Семьи и контексты");
    expect(title.closest(".container-wide")).not.toBeNull();
    expect(title.closest(".container-page")).toBeNull();
    // Края шапки и содержимого совпадают: шапка тоже в `container-wide`.
    expect(container.querySelector("header > .container-wide")).not.toBeNull();
    expect(container.querySelector(".container-page")).toBeNull();
  });

  it("member редиректится на главную", async () => {
    renderWithProviders(<FamiliesRoutes />, { initialRoute: "/families", initialUser: MEMBER });
    await waitFor(() => {
      expect(screen.getByText("Главная страница")).toBeInTheDocument();
    });
    expect(screen.queryByText("Семьи и контексты")).not.toBeInTheDocument();
  });

  /*
   * Два теста выше собирают СОБСТВЕННОЕ дерево маршрутов и потому не видят,
   * где `/families` стоит в настоящем `App.tsx`: маршрут, вынесенный из-под
   * `RequireAdmin`, оставил бы их зелёными. Здесь — настоящий `App` (свежий
   * модуль на тест: его `QueryClient` модульный и держал бы пользователя
   * между тестами), пользователь приходит от `/api/auth/me`.
   */
  describe("настоящее дерево маршрутов App", () => {
    afterEach(() => {
      window.history.pushState({}, "", "/");
    });

    async function renderApp(user: User) {
      server.use(http.get("/api/auth/me", () => HttpResponse.json(user)));
      window.history.pushState({}, "", "/families");
      vi.resetModules();
      const { default: App } = await import("@/App");
      render(<App />);
    }

    it("admin открывает /families", async () => {
      await renderApp(ADMIN);
      expect(await screen.findByText("Семьи и контексты")).toBeInTheDocument();
      expect(window.location.pathname).toBe("/families");
    });

    it("member на /families уходит на главную", async () => {
      await renderApp(MEMBER);
      await waitFor(() => expect(window.location.pathname).toBe("/"));
      expect(screen.queryByText("Семьи и контексты")).not.toBeInTheDocument();
    });
  });

  it("пункт «Семьи и контексты» виден admin в меню каталога и скрыт от member", async () => {
    const user = userEvent.setup();
    const { unmount } = renderWithProviders(<TopNav />, { initialUser: ADMIN });
    await user.click(screen.getByRole("button", { name: "Каталог и настройки" }));
    expect(await screen.findByRole("menuitem", { name: "Семьи и контексты" })).toHaveAttribute("href", "/families");
    unmount();

    renderWithProviders(<TopNav />, { initialUser: MEMBER });
    await user.click(screen.getByRole("button", { name: "Открыть меню разделов" }));
    expect(await screen.findByRole("menuitem", { name: "Ручной матчинг" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Семьи/ })).not.toBeInTheDocument();
  });

  it("две вкладки — «Семьи» и «Контексты»; вкладки «Операции» нет (спека §2.1)", async () => {
    const user = userEvent.setup();
    renderWithProviders(<FamiliesPage />);

    expect(await screen.findByRole("tab", { name: "Семьи" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Контексты" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Операции" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Контексты" }));
    expect(await screen.findByLabelText("Поиск по написанию каталога")).toBeInTheDocument();
  });

  it("третья вкладка «Предложения» открывает очередь; две прежние вкладки на месте", async () => {
    const user = userEvent.setup();
    renderWithProviders(<FamiliesPage />);

    const tabs = await screen.findAllByRole("tab");
    // Четвёртая вкладка — «Журнал ИИ» (`FamiliesPage.journalLink.test.tsx`).
    expect(tabs.map((t) => t.textContent).slice(0, 3)).toEqual(["Семьи", "Контексты", "Предложения"]);
    // Прежние вкладки не менялись: «Семьи» по-прежнему выбрана, очередь предложений не монтируется.
    expect(screen.getByRole("tab", { name: "Семьи" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByTestId("suggestion-group")).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Предложения" }));

    expect((await screen.findAllByTestId("suggestion-group")).length).toBeGreaterThan(0);
    expect(screen.getByRole("tab", { name: "Предложения" })).toHaveAttribute("aria-selected", "true");
  });

  it("возврат с «Предложений» на «Контексты» показывает очередь контекстов", async () => {
    const user = userEvent.setup();
    renderWithProviders(<FamiliesPage />);

    await user.click(await screen.findByRole("tab", { name: "Предложения" }));
    await screen.findAllByTestId("suggestion-group");
    await user.click(screen.getByRole("tab", { name: "Контексты" }));

    expect(await screen.findByLabelText("Поиск по написанию каталога")).toBeInTheDocument();
    expect(screen.queryByTestId("suggestion-group")).not.toBeInTheDocument();
  });

  it("легенда источника подписи видна под заголовком экрана текстом, не только в подсказке (спека §2.3)", async () => {
    renderWithProviders(<FamiliesPage />);
    await screen.findByText("Семьи и контексты");

    expect(screen.getByText("статья СМР")).toBeInTheDocument();
    expect(screen.getByText("классификатор, общий для всех смет")).toBeInTheDocument();
    expect(screen.getByText("в смете")).toBeInTheDocument();
    expect(screen.getByText("разделы конкретной сметы")).toBeInTheDocument();
  });

  it("выбор контекста в очереди показывает карточку рядом со списком; активная вкладка остаётся «Контексты»", async () => {
    const user = userEvent.setup();
    renderWithProviders(<FamiliesPage />);

    await user.click(await screen.findByRole("tab", { name: "Контексты" }));
    await user.click(
      await screen.findByText("Штукатурка стен цементно-песчаным раствором")
    );

    // Карточка встала рядом со списком, вкладка НЕ переключилась (вкладки
    // «Операции» больше нет вовсе — переключаться некуда).
    expect(await screen.findByRole("tab", { name: "Членства 3" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Контексты" })).toHaveAttribute("aria-selected", "true");
    // Список остался виден рядом с карточкой — не подменён ею.
    expect(screen.getByLabelText("Поиск по написанию каталога")).toBeInTheDocument();
  });

  it("выбор семьи открывает панель правки рядом со списком; активная вкладка остаётся «Семьи» (спека §2.1)", async () => {
    const user = userEvent.setup();
    renderWithProviders(<FamiliesPage />);
    await showDrafts();

    await user.click(await screen.findByText("Семья работ №3"));

    expect(await screen.findByLabelText("Определение")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Семьи" })).toHaveAttribute("aria-selected", "true");
  });
});
