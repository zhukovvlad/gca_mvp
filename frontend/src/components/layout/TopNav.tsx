import { Link, NavLink, useLocation } from "react-router-dom";
import {
  Home, Users, LogOut, Search, Bell, FileText, Gavel, ListChecks, BookOpen, Layers, Building2, Coins, Menu,
  type LucideIcon,
} from "lucide-react";
import { Logo } from "./Logo";
import { ThemeToggle } from "./ThemeToggle";
import { cn } from "@/lib/utils";
import { isWidePagePath, WIDE_PAGE_ROUTE, WORK_PRICES_ROUTE } from "@/lib/pageWidth";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useCurrentUser, useLogout } from "@/hooks/useAuth";

// Матрица, отчёты и настройки НЕ попадают в навигацию (Ф6 фазы 7, задача 11):
// маршруты, компоненты экранов и backend-эндпоинты живы — вернутся drill-down'ом
// из статьи паспорта проекта, а не отдельными пунктами верхнего меню. Паспорт
// объекта в навигацию не попадает по той же причине, что и раньше: он строится
// ПО ДОГОВОРУ, и пункт меню без выбранного договора вёл бы в никуда — вход в
// паспорт остаётся из карточки договора.
const NAV: { to: string; icon: LucideIcon; label: string; end?: boolean; adminOnly?: boolean }[] = [
  { to: "/",            icon: Home,       label: "Главная", end: true },
  // Объект — начало цепочки «объект → тендер → договор»: пункт виден всем.
  { to: "/objects",     icon: Building2,  label: "Объекты" },
  { to: "/contracts",   icon: FileText,   label: "Договоры" },
  // Цены работ по истории договоров (спека work-prices §8.1): чтение — и `member`, и `admin`.
  { to: WORK_PRICES_ROUTE, icon: Coins,    label: "Цены работ" },
  // Тендер предшествует договору в самом домене (спека контура §2.13) —
  // отсюда порядок пункта: сразу после «Договоры», перед «Ручной матчинг».
  { to: "/tenders",     icon: Gavel,      label: "Тендеры" },
  { to: "/review",      icon: ListChecks, label: "Ручной матчинг" },
  // Семьи и контексты (спека 2026-09-22-catalog-families-design.md §2.10) —
  // право `admin`, тем же решением, что у «Справочники» ниже.
  { to: WIDE_PAGE_ROUTE, icon: Layers,     label: "Семьи",   adminOnly: true },
  { to: "/standards",   icon: BookOpen,   label: "Справочники", adminOnly: true },
  { to: "/admin/users", icon: Users,      label: "Пользователи", adminOnly: true },
];

function getInitials(email: string): string {
  const local = (email.split("@")[0] ?? "").trim();
  const parts = local.split(/[._-]/).filter(Boolean);
  const letters =
    parts.length >= 2
      ? `${parts[0].charAt(0)}${parts[1].charAt(0)}`
      : local.replace(/[._-]/g, "").slice(0, 2);
  return (letters || "??").toUpperCase();
}

export function TopNav() {
  const { data: user } = useCurrentUser();
  const logout = useLogout();
  const { pathname } = useLocation();

  const initials = user ? getInitials(user.email) : "…";
  const navItems = NAV.filter((item) => !item.adminOnly || user?.role === "admin");

  return (
    <header className="sticky top-0 z-40 h-14 border-b border-border-subtle bg-surface/95 backdrop-blur">
      <div className={cn(isWidePagePath(pathname) ? "container-wide" : "container-page", "flex h-full items-center gap-3")}>
        <Logo />
        {/* Ниже порога девять пунктов admin в строку не помещаются — вместо них меню. */}
        <DropdownMenu>
          <DropdownMenuTrigger
            type="button"
            aria-label="Открыть меню разделов"
            className="flex h-8 items-center gap-1.5 rounded-md px-2 text-sm font-medium text-fg-secondary hover:bg-surface-hover hover:text-fg focus-ring min-[1280px]:hidden"
          >
            <Menu size={16} /> Меню
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-52">
            {navItems.map(({ to, icon: Icon, label, end }) => {
              const current = pathname === to || (!end && pathname.startsWith(`${to}/`));
              return (
                <DropdownMenuItem
                  key={to}
                  render={<Link to={to} aria-current={current ? "page" : undefined} />}
                  className={cn(
                    "gap-2 py-1.5",
                    current ? "bg-surface-hover font-semibold text-fg" : "text-fg-secondary"
                  )}
                >
                  <Icon size={14} />
                  {label}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
        <nav className="hidden flex-1 items-center gap-0.5 min-[1280px]:flex">
          {navItems.map(({ to, icon: Icon, label, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                cn(
                  "flex items-center gap-1 rounded-md px-1.5 py-1.5 text-sm font-medium transition-colors duration-150",
                  isActive
                    ? "bg-surface-hover text-fg"
                    : "text-fg-secondary hover:bg-surface-hover hover:text-fg"
                )
              }
            >
              <Icon size={14} />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <button type="button" aria-label="Поиск" disabled className="hidden h-8 w-8 items-center justify-center rounded-md text-fg-tertiary opacity-40 min-[1280px]:flex">
            <Search size={16} />
          </button>
          <button type="button" aria-label="Уведомления" disabled className="hidden h-8 w-8 items-center justify-center rounded-md text-fg-tertiary opacity-40 min-[1280px]:flex">
            <Bell size={16} />
          </button>
          <ThemeToggle />
          <DropdownMenu>
            <DropdownMenuTrigger
              type="button"
              aria-label="Открыть меню пользователя"
              className="flex items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-surface-hover"
            >
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-accent/20 text-xs font-semibold text-accent-text">
                {initials}
              </span>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-48">
              {user && (
                <>
                  <div className="px-2 py-1.5">
                    <p className="text-sm font-medium text-fg truncate">{user.email}</p>
                    <p className="text-xs text-fg-secondary truncate">{user.role}</p>
                  </div>
                  <DropdownMenuSeparator />
                </>
              )}
              <DropdownMenuItem
                className="flex items-center gap-2 text-fg-secondary"
                onClick={() => logout.mutate()}
                disabled={logout.isPending}
              >
                <LogOut size={14} /> Выйти
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </header>
  );
}
