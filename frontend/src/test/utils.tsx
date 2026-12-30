import { createContext, useContext, useState, type ReactElement, type ReactNode } from "react";
import { render, screen, waitFor, type RenderOptions } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, MemoryRouter, Outlet, RouterProvider, type RouteObject } from "react-router-dom";
import { ThemeProvider } from "next-themes";
import { Toaster } from "sonner";
import { expect, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CURRENT_USER_QUERY_KEY } from "@/hooks/useAuth";
import type { User } from "@/types/auth";

/**
 * Перехват `saveBlob` (`services/queries.ts`, три выгрузки §7.6 и «Изменения
 * КП»). jsdom не даёт `URL.createObjectURL`, и `saveBlob` тихо ничего не
 * делает без него — этим пользуются тесты, которым нужен только факт запроса.
 * Здесь наоборот: нужно ДОКАЗАТЬ, какое имя дошло бы до диска (внешнее ревью
 * H3: имя обязано нести номер тендера, а не быть зашитой строкой), поэтому
 * оба API подставляются, а клик по временной ссылке перехватывается ДО того,
 * как jsdom пожалуется на переход по `blob:`-адресу.
 */
export function spyOnDownload() {
  const filenames: string[] = [];
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;
  const originalCreateElement = document.createElement.bind(document);
  Object.defineProperty(URL, "createObjectURL", { value: () => "blob:test", configurable: true });
  Object.defineProperty(URL, "revokeObjectURL", { value: () => {}, configurable: true });
  const createElementSpy = vi
    .spyOn(document, "createElement")
    .mockImplementation((tagName: string, options?: ElementCreationOptions) => {
      const element = originalCreateElement(tagName, options);
      if (tagName === "a") {
        (element as HTMLAnchorElement).click = () => {
          filenames.push((element as HTMLAnchorElement).download);
        };
      }
      return element;
    });
  return {
    lastFilename: () => filenames.at(-1),
    restore: () => {
      createElementSpy.mockRestore();
      Object.defineProperty(URL, "createObjectURL", { value: originalCreateObjectURL, configurable: true });
      Object.defineProperty(URL, "revokeObjectURL", { value: originalRevokeObjectURL, configurable: true });
    },
  };
}

export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: 0 },
      mutations: { retry: false },
    },
  });
}

/** Дефолтный пользователь для тестов — admin. */
export const DEFAULT_TEST_USER: User = {
  id: 1,
  email: "test@example.com",
  role: "admin",
};

interface WrapperProps {
  children: ReactNode;
  queryClient?: QueryClient;
  initialRoute?: string;
  routes?: RouteObject[];
}

const RouterExtras = createContext<ReactNode>(null);

/** Корень data router: маршруты теста и рядом то, что передано в `render`, — внутри роутера. */
function RouterRoot() {
  return (
    <>
      <Outlet />
      {useContext(RouterExtras)}
    </>
  );
}

function DataRouter({ routes, initialRoute, children }: { routes: RouteObject[]; initialRoute: string; children: ReactNode }) {
  const [router] = useState(() =>
    createMemoryRouter([{ element: <RouterRoot />, children: routes }], { initialEntries: [initialRoute] })
  );
  return (
    <RouterExtras.Provider value={children}>
      <RouterProvider router={router} />
    </RouterExtras.Provider>
  );
}

export function AllProviders({ children, queryClient, initialRoute = "/", routes }: WrapperProps) {
  const client = queryClient ?? createTestQueryClient();
  return (
    <ThemeProvider attribute="data-theme" defaultTheme="light" enableSystem={false}>
      <TooltipProvider>
        <QueryClientProvider client={client}>
          {routes === undefined ? (
            <MemoryRouter initialEntries={[initialRoute]}>{children}</MemoryRouter>
          ) : (
            <DataRouter routes={routes} initialRoute={initialRoute}>
              {children}
            </DataRouter>
          )}
          {/*
            Toaster есть и в App.tsx. В тестах он нужен потому, что тост — это
            единственный канал, которым экран сообщает об отказе сервера
            (`toastApiError`) и о частично применённом пакете Review: без него
            такие сообщения нельзя проверить, они просто не попадают в DOM.
          */}
          <Toaster />
        </QueryClientProvider>
      </TooltipProvider>
    </ThemeProvider>
  );
}

interface RenderWithProvidersOptions extends Omit<RenderOptions, "wrapper"> {
  initialRoute?: string;
  queryClient?: QueryClient;
  /**
   * Маршруты data router — для экранов с `useBlocker`, которому `MemoryRouter` не годится. `ui` тогда
   * рисуется рядом с ними внутри роутера (пробники адреса, кнопки перехода).
   */
  routes?: RouteObject[];
  /**
   * Предзаполнить кэш `currentUser`.
   * - По умолчанию: DEFAULT_TEST_USER (admin).
   * - null — кэш остаётся пустым, `useCurrentUser()` сделает запрос `/api/auth/me`.
   *   MSW-хендлер по умолчанию возвращает валидного пользователя, поэтому редиректа
   *   НЕ будет. Чтобы протестировать неавторизованный сценарий, переопределите
   *   хендлер в тесте:
   *   ```ts
   *   server.use(http.get("/api/auth/me", () => new HttpResponse(null, { status: 401 })));
   *   ```
   */
  initialUser?: User | null;
}

export function renderWithProviders(
  ui: ReactElement,
  options: RenderWithProvidersOptions = {}
) {
  const { initialRoute, routes, queryClient: qcFromOptions, initialUser = DEFAULT_TEST_USER, ...rest } = options;
  const qc = qcFromOptions ?? createTestQueryClient();

  // Предзаполняем кэш currentUser — ProtectedRoute не будет делать реальный запрос
  if (initialUser !== null) {
    qc.setQueryData(CURRENT_USER_QUERY_KEY, initialUser);
  }

  return render(ui, {
    wrapper: ({ children }) => (
      <AllProviders queryClient={qc} initialRoute={initialRoute} routes={routes}>
        {children}
      </AllProviders>
    ),
    ...rest,
  });
}

/**
 * Дождаться начального фокуса только что открытого диалога/листа/AlertDialog
 * (и поповера — у него та же роль `dialog`).
 * Base UI (`FloatingFocusManager`) переносит фокус на первый tabbable-элемент
 * не сразу, а через queueMicrotask -> requestAnimationFrame после открытия, и
 * решает, переносить ли, по тому, что было в фокусе В МОМЕНТ ОТКРЫТИЯ, а не
 * перед самим кадром. Тест, который успел кликнуть или печатать в не первое
 * поле раньше кадра, получает кражу фокуса: текст (весь или его хвост) уходит
 * в первое поле. Вызывать сразу после
 * открытия и ДО первого действия внутри диалога — иначе условие тривиально
 * истинно (фокус уже внутри из-за самого теста).
 */
export async function waitForDialogFocus(role: "dialog" | "alertdialog" = "dialog") {
  await waitFor(() => {
    expect(screen.getByRole(role).contains(document.activeElement)).toBe(true);
  });
}

/**
 * Поля multipart-запроса. `request.formData()` под jsdom падает (`File` не тот, который признаёт undici
 * внутри msw), поэтому тело читается текстом; у файла остаётся только имя.
 */
export async function readMultipart(request: Request): Promise<FormData> {
  const body = await request.text();
  const form = new FormData();
  const part = /Content-Disposition: form-data; name="([^"]*)"(?:; filename="([^"]*)")?\r\n(?:[^\r\n]+\r\n)*\r\n([\s\S]*?)\r\n--/g;
  for (const [, name, filename, value] of body.matchAll(part)) {
    form.append(name, filename === undefined ? value : new File([value], filename));
  }
  return form;
}
