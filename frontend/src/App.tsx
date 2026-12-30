import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import { Toaster, toast } from "sonner";
import { useState } from "react";
import {
  createBrowserRouter,
  createRoutesFromElements,
  Navigate,
  Outlet,
  Route,
  RouterProvider,
} from "react-router-dom";

import { AppShell } from "@/components/layout/AppShell";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useCurrentUser } from "@/hooks/useAuth";
import HomeDashboardPage from "@/pages/home/HomeDashboardPage";
import LoginPage from "@/pages/LoginPage";
import AdminUserCreate from "@/pages/admin/AdminUserCreate";
import AdminUsers from "@/pages/admin/AdminUsers";
import ComparePage from "@/pages/compare/ComparePage";
import ContractCardPage from "@/pages/contracts/ContractCardPage";
import ContractLinePage from "@/pages/contracts/ContractLinePage";
import ContractsPage from "@/pages/contracts/ContractsPage";
import FamiliesPage from "@/pages/families/FamiliesPage";
import ObjectCardPage from "@/pages/objects/ObjectCardPage";
import ObjectsPage from "@/pages/objects/ObjectsPage";
import { SHEETS_ROUTE, WIDE_PAGE_ROUTE, WORK_PRICES_ROUTE } from "@/lib/pageWidth";
import MatrixPage from "@/pages/matrix/MatrixPage";
import ProjectPassportPage from "@/pages/passport/ProjectPassportPage";
import RouteErrorPage from "@/pages/RouteErrorPage";
import ReportsPage from "@/pages/reports/ReportsPage";
import ReviewPage from "@/pages/review/ReviewPage";
import SettingsPage from "@/pages/settings/SettingsPage";
import SheetCheckPage from "@/pages/sheets/SheetCheckPage";
import SheetEstimatePage from "@/pages/sheets/SheetEstimatePage";
import SheetsPage from "@/pages/sheets/SheetsPage";
import StandardsPage from "@/pages/standards/StandardsPage";
import KpFilePage from "@/pages/tenders/our-price/KpFilePage";
import OurPriceOfferPage from "@/pages/tenders/our-price/OurPriceOfferPage";
import OurPriceRoundPage from "@/pages/tenders/our-price/OurPriceRoundPage";
import StageSummaryPage from "@/pages/tenders/summary/StageSummaryPage";
import TenderCardPage from "@/pages/tenders/TenderCardPage";
import TendersPage from "@/pages/tenders/TendersPage";
import WorkPricesFamilyPage from "@/pages/work-prices/WorkPricesFamilyPage";
import WorkPricesListPage from "@/pages/work-prices/WorkPricesListPage";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, staleTime: 60_000, refetchOnWindowFocus: false },
    mutations: {
      onError: (error: unknown) => {
        toast.error(error instanceof Error ? error.message : "Произошла ошибка");
      },
    },
  },
});

/**
 * Layout-компонент: проверяет наличие авторизованного пользователя.
 * Пока идёт загрузка — ничего не рендерим (избегаем мигания).
 * При ошибке или отсутствии user — редирект на /login.
 */
function ProtectedLayout() {
  const { data: user, isLoading, isError } = useCurrentUser();
  if (isLoading) return null;
  if (isError || !user) return <Navigate to="/login" replace />;
  return <Outlet />;
}

/**
 * Guard для маршрутов администратора.
 * Пока идёт загрузка — ничего не рендерим. Если пользователь не admin —
 * редирект на главную (маршруты /admin/* недоступны member).
 */
export function RequireAdmin() {
  const { data: user, isLoading } = useCurrentUser();
  if (isLoading) return null;
  if (!user || user.role !== "admin") return <Navigate to="/" replace />;
  return <Outlet />;
}

/**
 * Дерево маршрутов. Data router нужен `useBlocker`; загрузчиков и действий нет — данные за React Query.
 * Корневой `errorElement` — вместо английского экрана роутера при ошибке отрисовки.
 */
// eslint-disable-next-line react-refresh/only-export-components -- дерево маршрутов проверяет тест
export const appRoutes = createRoutesFromElements(
  <Route errorElement={<RouteErrorPage />}>
    <Route path="/login" element={<LoginPage />} />
    <Route element={<ProtectedLayout />}>
      <Route element={<AppShell />}>
        <Route path="/" element={<HomeDashboardPage />} />
        {/*
          Договоры и ручной матчинг доступны и `member` (§3): он читает
          карточки, грузит сметы и разбирает очередь. Право `admin` на
          заведение карточек проверяет сервер, а экран лишь не рисует
          кнопок, которых у member нет (решение §6.2).
        */}
        {/*
          Объекты («Объект первым», спека §4.1) — чтение доступно и `member`: карточка
          и список без кнопок записи, запись — право `admin`, его проверяет сервер.
        */}
        <Route path="/objects" element={<ObjectsPage />} />
        <Route path="/objects/:objectId" element={<ObjectCardPage />} />
        <Route path="/contracts" element={<ContractsPage />} />
        <Route path="/contracts/:contractId" element={<ContractCardPage />} />
        {/* Цены работ (спека work-prices §8.1): чтение — любому вошедшему, не под `RequireAdmin`. */}
        <Route path={WORK_PRICES_ROUTE} element={<WorkPricesListPage />} />
        <Route path={`${WORK_PRICES_ROUTE}/:familyId`} element={<WorkPricesFamilyPage />} />
        {/* Проверка ведомости до рассылки (спека 2026-12-29 §7): любому вошедшему. */}
        <Route path={SHEETS_ROUTE} element={<SheetsPage />} />
        <Route path={`${SHEETS_ROUTE}/:sheetId`} element={<SheetCheckPage />} />
        <Route path={`${SHEETS_ROUTE}/:sheetId/estimate`} element={<SheetEstimatePage />} />
        {/* Строка в смете договора: ветка строки, цены считает сервер (спека 2026-12-04). */}
        <Route
          path="/contracts/:contractId/lines/:positionItemId"
          element={<ContractLinePage />}
        />
        {/*
          Тендеры (спека 2026-08-26-tenders-contour §2.13) — чтение
          доступно и `member` (§3), тем же решением §6.2, что у
          договоров: заведение и правка карточки — право `admin`,
          экран лишь не рисует кнопок, которых у member нет.
        */}
        <Route path="/tenders" element={<TendersPage />} />
        <Route path="/tenders/:tenderId" element={<TenderCardPage />} />
        {/*
          Свод по этапам (спека 2026-08-27-stage-summary-design.md
          §2.16) — не пункт меню: вход только по выбору предложений
          на решётке карточки тендера (`OfferGrid`), тем же правилом,
          что и «Сравнение договоров» (`/compare`).
        */}
        <Route path="/tenders/:tenderId/summary" element={<StageSummaryPage />} />
        {/*
          «Против нашей цены» (спека 4а §2.13) — чтение, доступно и
          `member`; вне меню: вход с карточки тендера и из ячейки КП.
        */}
        <Route
          path="/tenders/:tenderId/rounds/:roundId/our-price"
          element={<OurPriceRoundPage />}
        />
        <Route
          path="/tenders/:tenderId/rounds/:roundId/our-price/offers/:offerId"
          element={<OurPriceOfferPage />}
        />
        {/*
          Файл подрядчику (спека 4б §2.14): предпросмотр, выгрузка и отправленные
          файлы — чтение и выгрузка доступны и `member`, правка комментария в
          ячейке — только `admin` (решает сама страница).
        */}
        <Route
          path="/tenders/:tenderId/rounds/:roundId/our-price/offers/:offerId/file"
          element={<KpFilePage />}
        />
        <Route path="/review" element={<ReviewPage />} />
        {/*
          Паспорт проекта (Ф6 фазы 7) — чтение, поэтому доступен и `member` (§3):
          паспорт печатают и без прав на правку справочников.
        */}
        <Route path="/contracts/:contractId/passport" element={<ProjectPassportPage />} />
        <Route path="/matrix" element={<MatrixPage />} />
        {/*
          Сравнение договоров (спека 2026-08-17, §2.9) — чтение,
          доступно и `member`. Пункта в главном меню нет намеренно:
          вход только из списка договоров (`ContractsPage`), сравнение
          без выборки открывать не с чем.
        */}
        <Route path="/compare" element={<ComparePage />} />
        <Route path="/reports" element={<ReportsPage />} />
        <Route element={<RequireAdmin />}>
          {/*
            Семьи и контексты (спека 2026-09-22-catalog-families-design.md
            §2.10) — право `admin`, тем же входом, что и «Нормативы».
          */}
          <Route path={WIDE_PAGE_ROUTE} element={<FamiliesPage />} />
          {/* Нормативы — право `admin` по букве §3. */}
          <Route path="/standards" element={<StandardsPage />} />
          {/* Настройки печатной формы — того же рода, что классы и нормативы (§3). */}
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/admin/users" element={<AdminUsers />} />
          <Route path="/admin/users/new" element={<AdminUserCreate />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Route>
  </Route>
);

export default function App() {
  // Роутер читает адрес при создании, поэтому он заводится вместе с приложением, а не с модулем.
  const [router] = useState(() => createBrowserRouter(appRoutes));
  return (
    <ThemeProvider attribute="data-theme" defaultTheme="light" enableSystem={false} disableTransitionOnChange>
      <TooltipProvider>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
        <Toaster richColors position="top-right" />
      </QueryClientProvider>
      </TooltipProvider>
    </ThemeProvider>
  );
}
