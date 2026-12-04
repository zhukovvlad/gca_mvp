# План: «Строка в смете договора»

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Спека:** [`docs/superpowers/specs/2026-12-04-contract-estimate-line-design.md`](../specs/2026-12-04-contract-estimate-line-design.md)
**Дизайн:** [`docs/superpowers/design/2026-12-04-contract-estimate-line.md`](../design/2026-12-04-contract-estimate-line.md), макет рядом
**Ветка:** `feat/contract-estimate-page`, черновой PR #123

**Goal:** от аналога в панели строки КП и от подозрительной строки — страница с веткой строки в смете
договора, где в положении панели цена строки равна цене аналога, а «Своя ставка» + «Номинал» дают цены
файла.

**Architecture:** новый модуль чтения `crud/contract_line.py` и маршрут `GET
/api/v1/contracts/{contract_id}/lines/{position_item_id}` считают ветку и цены теми же функциями, что
панель (`gross_to_net` → `adjust_amount` → `net_to_gross`, план `plan_history_inflation`). Фронт: общий
`VatModeControls` (вынос из сравнения), страница `ContractLinePage` с `InflationControls`, ссылки из
панели и подозрительных строк, параметр `line` экрана участника.

**Tech Stack:** FastAPI, SQLAlchemy 2.0, PostgreSQL, pytest; React, TanStack Query, shadcn/ui, MSW, Vitest.

## Global Constraints

- Деньги — `Decimal`, только функции `money/vat.py`, `money/inflation.py`, `services/our_price_money.py`;
  своих формул нет (спека §2.4). Цены за единицу не округляются; суммы — `quantize_money`, кроме `own`
  без ряда — там значения файла без арифметики и без округления.
- Инвариант: в положении панели `unit_total` найденной строки `==` `price.shown` (`single` по ставке
  КП) / `price.net` (`net`) аналога в ответе панели — без допуска.
- Схема и миграции не меняются; всё — чтение. Права — любой вошедший (роутер договоров подключён с
  `get_current_user`, `main.py:224`).
- Проверки входа и тексты отказов `vat_mode`/`single_rate`/месяца — одна функция на сравнение и
  страницу; поведение сравнения не меняется ни в одном ответе.
- Раскладка не прыгает: состав DOM от переключений не меняется (спека §3.3); замер — приёмка (§8 спеки).
- Только shadcn/ui-компоненты проекта; блок НДС — вынесенный из `ComparePage` без изменения разметки.
- Репозиторий публичный: в тестах, фикстурах и снимках в гите — только вымышленные данные; номера
  договоров стенда в гит не попадают (devlog — буквы А/Б/В).
- Тестовая база: `TEST_DATABASE_URL="postgresql+psycopg://postgres@localhost:5459/gca_test"`; pytest —
  с `-n 0`. Стенд `gca_dev` — только чтение; обработчик очереди не возобновлять.
- Фронтовые тесты — из `C:\…` с заглавной буквой диска.
- Исполнители — Sonnet 5.5 с рассуждением; модель указывается в каждом вызове. Исполнитель гоняет только
  наборы из «Проверки» своей задачи; полный бэкенд и `just ci` локально не запускаются — их гоняет
  GitHub Actions.
- Ускоренный режим проверок (решения пользователя 28.10 и 10.11.2026). Отдельное ревью — у задач 2
  (денежный инвариант) и 3 (адрес и кадр прошлого ответа): общий агент Opus с узким брифом. Задачи 1 и
  4 — приёмка оркестратором: тесты, `tsc`, `eslint`, `ruff`. Снятия — раздел «Снятия», делает
  оркестратор лично в копии дерева. Итоговое ревью — Codex.

## Review Focus

1. Рядом с найденной строка с `unit_cost_total = NULL` и строка с файловым `0.00` (раздел с
   подзаголовочными строками без цен): `NULL` — `null` в ответе и «—» на странице; ноль — число `0.00`
   в ответе и «0,00» на странице, без пояснения причины (страница показывает документ, а правило «ноль —
   цены нет» относится к отбору аналогов); ни то ни другое не роняет ответ — задачи 1, 3.
2. Ставка КП с дробной частью (`"16.50"` из `participant.vat_rate`) в ссылке: сервер разбирает её
   `Decimal`, `single_rate` ответа и подпись цен — «16.5 %», инвариант держится — задачи 2, 4.
3. Строка — единственная в разделе и раздел — корень сметы (`path` из одного раздела): таблица из
   строки раздела и одной записи, подсветка на месте — задачи 1, 3.
4. Строка лежит в корне предложения без раздела (`chapter_item_id IS NULL`): `path` пуст, `rows` —
   записи корня её предложения, других предложений сметы нет — задача 1.
5. Ряд выбран, у сметы ДС нет даты подготовки: ответ номинальный, `inflation_refusal.code ==
   "amendment_date_missing"`, «Ряд индексов» остаётся выбранным, причина — в подписи цен — задачи 2, 3.

## Структура файлов

- Задача 1 (ветка, отказы, маршрут): `backend/crud/contract_line.py` (новый),
  `backend/crud/comparison.py` (вынос проверок), `backend/routers/contracts.py`; тесты
  `backend/tests/contract_line_helpers.py`, `backend/tests/integration/test_contract_line_branch.py`
  (новые).
- Задача 2 (цены, инфляция, полоса): `backend/crud/contract_line.py`, `backend/routers/contracts.py`;
  тест `backend/tests/integration/test_contract_line_prices.py` (новый).
- Задача 3 (страница): `frontend/src/components/vat/VatModeControls.tsx` (новый),
  `frontend/src/pages/compare/ComparePage.tsx`, `frontend/src/types/domain.ts`,
  `frontend/src/services/queries.ts`, `frontend/src/services/queryKeys.ts`, `frontend/src/test/fixtures.ts`,
  `frontend/src/test/handlers.ts`, `frontend/src/pages/contracts/contractLineCopy.ts` (новый),
  `frontend/src/pages/contracts/ContractLinePage.tsx` (новый), `frontend/src/App.tsx`; тесты
  `ContractLinePage.test.tsx`, `contractLineCopy.test.ts` (новые).
- Задача 4 (входы и возврат): `frontend/src/pages/tenders/our-price/ourPriceScreen.ts`, `LineWhere.tsx`,
  `AnalogsTable.tsx`, `ExcludedAnalogs.tsx`, `LineSheet.tsx`, `OurPriceOfferPage.tsx`,
  `OfferArticlesTable.tsx`, `frontend/src/pages/contracts/SuspectItem.tsx`; тесты — их файлы и
  `ourPriceScreen.test.ts` (новый).
- Финал (оркестратор): `docs/reference/` (экран), devlog, приёмка в браузере (вне гита).

## Решения плана, которых нет в спеке

- **Вынос проверок сравнения** — `validate_display_params(vat_mode: str, single_rate: Decimal | None,
  inflation_series_id: int | None, target_month: YearMonth | None) -> None` в `crud/comparison.py`;
  тело — проверки `build_comparison` (`:2376–2420`) без изменения текстов; `build_comparison` зовёт её
  первой строкой.
- **Порядок разрешения** (спека §2.2): договор → `kp_line` (запоминается, отказ откладывается) →
  строка договора (её отказ несёт `return_to`, если строка КП разрешилась) → отложенный
  `kp_line_not_found`. Коды — константы модуля: `LINE_NOT_FOUND`, `LINE_NOT_IN_CONTRACT`,
  `LINE_IS_CHAPTER`, `KP_LINE_NOT_FOUND`.
- **Код отказа ряда без кода** (`DomainError(404, …)` планировщика) в `inflation_refusal` —
  `"inflation_series_not_found"`; остальные — `err.code` как есть.
- **Нетто строки КП** для `origin.price` — `gross_to_net(unit_cost_total, base)` по базе
  `kp_vat_bases(db, [estimate_id])` (`crud/our_price_load.py:1284`) — то же, что `_net`
  (`services/our_price.py:621`) экрана участника; `NULL`, не конечное или неизвестная база — `null`.
- **Корень без раздела** (Review Focus 4): `rows` — записи того же `proposal_id` с `chapter_item_id IS
  NULL`.
- **`LineWhere`** получает `openHref?: string`: ссылка «Открыть в смете» — в строке подписи «в смете
  договора»; при пустом `chapter_path` и заданной ссылке блок рисует подпись со ссылкой без списка
  (иначе аналог без пути остался бы без входа).
- **Ссылка из панели** — `contractLineHref(input: {contractId: number; analogId: number; kpLineId:
  number; vat: VatView; vatRate: Decimal | null; seriesId: number | null}): string` в
  `ourPriceScreen.ts`. `AnalogsTable` и `ExcludedAnalogs` получают `openHref?: (contractId: number,
  analogId: number) => string`; `LineSheet` строит её из своих `positionItemId`, `vat`, `vatRate`,
  `seriesId` и передаёт во все три места (`:409`, `:743`, `:758`).
- **Открытая строка экрана участника живёт в адресе** (`line`), а не в `useState`: `openLine =
  parseId(searchParams.get("line"))`, `setOpenLine` пишет и снимает параметр (`replace`). Сброс при смене
  участника — даром: `offerHref` строится из `switches`, где `line` нет.
- **`articleKey`** переезжает из `OfferArticlesTable.tsx` в `ourPriceScreen.ts` экспортом (правило
  `react-refresh/only-export-components`); таблица импортирует его.
- **Возврат к панели** — `panelHref(returnTo: {tender_id: number; round_id: number; offer_id: number;
  kp_line_id: number}, panelVat: "shown" | "net" | null, panelInflation: number | null): string` в
  `contractLineCopy.ts` — одна функция для полосы и для ошибки `line_not_found`.
- **Удержание цифр** — `useContractLine` с `placeholderData: (previous, previousQuery) =>` прошлый ответ,
  только если у него тот же `contractId` и `positionItemId` (образец `services/queries.ts:3152`).
  Эффекты записи `target_month`, `single_rate`, `vat_mode` в адрес молчат при `isPlaceholderData`.

## Задачи

Числа тестов сняты 04.12.2026 на `760bd2a` (`pytest --collect-only -q`, `vitest list`). «Файла нет» —
файл создаётся задачей.

### Task 1: ветка строки, отказы, маршрут

**Files**
- Create: `backend/crud/contract_line.py`, `backend/tests/contract_line_helpers.py`,
  `backend/tests/integration/test_contract_line_branch.py`
- Edit: `backend/crud/comparison.py:2344-2420` (`validate_display_params`), `backend/routers/contracts.py:186`

**Interfaces**
- Производит:

```python
LINE_NOT_FOUND = "line_not_found"
LINE_NOT_IN_CONTRACT = "line_not_in_contract"
LINE_IS_CHAPTER = "line_is_chapter"
KP_LINE_NOT_FOUND = "kp_line_not_found"

def validate_display_params(vat_mode: str, single_rate: Decimal | None,
                            inflation_series_id: int | None, target_month: YearMonth | None) -> None

def build_contract_line(db: Session, contract_id: int, position_item_id: int, *,
                        vat_mode: str = "own", single_rate: Decimal | None = None,
                        inflation_series_id: int | None = None, target_month: YearMonth | None = None,
                        kp_line_id: int | None = None) -> dict
```

  Маршрут `GET /api/v1/contracts/{contract_id}/lines/{position_item_id}`, параметры — спека §2.1
  (`kp_line` → `kp_line_id`). Задача 1 отдаёт ключи `contract`, `estimate`, `line_id`, `path`, `rows`
  (значения — режим `own` без ряда), `origin` без `price`, `kp_rate`, `target_month`; параметры НДС и
  ряда разбирает и проверяет, но считает их задача 2.
- Помощник сцены — `tests/contract_line_helpers.py::branch_scene(db, factories) -> BranchScene`
  (`@dataclass`: договор, базовая смета и смета ДС, разделы «5» → «5.2», записи раздела с ключами
  `"9"` и `"10"` (вставка «10» первой), подраздел внутри «5.2», соседний раздел «5.3» с записью, строка
  без базы НДС); вымышленные данные.

**Имена**
- Заводит: `validate_display_params`, `build_contract_line`, четыре константы кодов, `branch_scene`,
  `BranchScene`, маршрут.
- Существуют (проверено `grep` 04.12.2026): `build_comparison` — `crud/comparison.py:2344`;
  `parse_target_month_param` — `:2052`; `VAT_MODE_OWN/SINGLE/NET` — `:142–144`; `latest_estimates` —
  `crud/analytics.py:114`; `estimate_total_including_vat` — `crud/estimate_totals.py:25`;
  `estimate_declared_vat_rate` — `:82`; `DomainError` — `crud/common.py:26`; `raise_domain_error` —
  `routers/domain_errors.py:38`; `_raise` — `routers/contracts.py:37`; `decimal_json` —
  `responses.py:94`; `get_contract_dict` (отказ 404) — `crud/contracts.py:410`; модели `PositionItem`
  (`:1196`), `Proposal` (`:928`), `Lot` (`:902`), `Estimate` (`:804`), `Offer` (`:611`), `TenderRound`
  (`:561`), `Tender.tender_number` (`:533`), `Contract` (`:427`) — `models.py`; порядок
  `length(position_key_in_proposal), position_key_in_proposal` — `crud/project_passport.py:337`;
  фикстуры `factories`, `db_session`, `client` — `tests/conftest.py`, `tests/integration/conftest.py`.

Основание утверждений: спека §2.1–§2.3, §3.5; критерии 3, 4, 5, 8, 9; Review Focus 1, 3, 4.

**Утверждения**
- Критерий 3: строка раздела «5.2» — `path` = [«5», «5.2»] сверху вниз; `rows` — все записи «5.2» и
  подраздел `kind == "chapter"` с суммой; записей «5.3» и записей самого «5» в ответе нет; ровно одна
  запись `is_target`.
- Критерий 8: в «5.2» запись «9» идёт раньше «10», хотя «10» вставлена первой (`id` меньше).
- Критерий 4: `quantity` — `suggested_quantity`, у записи без него — `quantity`.
- Review Focus 1: запись с `unit_cost_total = NULL` — `unit_total is None`; запись с файловым `0.00` —
  `unit_total == Decimal("0.00")` и `str` = `"0.00"` (не `None`); ответ 200.
- Review Focus 3: единственная запись корневого раздела — `path` из одного элемента, `rows` из одной
  записи с `is_target`.
- Review Focus 4: строка с `chapter_item_id IS NULL` — `path == []`, `rows` — записи корня её
  предложения; записи второго предложения той же сметы в ответ не попадают.
- `own` без ряда: каждое число `rows` и `path` посимвольно равно колонке файла (`str(Decimal)`).
- Критерий 9: строка базовой сметы договора с ДС — `estimate.latest is False`,
  `estimate.latest_estimate.amendment_no == 1`; строка ДС — `latest is True`, `latest_estimate is None`.
- Плашка: `estimate.total_with_vat` = `estimate_total_including_vat`; `estimate.vat_rate` =
  поправка базы, если задана, иначе единогласная ставка.
- Критерий 5: договора нет — 404, `detail` строкой; строки нет — 404 `line_not_found`; строка чужого
  договора и строка сметы КП — 404 `line_not_in_contract`; раздел — 404 `line_is_chapter`;
  `kp_line` на несуществующую строку и на строку сметы договора — 404 `kp_line_not_found`.
- Критерий 5, `return_to`: строки нет при живой `kp_line` — `detail.return_to == {tender_id,
  round_id, offer_id, kp_line_id}` её тендера; без `kp_line` — ключа нет; пропали обе — `line_not_found`
  без `return_to`.
- 400: `vat_mode=x`, `single_rate=101`, `target_month` без ряда — те же тексты, что у сравнения.
- Число запросов к БД не зависит от размера сметы: ответ по строке сметы из 3 и из 40 разделов —
  одинаковое число операторов (`count_statements`).
- Сравнение не изменилось: `test_comparison_api.py`, `test_comparison_inflation.py` зелёные без правок.

**Проверка**
- В итерациях: `cd backend && uv run pytest -n 0 tests/integration/test_contract_line_branch.py tests/integration/test_comparison_api.py tests/integration/test_comparison_inflation.py tests/integration/test_contracts_api.py`.
  ДО: новый — файла нет; 31 + 58 + 54. ПОСЛЕ: новый — не меньше 16, прочие — ровно прежнее число,
  зелёные.
- Один раз в конце: `uv run ruff check .`

- [ ] Тесты (красные) → вынос проверок, модуль, маршрут → зелёные → коммит.

### Task 2: цены, инфляция, полоса «откуда пришли»

**Files**
- Create: `backend/tests/integration/test_contract_line_prices.py`
- Edit: `backend/crud/contract_line.py`

**Interfaces**
- Потребляет: задачу 1 (`build_contract_line`, `branch_scene`); сцены панели —
  `Stage`, `_history`, `_put`, `_panel` из `tests/integration/test_our_price_offer_api.py` и
  `tests/integration/test_our_price_round_api.py`.
- Производит: ключи `prices` (`vat_mode`, `single_rate`, `base_rate`, `rate_options`, `own_only`),
  `inflation` (`series_id`, `series_name`, `target_month`, `factor`), `inflation_refusal` (`code`,
  `detail`), `origin.price`, `origin.kp_rate`, `origin.target_month`; все режимы таблицы спеки §2.4.

**Имена**
- Заводит: ключи ответа выше; код `"inflation_series_not_found"`.
- Существуют (проверено `grep` 04.12.2026): `gross_to_net` — `money/vat.py:74`; `net_to_gross` — `:80`;
  `quantize_money` — `:149`; `adjust_amount` — `money/inflation.py:173`; `current_period` — `:194`;
  шов `_now_in` — `money/inflation.py:184` (подмена — образец `test_comparison_inflation.py:702`);
  `plan_history_inflation` — `crud/our_price_inflation.py:48`; `round_target_month` — `:32`;
  `kp_vat_bases` — `crud/our_price_load.py:1284`; `money_pair` — `services/our_price_money.py:180`;
  `Stage`, `FULL_YEARS`, `SERIES_NAME` — `tests/integration/test_our_price_round_api.py`; `_panel` —
  `tests/integration/test_our_price_offer_api.py:134`.

Основание утверждений: спека §2.4, §2.5; критерии 1, 2, 11, 13, 14; Review Focus 2, 5.

**Утверждения**
- Критерий 1 (главный): сцена панели — аналог из договора с базой 20 %, КП участника 22 % (база КП
  известна). Для каждого сочетания ответ панели для строки КП и `build_contract_line` по `analog_id` с
  `kp_line` дают `rows[is_target].unit_total == price.shown` (`single`, `single_rate` = ставка КП —
  панель с `vat=shown`) и `== price.net` (`net` — панель с `vat=net`): «Номинал»; «Привести» тем же
  рядом (месяц не передаётся — берётся этап); аналог из сметы ДС с датой подготовки. Сравнение
  `Decimal` через `==`.
- КП без базы НДС: панель аналогов не строит (`unknown_vat_base`, `analogs == []` — расчёт панели не
  меняется); прямой запрос страницы с `kp_line` этой КП и известной строкой договора — 200, `net`
  считается по базе договора, `origin.kp_rate is None`, `origin.price is None`.
- Review Focus 2: ставка КП `16.50` — `single_rate="16.50"` в запросе, инвариант держится,
  `prices.single_rate == Decimal("16.50")`.
- Критерий 2: `own` без ряда при КП 22 % и базе 20 % — все числа равны файлу посимвольно. Среди
  значений сцены есть хотя бы одно, у которого круговой пересчёт меняет запись (`100.00` при 20 %:
  `str(net_to_gross(gross_to_net(x, b), b)) != "100.00"`), — тест проверяет это условие о сцене сам,
  иначе снятие «`own` через круговой пересчёт» осталось бы зелёным (`120.00` при 20 % пересчёт не
  меняет).
- `own` с рядом — `unit_total == adjust_amount(x, k)` без округления; `total ==
  quantize_money(adjust_amount(x, k))`; `k == inflation.factor`.
- `single` и `net`: суммы `total` записей и `path` — округлены до копеек; цены за единицу — нет
  (`unit_total` равен `net_to_gross(gross_to_net(x, b), r)` посимвольно).
- `single` без `single_rate`: с `kp_line` — ставка КП; без — база строки; `prices.single_rate` —
  действующая; `rate_options` — по возрастанию, без повторов, из базы, ставки КП и запрошенной.
- Критерий 11: строка без базы — `own_only is True`, `base_rate is None`; запрос `single` и `net` —
  `prices.vat_mode == "own"` и числа файла.
- Критерий 14: с `kp_line` без `target_month` — `inflation.target_month` = месяц `held_on` этапа; у
  этапа без `held_on` и дат КП — текущий период; без `kp_line` — текущий период при подмене `_now_in`
  (граница месяца).
- Критерий 13 и Review Focus 5: ДС без даты подготовки при выбранном ряде — 200, `inflation is None`,
  `inflation_refusal.code == "amendment_date_missing"`, числа номинальные; ряд без нужных лет —
  `"missing_inflation_years"`; несуществующий ряд — `"inflation_series_not_found"`.
- `origin.price`: `own` — `net_to_gross(n, ставка КП)`, `single 20` — `net_to_gross(n, 20)`, `net` — `n`,
  где `n = gross_to_net(unit_cost_total КП, база КП)`; от ряда не зависит; КП без базы — `null`.
- `origin.kp_rate` = `participant.vat_rate` ответа экрана участника той же строки.

**Проверка**
- В итерациях: `cd backend && uv run pytest -n 0 tests/integration/test_contract_line_prices.py tests/integration/test_contract_line_branch.py`.
  ДО: новый — файла нет; задача 1 — её число. ПОСЛЕ: новый — не меньше 18, прежний — не меньше,
  зелёные.
- Один раз в конце: `uv run pytest -n 0 tests/integration/test_our_price_offer_api.py` (149, зелёные без
  правок); `uv run ruff check .`

- [ ] Тесты (красные) → режимы, инфляция, полоса → зелёные → коммит.

### Task 3: страница и общий блок НДС

**Files**
- Create: `frontend/src/components/vat/VatModeControls.tsx`, `frontend/src/pages/contracts/contractLineCopy.ts`
  (+ `.test.ts`), `frontend/src/pages/contracts/ContractLinePage.tsx` (+ `.test.tsx`)
- Edit: `frontend/src/pages/compare/ComparePage.tsx:1080-1135`, `frontend/src/types/domain.ts`,
  `frontend/src/services/queries.ts`, `frontend/src/services/queryKeys.ts:66`, `frontend/src/test/fixtures.ts`,
  `frontend/src/test/handlers.ts`, `frontend/src/App.tsx:92`

**Interfaces**
- Потребляет: ответ задач 1–2.
- Производит:

```ts
interface VatModeControlsProps {
  vatMode: ComparisonVatMode; singleRate: string | null; rateOptions: Decimal[];
  ownOnly?: boolean; ownOnlyHint?: string;
  onVatMode: (mode: ComparisonVatMode) => void; onSingleRate: (rate: string) => void;
}
export function VatModeControls(props: VatModeControlsProps): JSX.Element

interface ContractLine { contract; estimate; line_id: number; path: ContractLineChapterRow[];
  rows: Array<ContractLineChapterRow | ContractLineItemRow>; prices; inflation; inflation_refusal; origin }
interface ContractLineParams { vat_mode?; single_rate?; inflation_series_id?; target_month?; kp_line? }
export function useContractLine(contractId: number, positionItemId: number, params: ContractLineParams)
qk.contracts.line(contractId: number, positionItemId: number, params: ContractLineParams)

export function panelHref(returnTo: ReturnTo, panelVat: "shown" | "net" | null,
                          panelInflation: number | null): string
export function pricesCaption(prices: ContractLine["prices"], inflation: ContractLine["inflation"],
                              refusal: ContractLine["inflation_refusal"], seriesName: string | undefined,
                              isKpRate: boolean): string
```

  Маршрут `/contracts/:contractId/lines/:positionItemId` → `ContractLinePage`.

**Имена**
- Заводит: `VatModeControls`, `ContractLine` и вложенные типы, `ContractLineParams`, `ReturnTo`,
  `useContractLine`, `qk.contracts.line`, `panelHref`, `pricesCaption`, тексты спеки §5,
  `ContractLinePage`, фикстура `sampleContractLine`, обработчик MSW маршрута.
- Существуют (проверено `grep` 04.12.2026): `ComparisonVatMode` — `types/domain.ts:1922`;
  `VAT_MODE_LABELS` — `pages/compare/labels.ts`; `SEGMENTED_GROUP_CLASS`, `CONTROL_LABEL_CLASS`,
  `CONTROL_CELL_CLASS`, `CONTROLS_ROW_CLASS` — `components/ui-domain/controlStyles.ts:29–43`;
  `InflationControls` — `components/inflation/InflationControls.tsx`; `useInflationSeries` —
  `services/queries.ts:1387`; `apiErrorCode`, `apiErrorContext` — `services/queries.ts:182`, `:190`;
  `qk.contracts` — `services/queryKeys.ts:66`; `formatSharePercent` — `lib/format.ts:174`;
  `Breadcrumbs` — `components/ui-domain/Breadcrumbs.tsx:14`; `RecalcOverlay` —
  `pages/tenders/our-price/RecalcOverlay.tsx:13`; поведение ряда сравнения — `selectSeries`,
  `toggleInflation`, `updateTargetMonth` (`ComparePage.tsx:750–806`).

Основание утверждений: спека §3, §5; критерии 6 (DOM), 11, 12, 13, 15, 16; Review Focus 1, 3, 5.

**Утверждения**
- Критерий 15: `ComparePage.test.tsx` — 80, зелёные без правки файла (`git diff` по нему пуст).
- Порядок блоков страницы: крошки и заголовок → плашка → полоса (при `kp_line`) → блок управления →
  подпись цен → таблица; номер договора в крошках — ссылка на `/contracts/{id}`.
- Критерий 6 (DOM): во всех положениях (`own`/`single`/`net` × «Номинал»/«Привести», с полосой и без)
  в DOM присутствуют группа «НДС», «Единая ставка», «Номинал/Привести», «Ряд индексов», «В ценах»,
  подпись цен, пояснение полосы (при `kp_line`), место пометки «Смета не последняя».
- Доступность: «Единая ставка» `disabled`, пока режим не `single`; «Ряд индексов» доступен всегда;
  «Привести» и «В ценах» `disabled` без выбранного ряда.
- Критерий 12: без ряда в адресе — выбор ряда не меняет адрес и цифры; «Привести» — запрос с
  `inflation_series_id`, затем `target_month` из ответа записан в адрес; сброс ряда — оба параметра
  сняты.
- Критерий 16: при смене адреса прошлый ответ (другой `target_month`) показан под серым слоем, а
  в адрес не записан — адрес держит новое значение, пока не пришёл ответ на него.
- Разрешённые `single_rate` и `vat_mode` (`own_only`) записаны в адрес тем же правилом.
- Критерий 11: `own_only` — «Единая» и «Без НДС» `disabled`, пояснение в `title`.
- Критерий 13 и Review Focus 5: `inflation_refusal` — подпись цен «Цены без приведения: {detail}»,
  ряд в селекторе остаётся выбранным, состав DOM тот же.
- Полоса: цена КП, «№ {tender_number} «{title}»», этап; пояснение «Цены на странице — в том же виде,
  что в панели.» при совпадении с `panel_vat`/`panel_inflation` и `origin.target_month`, иначе «В
  панели цены: …»; «Вернуться к панели» — `panelHref`.
- Ошибки (критерий 5, фронт): первое открытие с ответом 404 `line_not_found` и `return_to` — текст
  §3.5 спеки и рабочая «Вернуться к панели» (адрес с `line`, `vat=shown`, `inflation` из `panel_*`),
  без прежнего ответа в кэше; без `return_to` — только ссылка на карточку; `kp_line_not_found` —
  «Открыть без панели» на адрес без `kp_line` и `panel_*`.
- Review Focus 1: `null` в ячейке — «—», `"0.00"` — «0,00»; Review Focus 3: таблица из одной записи с
  подсветкой.
- `pricesCaption`: «Цены как в файле договора: с НДС 20 %, без приведения» (`own`, без ряда); «Цены с
  НДС 22 % (ставка КП), приведены к августу 2025 по ряду «…»»; «Цены без НДС, без приведения»;
  дробная ставка — «16.5 %».
- `panelHref`: `vat=shown` только при `panelVat == "shown"`, `inflation` только при ряде, `line` всегда.

**Проверка**
- В итерациях (из `C:\…\frontend`): `npx vitest run src/pages/contracts/ContractLinePage.test.tsx src/pages/contracts/contractLineCopy.test.ts src/pages/compare/ComparePage.test.tsx src/components/inflation`.
  ДО: новые — файлов нет; 80 + 21. ПОСЛЕ: новые — не меньше 22 и 8, прочие — ровно прежнее, зелёные.
- Один раз в конце: `npx tsc --noEmit -p tsconfig.app.json`, `npx eslint src`.

- [ ] Тесты (красные) → вынос блока НДС, типы, запрос, копирайт, страница, маршрут → зелёные → коммит.

### Task 4: входы и возврат

**Files**
- Create: `frontend/src/pages/tenders/our-price/ourPriceScreen.test.ts`
- Edit: `frontend/src/pages/tenders/our-price/ourPriceScreen.ts`, `LineWhere.tsx:6-65`,
  `AnalogsTable.tsx:423`, `ExcludedAnalogs.tsx:105`, `LineSheet.tsx:409,743,758`,
  `OurPriceOfferPage.tsx:79-86,250-272`, `OfferArticlesTable.tsx:40`,
  `frontend/src/pages/contracts/SuspectItem.tsx:280`
- Test: `LineWhere.test.tsx`, `AnalogsTable.test.tsx`, `ExcludedAnalogs.test.tsx`, `LineSheet.test.tsx`,
  `OurPriceOfferPage.test.tsx`, `pages/contracts/SuspiciousTab.test.tsx`

**Interfaces**
- Потребляет: маршрут страницы задачи 3; параметры адреса — спека §3.1.
- Производит: `contractLineHref(...)`, `articleKey(id: number | null): string` (переезд),
  `LineWhereProps.openHref?: string`, `openHref?` у `AnalogsTable`/`ExcludedAnalogs` (подписи — «Решения
  плана»), параметр `line` экрана участника.

**Имена**
- Заводит: `contractLineHref`, экспорт `articleKey`, проп `openHref`, текст «Открыть в смете».
- Существуют (проверено `grep` 04.12.2026): `useUrlSwitches` — `ourPriceScreen.ts:17`; `parseId` —
  `lib/urlParams`; `UNALLOCATED_ARTICLE` — `ourPriceCopy.ts:131`; `WHERE_PATH` — `ourPriceCopy.ts:791`;
  `LineWhere` — `LineWhere.tsx:23`; `OurPriceLine.article_id`, `.category_id` — `types/domain.ts:3878`;
  `ExcludedAnalog` — `types/domain.ts:3715`; `SuspiciousLineHead.contract`, `.position_item_id` —
  `types/domain.ts:4593`; `LineSheet` пропы `seriesId`, `vat`, `vatRate` — `OurPriceOfferPage.tsx:262–272`.

Основание утверждений: спека §4; критерии 7, 10; Review Focus 2.

**Утверждения**
- Критерий 7, `contractLineHref`: `shown` + ставка `22` + ряд `3` —
  `vat_mode=single&single_rate=22&panel_vat=shown&inflation_series_id=3&panel_inflation=3&kp_line=…`;
  `net` — `vat_mode=net&panel_vat=net`; без ряда — ни `inflation_series_id`, ни `panel_inflation`;
  `shown` при `vatRate = null` — как `net`; `target_month` нет ни в одном; Review Focus 2 — ставка
  `"16.50"` уходит как есть.
- Ссылка «Открыть в смете» есть у карточки аналога и исключённого аналога, `target="_blank"`,
  `rel` содержит `noopener`; у аналога без `chapter_path` и статьи — тоже.
- Критерий 7, отказ приведения: экран участника с отказом ИПЦ — ссылка аналога без
  `inflation_series_id`.
- `SuspectItem` — ссылка `/contracts/{contract.id}/lines/{position_item_id}` без параметров.
- Критерий 10: `?line=` строки вложенной категории (`category_id !== article_id`) — панель этой
  строки открыта, раскрыт корень `article_id`; строки «Нераспределённого» — раскрыто оно; неизвестная
  строка — панели нет, ошибки нет; закрытие панели снимает `line`; открытие строки из таблицы пишет
  `line`; переход к соседнему участнику — адрес без `line`.
- Явный `?article=` сильнее статьи строки.
- Прочие тесты файлов задачи — зелёные (правка утверждений об открытой строке — только где она
  проверялась через состояние, коммит называет каждый).

**Проверка**
- В итерациях (из `C:\…\frontend`): `npx vitest run src/pages/tenders/our-price src/pages/contracts/SuspiciousTab.test.tsx`.
  ДО: вся команда — 1273 теста в 45 файлах (`vitest list` на `ead730b`); из них правятся `LineWhere`
  10, `AnalogsTable` 47, `ExcludedAnalogs` 17, `LineSheet` 76, `OurPriceOfferPage` 89, `SuspiciousTab`
  23; `ourPriceScreen.test.ts` — файла нет. ПОСЛЕ: вся команда — не меньше 1279 (1273 + новые не меньше
  6) в 46 файлах, каждый правленый файл — не меньше прежнего, зелёные.
- Один раз в конце: `npx tsc --noEmit -p tsconfig.app.json`, `npx eslint src`.

- [ ] Тесты (красные) → ссылка, проп, параметр `line` → зелёные → коммит.

## Снятия (оркестратор, копия дерева)

| Снятие | Падает |
|---|---|
| ветка по `position_items.id` вместо правила ключа | задача 1, «9» раньше «10» |
| `rows` без фильтра по `proposal_id` у строки в корне | задача 1, Review Focus 4 |
| отказ строки без `return_to` при разрешённой `kp_line` | задача 1, критерий 5 |
| `single` считает `net_to_gross(x, r)` от валовой цены (без `gross_to_net`) | задача 2, критерий 1 |
| `own` без ряда через `net_to_gross(gross_to_net(x, b), b)` | задача 2, критерий 2 (посимвольно, значение `100.00` при 20 %) |
| `own` без ряда: ноль файла как «цены нет» (`null`) | задача 1, Review Focus 1 |
| коэффициент от `current_period()` при `kp_line` вместо месяца этапа | задача 2, критерии 1 и 14 |
| отказ планировщика пробрасывается (422) | задача 2, критерий 13 |
| эффект записи месяца без условия `isPlaceholderData` | задача 3, критерий 16 |
| «Ряд индексов» `disabled` в «Номинале» | задача 3, критерий 12 |
| `articleKey(line.category_id)` вместо `article_id` | задача 4, критерий 10 |
| `contractLineHref` берёт ряд адреса, а не `LineSheet.seriesId` | задача 4, отказ приведения |

## Финал (оркестратор)

- Приёмка в браузере (спека §8): локальный запуск ветки поверх копии `gca_dev`; Playwright (системный
  Chrome) — `boundingBox()` блока управления и верха таблицы до и после каждого переключения на 1280 и
  1920, длинный ряд и длинная подпись, светлая и тёмная темы; сверка цифры строки с панелью на трёх
  аналогах. Скрипт и снимки — `tasks/contract-estimate/`, вне гита; в devlog — таблица буквами.
- Документы: `docs/reference/` — экран и маршрут (файл найти `grep`-ом по `/contracts/:contractId`);
  devlog; страж `check_agents_index.py` — 18 из 18.
- Описание PR #123, итоговое ревью Codex комментарием `@codex`; перед отчётом — перечитать ревью и
  инлайн-комментарии.
- Мерж, снятие черновика и выкатка на стенд — только по слову пользователя.

## Команды проверки

- Бэкенд: из `backend/`, `TEST_DATABASE_URL` из Global Constraints, `uv run pytest -n 0 <файлы>`.
- Фронт: из `C:\Users\zhukov_v\Projects\GCA_MVP\frontend`, `npx vitest run <пути>`.
- Перечислитель утверждений: `cd backend && uv run python scripts/enumerate_review_units.py assertions --plan docs/superpowers/plans/2026-12-04-contract-estimate-line.md --task N`.
