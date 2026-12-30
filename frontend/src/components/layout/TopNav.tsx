import { Link, NavLink, useLocation } from "react-router-dom";
import {
  Home, Users, LogOut, FileText, Gavel, ListChecks, BookOpen, Layers, Building2, Coins, FileCheck2, Menu, ChevronDown,
  type LucideIcon,
} from "lucide-react";
import { Logo } from "./Logo";
import { ThemeToggle } from "./ThemeToggle";
import { cn } from "@/lib/utils";
import { isWidePagePath, SHEETS_ROUTE, WIDE_PAGE_ROUTE, WORK_PRICES_ROUTE } from "@/lib/pageWidth";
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
type NavItem = { to: string; icon: LucideIcon; label: string; end?: boolean; adminOnly?: boolean };

const MAIN_NAV: NavItem[] = [
  { to: "/",            icon: Home,       label: "Главная", end: true },
  // Объект — начало цепочки «объект → тендер → договор»: пункт виден всем.
  { to: "/objects",     icon: Building2,  label: "Объекты" },
  // Тендер предшествует договору в самом домене.
  { to: "/tenders",     icon: Gavel,      label: "Тендеры" },
  { to: "/contracts",   icon: FileText,   label: "Договоры" },
  // Цены работ по истории договоров: чтение — и `member`, и `admin`.
  { to: WORK_PRICES_ROUTE, icon: Coins,    label: "Цены работ" },
  // Ведомость тендера до рассылки: обе роли.
  { to: SHEETS_ROUTE, icon: FileCheck2,    label: "Ведомости" },
];

/** Разделы меню «Каталог и настройки»; когда роли виден один из них, он стоит прямым пунктом. */
const CATALOG_NAV: NavItem[] = [
  { to: "/review",      icon: ListChecks, label: "Ручной матчинг" },
  { to: WIDE_PAGE_ROUTE, icon: Layers,     label: "Семьи и контексты", adminOnly: true },
  { to: "/standards",   icon: BookOpen,   label: "Справочники", adminOnly: true },
  { to: "/admin/users", icon: Users,      label: "Пользователи", adminOnly: true },
];

const CATALOG_MENU_LABEL = "Каталог и настройки";

const NAV_ITEM = "rounded-sm text-base whitespace-nowrap transition-colors duration-150 nav-focus-ring";
const NAV_ITEM_ON = "bg-nav-fg/13 font-semibold text-nav-fg hover:text-nav-fg";
const NAV_ITEM_OFF = "text-nav-fg-secondary hover:bg-nav-fg/12 hover:text-nav-fg";

function isCurrent({ to, end }: NavItem, pathname: string): boolean {
  return pathname === to || (!end && pathname.startsWith(`${to}/`));
}

function SectionMenuItem({ item, pathname }: { item: NavItem; pathname: string }) {
  const current = isCurrent(item, pathname);
  const { to, icon: Icon, label } = item;
  return (
    <DropdownMenuItem
      render={<Link to={to} aria-current={current ? "page" : undefined} />}
      className={cn("gap-2 py-1.5", current ? "bg-surface-hover font-semibold text-fg" : "text-fg-secondary")}
    >
      <Icon size={14} />
      {label}
    </DropdownMenuItem>
  );
}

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
  const catalog = CATALOG_NAV.filter((item) => !item.adminOnly || user?.role === "admin");
  const hasMenu = catalog.length > 1;
  const inline = hasMenu ? MAIN_NAV : [...MAIN_NAV, ...catalog];
  const catalogCurrent = catalog.some((item) => isCurrent(item, pathname));

  return (
    <header className="sticky top-0 z-40 h-[52px] bg-nav text-nav-fg">
      <div className={cn(isWidePagePath(pathname) ? "container-wide" : "container-page", "flex h-full items-center gap-1")}>
        <Logo />
        {/* Ниже порога пункты в строку не помещаются — вместо них меню. */}
        <DropdownMenu>
          <DropdownMenuTrigger
            type="button"
            aria-label="Открыть меню разделов"
            className={cn(
              NAV_ITEM, NAV_ITEM_OFF,
              "flex h-8 items-center gap-1.5 px-2 data-popup-open:bg-nav-fg/12 data-popup-open:text-nav-fg min-[1280px]:hidden"
            )}
          >
            <Menu size={16} /> Меню
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-52">
            {[...MAIN_NAV, ...catalog].map((item) => (
              <SectionMenuItem key={item.to} item={item} pathname={pathname} />
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <nav className="hidden flex-1 items-center gap-0.5 min-[1280px]:flex">
          {inline.map(({ to, label, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) => cn(NAV_ITEM, "px-3 py-[7px]", isActive ? NAV_ITEM_ON : NAV_ITEM_OFF)}
            >
              {label}
            </NavLink>
          ))}
        </nav>
        {hasMenu && (
          <DropdownMenu>
            <DropdownMenuTrigger
              type="button"
              className={cn(
                NAV_ITEM,
                "hidden items-center gap-1 px-2.5 py-[7px] min-[1280px]:flex",
                catalogCurrent ? NAV_ITEM_ON : cn(NAV_ITEM_OFF, "data-popup-open:bg-nav-fg/12 data-popup-open:text-nav-fg")
              )}
            >
              {CATALOG_MENU_LABEL} <ChevronDown size={13} aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-52">
              {catalog.map((item) => (
                <SectionMenuItem key={item.to} item={item} pathname={pathname} />
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <div className="ml-auto flex items-center gap-2 min-[1280px]:ml-1">
          <ThemeToggle />
          <DropdownMenu>
            <DropdownMenuTrigger
              type="button"
              aria-label="Открыть меню пользователя"
              className="flex items-center rounded-full p-0.5 nav-focus-ring hover:bg-nav-fg/18 data-popup-open:bg-nav-fg/18"
            >
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-nav-avatar text-xs font-semibold text-nav-avatar-fg">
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
