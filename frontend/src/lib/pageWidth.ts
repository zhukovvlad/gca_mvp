/**
 * Разделы с широкой страницей (`container-wide`, см. `index.css`): «Семьи и
 * контексты», «Ручной матчинг», «Цены работ» (список и карточка семьи) и «Ведомости» (список и проверка). Маршруты заданы здесь один раз — шапка
 * приложения берёт по ним тот же контейнер, что и страница, чтобы края шапки и
 * содержимого совпадали.
 */
export const WIDE_PAGE_ROUTE = "/families";
export const REVIEW_PAGE_ROUTE = "/review";
export const WORK_PRICES_ROUTE = "/work-prices";
export const SHEETS_ROUTE = "/sheets";

const WIDE_PAGE_ROUTES = [WIDE_PAGE_ROUTE, REVIEW_PAGE_ROUTE, WORK_PRICES_ROUTE, SHEETS_ROUTE];

/** Экраны «Против нашей цены» — этап, КП участника и файл подрядчику: их таблицы шире обычной страницы. */
const OUR_PRICE_PATH = /^\/tenders\/\d+\/rounds\/\d+\/our-price(\/offers\/\d+(\/file)?)?\/?$/;

/** Карточка тендера и свод по этапам: столбец на этап и на участника. */
const TENDER_PATH = /^\/tenders\/\d+(\/summary)?\/?$/;

/** Путь раздела с широкой страницей: сам маршрут и его подпути, а также экраны тендера. */
export function isWidePagePath(pathname: string): boolean {
  return (
    WIDE_PAGE_ROUTES.some((route) => pathname === route || pathname.startsWith(`${route}/`)) ||
    OUR_PRICE_PATH.test(pathname) ||
    TENDER_PATH.test(pathname)
  );
}
