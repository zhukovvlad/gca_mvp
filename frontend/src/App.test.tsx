import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router-dom";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import { appRoutes } from "@/App";
import { server } from "@/test/server";

/** Вместо экранов — их имена: проверяется, какой адрес какой экран открывает и кому. */
const page = vi.hoisted(() => (name: string) => () => ({ default: () => <p>экран {name}</p> }));

vi.mock("@/components/layout/AppShell", () => ({ AppShell: () => <Outlet /> }));
vi.mock("@/pages/home/HomeDashboardPage", page("home"));
vi.mock("@/pages/LoginPage", page("login"));
vi.mock("@/pages/admin/AdminUserCreate", page("user-create"));
vi.mock("@/pages/admin/AdminUsers", page("users"));
vi.mock("@/pages/compare/ComparePage", page("compare"));
vi.mock("@/pages/contracts/ContractCardPage", page("contract"));
vi.mock("@/pages/contracts/ContractLinePage", page("contract-line"));
vi.mock("@/pages/contracts/ContractsPage", page("contracts"));
vi.mock("@/pages/families/FamiliesPage", page("families"));
vi.mock("@/pages/objects/ObjectCardPage", page("object"));
vi.mock("@/pages/objects/ObjectsPage", page("objects"));
vi.mock("@/pages/matrix/MatrixPage", page("matrix"));
vi.mock("@/pages/passport/ProjectPassportPage", page("passport"));
vi.mock("@/pages/reports/ReportsPage", () => ({
  default: () => {
    throw new Error("экран упал при отрисовке");
  },
}));
vi.mock("@/pages/review/ReviewPage", page("review"));
vi.mock("@/pages/settings/SettingsPage", page("settings"));
vi.mock("@/pages/standards/StandardsPage", page("standards"));
vi.mock("@/pages/tenders/our-price/KpFilePage", page("kp-file"));
vi.mock("@/pages/tenders/our-price/OurPriceOfferPage", page("offer"));
vi.mock("@/pages/tenders/our-price/OurPriceRoundPage", page("round"));
vi.mock("@/pages/tenders/summary/StageSummaryPage", page("summary"));
vi.mock("@/pages/tenders/TenderCardPage", page("tender"));
vi.mock("@/pages/tenders/TendersPage", page("tenders"));
vi.mock("@/pages/work-prices/WorkPricesFamilyPage", page("work-family"));
vi.mock("@/pages/work-prices/WorkPricesListPage", page("work-list"));

function open(address: string, role: "admin" | "member" | null = "admin") {
  server.use(
    http.get("/api/auth/me", () =>
      role === null ? new HttpResponse(null, { status: 401 }) : HttpResponse.json({ id: 1, email: "u@example.com", role })
    )
  );
  const router = createMemoryRouter(appRoutes, { initialEntries: [address] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
  return router;
}

const ADMIN_ADDRESSES: [string, string][] = [
  ["/families", "families"],
  ["/standards", "standards"],
  ["/settings", "settings"],
  ["/admin/users", "users"],
  ["/admin/users/new", "user-create"],
];

const ADDRESSES: [string, string][] = [
  ["/", "home"],
  ["/login", "login"],
  ["/objects", "objects"],
  ["/objects/1", "object"],
  ["/contracts", "contracts"],
  ["/contracts/1", "contract"],
  ["/contracts/1/lines/2", "contract-line"],
  ["/contracts/1/passport", "passport"],
  ["/work-prices", "work-list"],
  ["/work-prices/1", "work-family"],
  ["/tenders", "tenders"],
  ["/tenders/1", "tender"],
  ["/tenders/1/summary", "summary"],
  ["/tenders/1/rounds/2/our-price", "round"],
  ["/tenders/1/rounds/2/our-price/offers/3", "offer"],
  ["/tenders/1/rounds/2/our-price/offers/3/file", "kp-file"],
  ["/review", "review"],
  ["/matrix", "matrix"],
  ["/compare", "compare"],
  ...ADMIN_ADDRESSES,
];

describe("маршруты приложения", () => {
  it.each(ADDRESSES)("%s открывает экран %s", async (address, name) => {
    const router = open(address);
    expect(await screen.findByText(`экран ${name}`)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(address);
  });

  it("неизвестный адрес ведёт на главную", async () => {
    const router = open("/nothing/here");
    expect(await screen.findByText("экран home")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/");
  });

  it.each(["/", "/tenders/1/rounds/2/our-price/offers/3", "/admin/users", "/nothing"])(
    "без сессии %s ведёт на вход",
    async (address) => {
      const router = open(address, null);
      expect(await screen.findByText("экран login")).toBeInTheDocument();
      expect(router.state.location.pathname).toBe("/login");
    }
  );

  it.each(ADMIN_ADDRESSES)("member на %s уходит на главную", async (address) => {
    const router = open(address, "member");
    expect(await screen.findByText("экран home")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/");
  });

  it("ошибка отрисовки: «Экран не построен» с кнопкой «Обновить», а не экран роутера", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    open("/reports");
    expect(await screen.findByRole("heading", { name: "Экран не построен" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Обновить" })).toBeInTheDocument();
    expect(screen.queryByText(/Unexpected Application Error/)).not.toBeInTheDocument();
    vi.restoreAllMocks();
  });
});
