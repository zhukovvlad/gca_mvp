# План: экраны тендера на блок управления сравнения (п. 13а)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Спека:** [`docs/superpowers/specs/2026-12-09-tender-controls-design.md`](../specs/2026-12-09-tender-controls-design.md)
**Дизайн:** [`docs/superpowers/design/2026-12-09-tender-controls.md`](../design/2026-12-09-tender-controls.md), макет рядом
**Ветка:** `feat/tender-controls`, черновой PR #131

**Goal:** этап, разбор участника и файл подрядчику управляются тем же блоком, что сравнение («НДС: Своя
ставка / Единая / Без НДС» + «Поправка на инфляцию»), «Единая ставка» считается сервером, положение
блока живёт в адресе и переживает переходы.

**Architecture:** сервер получает необязательную `single_rate` у четырёх чтений и подставляет её как
ставку показа (`show_rate`) там, где `participant.base` служит ставкой показа; блок выгрузки остаётся в
ставке КП отдельными полями. Клиент: модуль адреса с четырьмя ключами, ключи запросов со ставкой,
показанное положение от ответа, `VatModeControls`/`InflationControls` на трёх экранах, черновик
договорной цены с базой ввода.

**Tech Stack:** FastAPI, SQLAlchemy 2.0, PostgreSQL, pytest; React, TanStack Query, shadcn/ui, MSW, Vitest.

## Global Constraints

- Деньги — `Decimal`, только `money/vat.py` (`net_to_gross`, `quantize_money`) и
  `services/our_price_money.py` (`money_pair`); своих формул нет; в JS арифметики денег нет (спека §2.2).
- Без `single_rate` ответы этапа, разбора, панели и поиска побайтно прежние, кроме новых полей
  (критерий 3 спеки).
- `participant.base` как **база КП** (`kp_vat_base=`, проверки `is None`, `vat_rate` в ответе) не
  меняется; меняется только там, где он — ставка показа.
- Схема и миграции не меняются. Права не меняются.
- Предпросмотр и XLSX файла подрядчику от НДС-ключей адреса не зависят; XLSX не меняется побайтно.
- Раскладка не прыгает: состав DOM от переключений не меняется, недоступное видно и объясняет себя.
- Только shadcn/ui-компоненты проекта; значения вида — из CSS макета, а не привычные классы.
- Репозиторий публичный: в тестах и фикстурах — вымышленные данные; номера договоров стенда — не в гит.
- Тестовая база: `TEST_DATABASE_URL="postgresql+psycopg://postgres@localhost:5459/gca_test"`; pytest —
  с `-n 0`. Стенд `gca_dev` — только чтение; обработчик очереди не возобновлять.
- Фронтовые тесты — из `C:\…` с заглавной буквой диска.
- Исполнители — Sonnet 5.5 с рассуждением; модель указывается в каждом вызове. Исполнитель гоняет только
  наборы из «Проверки» своей задачи; полный бэкенд и `just ci` локально не запускаются — их гоняет
  GitHub Actions после пуша.
- Ускоренный режим проверок (решения пользователя 28.10 и 10.11.2026), отступление от
  `docs/process/implementation.md` намеренное. Отдельное ревью — у задач 1 (деньги на сервере), 4
  (показанное положение и гонки ответов) и 5 (база записи договорной цены): общий агент Opus с узким
  брифом, не больше 7 снятий на задачу, прогон только нового файла задачи. Задачи 2 и 3 — приёмка
  оркестратором: тесты, `tsc`, `eslint`, `ruff`. Итоговое ревью — Codex.

## Review Focus

1. Ставка КП дробная (`"16.50"`), в адресе единая ставка `16.5`: сервер разбирает `Decimal`, цифры
   посчитаны в 16,5 %, подпись — «16,5 %» по эху ответа — задачи 1, 4.
2. Этап, где у всех участников база неизвестна: `rates == []`, «Своя ставка» и «Единая» недоступны,
   адрес `vat_mode=single` показывает «Без НДС» без перезаписи и без запроса с `single_rate` — задача 4.
3. Пустая история при известной цене КП: полоса ₽/м² рисует маркер КП по центру, как сегодня (ревью
   Codex гейта 2) — задача 4.
4. Ответы не по порядку: «Единая 20 %» → «Единая 22 %», ответ на 20 % приходит последним — на экране
   цифры и подпись 22 % — задача 4.
5. Черновик договорной цены набран, панель закрыта и открыта на другой строке: черновик не переезжает на
   другую строку — задача 5.

## Структура файлов

- Задача 1 (сервер, единая ставка): `backend/crud/our_price.py`, `backend/crud/reference_search.py`,
  `backend/crud/comparison.py` (`validate_single_rate`), `backend/routers/tenders.py`; тест
  `backend/tests/integration/test_our_price_single_rate.py` (новый).
- Задача 2 (сервер, поля без денег): `backend/crud/our_price.py`, `backend/services/kp_file.py`,
  `backend/crud/contract_line.py`; тесты — дописать в `test_our_price_round_api.py`,
  `test_our_price_offer_api.py`, `test_kp_file_export.py`, `test_contract_line_branch.py`.
- Задача 3 (общие контролы): `frontend/src/components/ui-domain/controlStyles.ts`,
  `frontend/src/components/vat/VatModeControls.tsx`, `frontend/src/components/inflation/InflationControls.tsx`,
  `frontend/src/pages/compare/ComparePage.tsx`, `frontend/src/pages/contracts/ContractLinePage.tsx`; тесты
  `VatModeControls.test.tsx`, `InflationControls.test.tsx` (новые или дописать), `ContractLinePage.test.tsx`.
- Задача 4 (экраны тендера): `frontend/src/pages/tenders/our-price/ourPriceScreen.ts`,
  `ourPriceCopy.ts`, `OurPriceRoundPage.tsx`, `OurPriceOfferPage.tsx`, `KpFilePage.tsx`,
  `PriceControls.tsx` (новый), `ArticlesMatrix.tsx`, `ParticipantCard.tsx`, `PerSqmStrip.tsx`,
  `OurPriceHeader.tsx` (удаляется), `frontend/src/services/queries.ts`, `queryKeys.ts`, `api` тендеров,
  `frontend/src/types/domain.ts`, `frontend/src/test/fixtures.ts`, `handlers.ts`; тесты экранов и
  `ourPriceScreen.test.ts`.
- Задача 5 (панель, выгрузка, ссылки): `LineSheet.tsx`, `ExportBlock.tsx`, `OfferLinesTable.tsx`,
  `ReferenceTargetDialog.tsx`, `TargetCards.tsx`, `ourPriceScreen.ts` (`contractLineHref`),
  `frontend/src/pages/contracts/contractLineCopy.ts`, `ContractLinePage.tsx`; тесты их файлов.
- Финал (оркестратор): `docs/reference/screens.md`, `docs/reference/money-axes.md`,
  `docs/TECH_DEBT.md` №79, devlog, карта; приёмка в браузере (вне гита).

## Решения плана, которых нет в спеке

- **`show_rate(participant: _Participant, single_rate: Decimal | None) -> Decimal | None`** — модульная
  функция в `crud/our_price.py`; сборщики получают `single_rate` именованным аргументом и зовут её; общая
  колонка этапа — `single_rate if single_rate is not None else history_shown_rate(...)`.
- **Порядок чисел в «Единой»** — нетто → (приведение) → `money_pair(net, show_rate)`; точное нетто то же,
  что сегодня идёт в `money_pair`.
- **`validate_single_rate(single_rate: Decimal | None) -> None`** — `crud/comparison.py`, первая ветка
  `validate_display_params` дословно; `validate_display_params` зовёт её. Маршруты тендеров зовут её
  до сборки.
- **Эхо ставки** — `vat_options.single_rate` (этап, разбор) и верхнее `single_rate` (панель, поиск) —
  строкой `Decimal` как пришла после разбора, `null` без параметра.
- **Ключи запросов** — `qk.tenders.ourPriceRound/ourPriceOffer/ourPriceLine/ourPriceReferenceSearch`
  получают `singleRate: string | null` последним аргументом; `keepOurPricePrevious` — `volatileTail` +1
  (ряд и ставка — изменчивый хвост). Префиксы инвалидации (`…AllSeries`, `…LinesOfOffer`,
  `ourPriceAll`) не меняются и накрывают все ставки.
- **Показанный кадр** (ревью Codex гейта 3, P1) — положение денежных данных выводится из **самого
  показанного ответа**, одной операцией с ним, а не из флага заглушки. `Position = {vatMode: "own" |
  "single" | "net"; singleRate: string | null; seriesId: number | null; adjust: boolean}` — выбранное
  положение (контролы). Кадр — `useShownFrame<T extends PricedResponse>(current: T | undefined,
  requested: Position, inScope: (kept: T) => boolean): {data: T; shown: ShownPrices} | undefined` в
  `ourPriceScreen.ts`, вместо `useKeptData`: хранит последний показанный ответ (основной или
  номинальный при отказе) и вместе с ним `plainView: "own" | "net"` — режим без единой ставки, который
  действовал, когда ответ стал показанным. `ShownPrices = {view: "single" | "own" | "net"; rate: string |
  null; seriesId: number | null; inflation: OurPriceInflation | null; refused: boolean}`.
- **Ответ несёт параметры своего запроса** (ревью Codex, круг 2, P1: у панели и поиска нет
  ИПЦ-метаданных, а номинальный ответ и тот же ответ после отказа делят ключ кеша). Все четыре хука
  (`useOurPriceRound/Offer/Line`, `useReferenceSearch`) в `queryFn` оборачивают ответ:
  `Fetched<T> = {response: T; sent: {singleRate: string | null; seriesId: number | null}}` — то, с чем
  запрос реально ушёл. Заглушка прошлого ответа (`placeholderData`) несёт свой `sent`, а не новый.
  Вызывающий (страница, панель) передаёт в кадр `{fetched, refused}`, где `refused` — истина, когда
  показан номинальный запрос из-за отказа основного; кадр хранит `refused` вместе с ответом и не
  пересчитывает его. `ShownPrices` из кадра: `rate` — `sent.singleRate` (на этапе и разборе он же
  `vat_options.single_rate`); `view` — `single` при `rate`, иначе запрошенный `own`/`net`, а если
  запрошена «Единая» — `plainView` кадра; `seriesId` — `sent.seriesId` (`null` — номинал);
  `inflation` — `inflation` ответа, где он есть (этап, разбор), у панели и поиска — `null`, уровень
  называет `seriesId`; `refused` — флаг кадра. Подписи цен, колонок, `pick` и ссылка «Открыть в смете»
  (ряд, ставка) берут `shown`; контролы — `requested`. Фоновое обновление этапа и разбора не меняется
  (ревью Codex, круг 3): `refetchInterval` через `ourPricePollInterval` и эффекты инвалидации разборов
  и панелей читают `progress` из `data.response`, а не из `data`.
- **Первое чтение по неполной ссылке** (ревью Codex, P2). Действующие значения: ставка = ключ
  `single_rate` ?? `vat_options.preselected`, ряд = ключ `series` ?? первый активный ряд. **Варианты
  ставок** (`vat_options.rates`, `preselected`) берутся из ответа того же экрана **без** `single_rate`
  (тот же ключ запроса, что у `own`/`net`) или из любого уже загруженного ответа этого этапа (список у
  этапа и разбора один, задача 2). На холодном открытии с `vat_mode=single` — **с ключом ставки или
  без** — первым уходит запрос без `single_rate`; запрос со ставкой — только после того, как варианты
  известны и `rates` не пуст (ревью Codex, круг 2, P2). Ряд: запрос с рядом — после загрузки списка
  рядов. Денежный запрос с `single_rate` и с рядом запускается, только когда нужные значения известны. До этого — скелет при первом открытии, при
  переключении — прежний кадр под серым слоем; ответ без ставки не показывается под подписью «Единая»
  (его `shown.view` — `plainView`). `rates == []` — «Единая» недоступна, показ — «Без НДС», запроса с
  `single_rate` нет. Список рядов пуст — «Привести» недоступна, запрос без ряда, подпись «без
  приведения»; список упал — так же, плюс `listFailed` у `InflationControls`; ряд из адреса при упавшем
  списке используется как есть (имя — из ответа).
- **Модуль адреса** — `useTenderPriceUrl()` в `ourPriceScreen.ts` вместо `useUrlSwitches`: возвращает
  `{position: Position; requestSingleRate: string | null; requestSeriesId: number | null; setVatMode,
  setSingleRate, setSeries, setAdjust; carry(next: URLSearchParams): URLSearchParams}`. `carry` копирует
  четыре ключа в адрес перехода. Старые ключи переписываются одним `replace` при монтировании.
- **`PriceControls`** — новый компонент экранов тендера (`our-price/PriceControls.tsx`): карточка с
  `VatModeControls` + `InflationControls` и строкой подписи; props — показанное положение, `vatOptions`,
  `unavailable`, `lockedMonth`, ряды и обработчики. Три страницы зовут его.
- **Черновик** — `useState<{text: string; basis: "net" | "shown"} | null>` в `ExportBlock`, ключ
  компонента — `positionItemId` (Review Focus 5); `agreedDirty` сравнивает `draft.text` с
  `inputText(pick(line.export_agreed, draft.basis))`.

## Задачи

«Файла нет» — файл создаётся задачей. Числа тестов ДО исполнитель снимает сам первым шагом
(`pytest --collect-only -q <файлы> | tail -1`, `npx vitest list <файлы> | wc -l`) и пишет в отчёт.

### Task 1: сервер — единая ставка показа

**Files**
- Create: `backend/tests/integration/test_our_price_single_rate.py`
- Edit: `backend/crud/our_price.py` (стр. 598, 610–641, 729, 763, 769, 779, 1312, 1491, 1536, 1635,
  1935, 1999, 2051, 2199–2262, 2426–2490), `backend/crud/reference_search.py:146, 323`,
  `backend/crud/comparison.py:2345`, `backend/routers/tenders.py:159–197, 252`

**Interfaces**
- Производит:

```python
def validate_single_rate(single_rate: Decimal | None) -> None            # crud/comparison.py
def show_rate(participant: _Participant, single_rate: Decimal | None) -> Decimal | None
def build_round_view(db, tender_id, round_id, *, inflation_series_id, single_rate: Decimal | None = None) -> dict
def build_offer_view(db, tender_id, round_id, offer_id, *, inflation_series_id, single_rate: Decimal | None = None) -> dict
def build_line_view(db, tender_id, round_id, offer_id, position_item_id, *, level, scope,
                    inflation_series_id, ignore=None, single_rate: Decimal | None = None) -> dict
def search_reference(..., single_rate: Decimal | None = None)              # crud/reference_search.py
```

  Маршруты получают `single_rate: Decimal | None = Query(default=None)`. Новые поля ответа:
  `vat_options.single_rate` (этап, разбор — пока только этот ключ, остальное — задача 2),
  `single_rate` (панель, поиск), `export_agreed` у строки (пара `{net, shown}` в ставке КП или `null`),
  `export_nominal`, `export_kp_unit_nominal` у справочной строки. `agreed` — в `show_rate`, с прежними
  `set_by`/`set_at`.

**Имена**
- Существуют (проверить `grep`): `money_pair` — `services/our_price_money.py:180`;
  `history_shown_rate` — `:195`; `net_to_gross`, `quantize_money` — `money/vat.py`; `_cell_of` —
  `crud/our_price.py:610`; `_fork_view`, `_totals_view`, `_node_totals_view`, `_history_view` — там же;
  `reference_row_view` — `:2199`; `validate_display_params` — `crud/comparison.py:2345`; сцены тестов —
  `Stage`, `_panel` из `tests/integration/test_our_price_round_api.py`, `test_our_price_offer_api.py`.

Основание утверждений: спека §2.1, §2.2, §2.4; критерии 1–5, 5б, 5в, 11.

**Утверждения**
- Критерий 1: сцена — три участника (базы 20, 22, неизвестна), КП с точной суммой, где округления `net`
  и `shown` расходятся (точное 100,004 при 22 % → `shown` суммы `122.01`). При `single_rate=20` на этапе
  у участников с базой и в «Наших договорах» каждое `shown` суммы = `quantize_money(net_to_gross(точное,
  20))`, ставки за единицу = `net_to_gross(точное, 20)` без округления; точное берётся из расчёта
  (функции сцены), а не из поля `net` ответа.
- Критерий 5в: у участника без базы при `single_rate=20` ячейки этапа и статьи разбора несут
  `ours_class_per_sqm` в 20 %, `per_sqm` и `whole` — `null`; без `single_rate` ячейка пустая, как сегодня.
- Критерий 2: разбор и панель (с `level`/`scope` и без) при `single_rate=20` — история, вилки, аналоги,
  цели и разницы в 20 %; разбор участника без базы — история в 20 %, поля КП `null`.
- Критерий 4: при `single_rate=20` у КП с базой 22 `file_ours`, `export_agreed`, `export_nominal`,
  `export_kp_unit_nominal` — в 22; `vat_rate` участника — 22.
- Критерий 5б: при `single_rate=20` `agreed.shown` = `net_to_gross(нетто договорной, 20)`, а
  `export_agreed.shown` — в 22.
- Критерий 3: без `single_rate` ответы этапа, разбора, панели и поиска на той же сцене до и после правки
  равны, кроме новых ключей (сверка: снимок ответа на `main` в тесте-образце — словарь без новых ключей);
  `agreed == export_agreed`, `nominal == export_nominal`.
- Кеш: `single_rate` не меняет ключ сцены — два запроса с разными ставками дают одну сборку сцены
  (счётчик сборок или лог `Сборка сцены`).
- Критерий 11: `single_rate=-1` и `101` — 400 с текстом сравнения на четырёх маршрутах.
- Поиск справочного (ревью Codex, P2): `GET …/reference-search?single_rate=20` для КП с базой 22 —
  `price` и `nominal` строк выдачи в 20, `export_nominal` и `export_kp_unit_nominal` — в 22, верхнее
  `single_rate == 20`.
- Существующие наборы `test_our_price_round_api.py`, `test_our_price_offer_api.py`,
  `test_references_api.py`, `test_comparison_api.py` — зелёные без правок, кроме ключей, которые
  задача добавляет в ответ (если тест сверяет полный набор ключей — дописать новые).

**Проверка**
- В итерациях: `cd backend && uv run pytest -n 0 tests/integration/test_our_price_single_rate.py`.
- Один раз в конце: те же четыре соседних набора + `uv run ruff check .`

- [ ] Числа ДО → тесты (красные) → `validate_single_rate`, `show_rate`, проводка параметра, поля
  `export_*`, исключение `_cell_of` → зелёные → коммит.

### Task 2: сервер — список ставок, месяц этапа, объект тендера

**Files**
- Edit: `backend/crud/our_price.py` (`build_round_view`, `build_offer_view`, `_round_view:692`),
  `backend/services/kp_file.py:115–131, 442–475` и место сборки `FileContext`
  (`crud/our_price.py:2607` `build_file_inputs` — проверить), сериализатор предпросмотра
  `backend/crud/kp_sent_files.py:94–112` (`preview_view` перечисляет ключи шапки явно — без него поле не
  попадёт в JSON), `backend/crud/contract_line.py:104–150`
- Tests: дописать `test_our_price_round_api.py`, `test_our_price_offer_api.py`, `test_kp_file_export.py`,
  `test_contract_line_branch.py`

**Interfaces**
- Потребляет: задачу 1 (`vat_options.single_rate`).
- Производит: `vat_options = {"rates": [Decimal…], "preselected": Decimal | None, "single_rate": …}` у
  этапа и разбора; `round.target_month: "ГГГГ-ММ" | None` у этапа и разбора; `header.target_month:
  str | None` у предпросмотра (в XLSX не пишется); `origin.tender.object = {"id": int, "title": str}`.

**Имена**
- Существуют: `kp_vat_bases` — `crud/our_price_load.py:1284`; `round_target_month` —
  `crud/our_price_inflation.py:32`; `_mode_then_larger` — `crud/comparison.py`; `Tender.object_id` —
  `models.py:531`; `_kp_origin` — `crud/contract_line.py:104`.

Основание утверждений: спека §2.3, §2.5–§2.7; критерии 6, 9а, 10.

**Утверждения**
- Критерий 6: `rates` и `preselected` одинаковы в ответе этапа и в разборе каждого участника; базы 20,
  22, 22 → `rates == [20, 22]`, `preselected == 22`; 20, 22 → `preselected == 22` (равенство — бо́льшая);
  все базы неизвестны → `rates == []`, `preselected is None`.
- Критерий 9а: `round.target_month` равен `inflation.target_month` ответа с рядом на том же этапе; у
  этапа без `held_on` — месяц самой поздней даты подготовки КП; без обеих — `null`, ответ без ряда 200.
- `header.target_month` в HTTP-ответе `GET …/export-preview` — месяц этапа без ряда (номинал) и с рядом.
- XLSX не меняется: книга, выпущенная до правки (фикстура теста на `main`-логике — содержимое листов
  записано в тест как ожидание) и после, совпадает по значениям и формулам всех ячеек всех листов
  (`openpyxl`), без сравнения байтов: две независимо выпущенные книги различаются метаданными. Сверка
  «скачивание = создание» (`test_kp_file_export.py:1275–1285`) — другое свойство и остаётся как есть.
- Критерий 10: `origin.tender.object` — объект тендера строки КП (не объект договора страницы).
- Запросов к БД у разбора прибавляется постоянное число, не зависящее от числа участников этапа
  (`count_statements` на этапе из 2 и из 5 участников).

**Проверка**
- В итерациях: `cd backend && uv run pytest -n 0 <четыре файла задачи>`; ДО и ПОСЛЕ — числа в отчёт.
- Один раз в конце: `uv run ruff check .`

- [ ] Числа ДО → тесты (красные) → поля → зелёные → коммит.

### Task 3: общие контролы — ширина сегмента, недоступные режимы, запертый месяц

**Files**
- Edit: `frontend/src/components/ui-domain/controlStyles.ts`, `frontend/src/components/vat/VatModeControls.tsx`,
  `frontend/src/components/inflation/InflationControls.tsx`, `frontend/src/pages/compare/ComparePage.tsx`
  (только `data-label` у сегментов), `frontend/src/pages/contracts/ContractLinePage.tsx` (переход на
  `unavailable`; объект в полосе, стр. 356–361), `frontend/src/types/domain.ts`
  (`origin.tender.object`), `frontend/src/test/fixtures.ts`
- Tests: `VatModeControls.test.tsx`, `InflationControls.test.tsx` (новые или дописать),
  `ContractLinePage.test.tsx`, `ComparePage` — существующие

**Interfaces**
- Производит:

```ts
// VatModeControls: вместо ownOnly/ownOnlyHint
unavailable?: Partial<Record<ComparisonVatMode, string>>   // режим → подсказка title
// InflationControls
lockedMonth?: { value: string | null; hint: string }        // поле «В ценах» disabled, title = hint
// controlStyles.ts
SEGMENTED_ITEM_CLASS += flex-col gap-0 after:content-[attr(data-label)] after:block after:h-0
                        after:overflow-hidden after:invisible after:font-semibold
```

  Каждый сегмент с `SEGMENTED_ITEM_CLASS` получает `data-label={текст}`. Раскладка — как в макете
  (`flex-direction: column`, ревью Codex, P2): видимая подпись и невидимая жирная копия стоят друг под
  другом, ширина кнопки — бо́льшая из двух, без лишнего зазора; горизонтальный `inline-flex` с `gap`
  поставил бы копию в ряд и прибавил ширину.

Основание утверждений: спека §3.2, §3.6, §3.7; критерии 10, 12 (часть).

**Утверждения**
- `VatModeControls` с `unavailable={{single: "x"}}`: «Единая» `disabled`, `title="x"`, нажимается
  остальное; без `unavailable` — как сегодня.
- `ContractLinePage` при неизвестной базе ведёт себя как с `ownOnly` (существующие тесты зелёные без
  правок ожиданий).
- `InflationControls` с `lockedMonth={{value: "2025-08", hint: "h"}}`: поле `disabled`, значение
  `2025-08`, `title="h"`; при «Привести» не правится; без `lockedMonth` — как сегодня.
- Каждый сегмент всех трёх групп несёт `data-label`, равный тексту кнопки (тест обходит `[aria-pressed]`).
- Критерий 10: полоса «Вы пришли из панели строки КП» — ссылка `/objects/{id}` с названием объекта
  после «этап N».
- Сравнение: существующие тесты `ComparePage` зелёные без правок.
- Браузер (приёмка задачи оркестратором, своя пара серверов на копии базы): ширина группы «НДС» на
  `/compare` и на странице строки договора одна при каждом нажатом сегменте (`boundingBox`, 1280,
  обе темы); ширина сегмента «Своя ставка» не больше прежней жирной на 1 px и без зазора справа.

**Проверка**
- В итерациях: `cd C:\Users\zhukov_v\Projects\GCA_MVP\frontend && npx vitest run <файлы задачи>`.
- Один раз в конце: `npx tsc -b`, `npx eslint <изменённые файлы>`.

- [ ] Числа ДО → тесты (красные) → правки → зелёные → коммит.

### Task 4: экраны тендера — адрес, запросы, показанное положение, блок

**Files**
- Create: `frontend/src/pages/tenders/our-price/PriceControls.tsx`
- Delete: `frontend/src/pages/tenders/our-price/OurPriceHeader.tsx`
- Edit: `ourPriceScreen.ts` (`useUrlSwitches` → `useTenderPriceUrl`, `useKeptData` → `useShownFrame`, `vatCaption`),
  `ourPriceCopy.ts`, `OurPriceRoundPage.tsx`, `OurPriceOfferPage.tsx`, `KpFilePage.tsx`,
  `ArticlesMatrix.tsx`, `ParticipantCard.tsx`, `PerSqmStrip.tsx`, `OfferTiles`/`OfferArticlesTable`
  (передача `vat`), `frontend/src/services/queries.ts:3220–3360`, `queryKeys.ts:227–275`, api тендеров,
  `frontend/src/types/domain.ts:4309–4360`, `frontend/src/test/fixtures.ts`, `frontend/src/test/handlers.ts`
- Tests: `ourPriceScreen.test.ts`, `OurPriceRoundPage.test.tsx`, `OurPriceOfferPage.test.tsx`,
  `KpFilePage.test.tsx`, `ArticlesMatrix.test.tsx`, `PerSqmStrip` (дописать или новый)

**Interfaces**
- Потребляет: задачи 1–3 (поля ответа, `unavailable`, `lockedMonth`).
- Производит: `Position`, `ShownPrices`, `Fetched<T>`, `useTenderPriceUrl`, `useShownFrame`,
  `PriceControls` (раздел «Решения плана»); хуки `useOurPriceRound(tenderId, roundId, seriesId, singleRate, opts?)`, `useOurPriceOffer(…,
  seriesId, singleRate, opts?)`. `LineSheet` в этой задаче получает прежние props: `vat` из показанного
  положения (`net` → `"net"`, `own`/`single` → `"shown"`) и `seriesId`; задача 5 меняет его props.

Основание утверждений: спека §3.1–§3.4а; критерии 5а, 8, 9а (клиент), 12; Review Focus 1–4.

**Утверждения**
- Критерий 8: адрес без ключей — «Без НДС», «Номинал», первый активный ряд выбран; прямая ссылка
  `vat_mode=single&single_rate=20&series=2&inflation=adjust` открывается в этом положении и шлёт
  `single_rate=20`, `inflation_series_id=2`; `?vat=shown&inflation=1` переписывается в
  `vat_mode=own&series=1&inflation=adjust` (`replace`); сценарий «этап: Единая 20 % + ряд 2 + Номинал →
  разбор (ячейка) → файл → крошка → Привести» — на каждом шаге режим, ставка 20, ряд 2.
- Запрос несёт `single_rate` только при `single`, `inflation_series_id` — только при `adjust`.
- Критерий 5а (экран): «Единая 20 %» → «Единая 22 %» → «Своя ставка» с задержанными MSW-ответами — до
  ответа экран под серым слоем со старыми цифрами и подписью их ставки; ответ на 20 %, пришедший после
  22 %, не показывается (Review Focus 4). Отказ ИПЦ: «Единая 20 %» + ряд 1 → «Единая 22 %», ответ на 22 %
  с рядом — 422 `missing_inflation_years`, номинальный ответ задержан — до его прихода видны цифры 20 % с
  подписью 20 % и уровнем ряда 1; после — цифры 22 % с подписью «без приведения» и баннер отказа; с
  открытой панелью — то же в панели.
- Первое чтение (решение плана «Первое чтение по неполной ссылке»): прямая ссылка `?vat_mode=single&
  inflation=adjust` при задержанных ответе без ставки и списке рядов — скелет, затем один запрос
  `single_rate=<preselected>&inflation_series_id=<первый активный>`, подпись «единая N, приведены …»;
  ни в какой момент не показаны цифры нетто под подписью «Единая» или номинал под подписью приведения;
  `rates == []` — показ «Без НДС»; рядов нет — «Номинал», «Привести» недоступна. Прямая ссылка
  `?vat_mode=single&single_rate=20` на этапе, где все базы неизвестны: ни одного запроса с
  `single_rate` (MSW считает), показ «Без НДС», «Единая» недоступна; та же ссылка на этапе с базами —
  сначала запрос без ставки, затем с `single_rate=20`.
- `Fetched.sent`: заглушка прошлого ответа под новым ключом несёт `sent` прошлого запроса (тест хука
  с задержанным ответом); номинальный ответ и тот же номинал после отказа — один ключ кеша, подпись
  «без приведения» с баннером отказа только во втором случае.
- Фоновое обновление после обёртки `Fetched`: этап и разбор с `progress.in_progress > 0` запрашиваются
  повторно (MSW отдаёт второй ответ); когда в новом ответе разобрано больше строк, инвалидируются
  разборы этапа и панели разбора; при `in_progress == 0` повторов нет.
- Доступность (спека §3.2): этап с `rates == []` — «Своя ставка» и «Единая» недоступны, `vat_mode=single`
  в адресе показан «Без НДС», запроса с `single_rate` нет (Review Focus 2); разбор участника без базы —
  «Своя ставка» недоступна с подсказкой; файл — «Своя ставка» нажата, остальные недоступны, адрес не
  переписан, крошка назад несёт исходный `vat_mode`.
- Подписи: «Цены с НДС 20 % — единая ставка · …»; этап при разных ставках в «Своей» — «Цены с НДС по
  ставке каждого КП»; колонки матрицы при `single` — ставка эха, участник без базы — «база НДС
  неизвестна» в любом режиме; ставка `"16.50"` печатается «16,5 %» (Review Focus 1).
- Критерий 9а (клиент): «В ценах» — `round.target_month` на этапе и разборе, `header.target_month` на
  файле — при прямом открытии в «Номинале», после «Привести» и после отказа ИПЦ.
- Полоса ₽/м² (спека §3.4а): участник без базы — точки истории без маркера КП, подпись причины; пустая
  история и известная цена КП — маркер по центру, как сегодня (Review Focus 3); нет ни точек, ни цены —
  полосы нет.
- Существующие тесты экранов зелёные; правки ожиданий — только там, где менялись тумблеры шапки.

**Проверка**
- В итерациях: `npx vitest run src/pages/tenders/our-price`.
- Один раз в конце: `npx tsc -b`, `npx eslint src/pages/tenders src/services`.

- [ ] Числа ДО → тесты (красные) → модуль адреса, хуки, `PriceControls`, страницы → зелёные → коммит.

### Task 5: панель строки, выгрузка, ссылки в смету и обратно

**Files**
- Edit: `LineSheet.tsx`, `ExportBlock.tsx`, `OfferLinesTable.tsx:253–283`, `ReferenceTargetDialog.tsx`,
  `TargetCards.tsx`, `ReferenceBlocks.tsx:50–56` (`ReferencePanel` — вызывающий `useReferenceSearch`),
  `ourPriceScreen.ts`
  (`contractLineHref`), `frontend/src/services/queries.ts` (`useOurPriceLine:3321` и
  `useReferenceSearch:3592` — `singleRate` последним аргументом, ключи — по задаче 4),
  `frontend/src/pages/contracts/contractLineCopy.ts:115–135` (`panelHref`, `panelNote`),
  `frontend/src/pages/contracts/ContractLinePage.tsx:100–110, 440–460` (`panel_*`, `isSameAsPanel`),
  `frontend/src/types/domain.ts` (`export_*`, `single_rate`)
- Tests: `ExportBlock.test.tsx`, `LineSheet.test.tsx`, `OfferLinesTable.test.tsx`,
  `ourPriceScreen.test.ts`, `contractLineCopy.test.ts`, `ContractLinePage.test.tsx`

**Interfaces**
- Потребляет: задачи 1, 4 (`Position`, хуки со ставкой).
- Производит:

```ts
contractLineHref(input: {contractId: number; analogId: number; kpLineId: number;
  position: Position; kpRate: Decimal | null; savedSingleRate: string | null}): string
panelHref(returnTo: ReturnTo, panel: {vat: "own" | "single" | "net" | null; rate: string | null;
  series: number | null; inflation: number | null}): string
```

Основание утверждений: спека §3.4, §3.5; критерии 5, 5а (панель), 5б, 9; Review Focus 5.

**Утверждения**
- Критерий 5: база КП 22, «Единая 20 %»: набрать 122, переключить на «Без НДС», на «Своя ставка» —
  `PUT` с `basis="shown"`, `122`; набрать при «Без НДС», переключить на «Единая» — `basis="net"`;
  сохранено 100 нетто, при «Своя ставка» набрать 100, переключить на «Без НДС» — «Сохранить» доступна,
  уходит `basis="shown"`, `100`; подпись поля называет базу черновика.
- Review Focus 5: черновик набран, открыта другая строка — поле новой строки без черновика.
- Критерий 5б: при «Единая 20 %» метка «договорились» в строке разбора — из `agreed` (20 %), блок
  выгрузки — из `export_agreed` (22 %), подпись блока — 22 %.
- Кадр панели (решение плана «Ответ несёт параметры своего запроса»): «Единая 20 %» + ряд 1, панель
  открыта → ряд 2, ответ панели на ряд 2 — отказ, номинальный задержан: до его прихода «Открыть в
  смете» ведёт с `inflation_series_id=1` и `single_rate=20` (ряд и ставка видимых цифр); после — без
  ряда (номинал). Номинальный ответ и тот же номинал после отказа — один ключ кеша: подпись «без
  приведения (отказ)» только во втором случае.
- Панель и поиск справочного шлют `single_rate` при `single`: тест `ReferenceBlocks` при «Единая 20 %»
  проверяет, что MSW получил `reference-search?…single_rate=20`, а строка выдачи печатает цену из
  `price` (20 %); цифры и подписи панели под серым слоем — по показанному кадру (критерий 5а с открытой
  панелью).
- Критерий 9: из панели в «Единая 20 %» и ряде 2 «Открыть в смете» — `vat_mode=single&single_rate=20`,
  `panel_vat=single&panel_rate=20&panel_series=2`; «Вернуться к панели» — `vat_mode=single&single_rate=20&
  series=2` (+ `inflation=adjust` при «Привести»); «Единая 20 % → Без НДС → Открыть в смете → Вернуться →
  Единая» — 20, не предвыбор; старое `panel_vat=shown` читается как `own`.
- `isSameAsPanel`: страница в `single` 20 и панель `single` 20 с тем же рядом — «в том же виде, что в
  панели»; панель `own` при ставке КП 22 и страница `single` 22 — тоже.

**Проверка**
- В итерациях: `npx vitest run <файлы задачи>`.
- Один раз в конце: `npx tsc -b`, `npx eslint <изменённые файлы>`.

- [ ] Числа ДО → тесты (красные) → правки → зелёные → коммит.

## Снятия (ревьюер задачи, копия дерева)

Не больше 7 на задачу, по одному на свойство, прогон только нового файла задачи; каждое снятие обязано
покраснеть хотя бы одним тестом, восстановление — побайтно.

- Задача 1: (1) `show_rate` возвращает `participant.base` всегда; (2) `agreed` в `participant.base`;
  (3) `export_agreed` в `show_rate`; (4) `reference_row_view` `export_nominal` в `show_rate`;
  (5) исключение `_cell_of` убрано; (6) `shown` суммы считается из округлённого `net`;
  (7) `validate_single_rate` не вызывается в маршруте панели.
- Задача 4: (1) `singleRate` выпал из ключа `ourPriceRound`; (2) `useShownFrame` берёт подпись из
  `requested`, а не из ответа; (3) `plainView` не хранится в кадре; (4) `carry` не копирует `series`;
  (5) `sent` заглушки берётся из нового ключа, а не из её ответа; (6) денежный запрос с `single_rate`
  запускается до известных вариантов ставок; (7) недоступная «Единая» всё же шлёт `single_rate`.
- Задача 5: (1) базис черновика берётся из текущего режима при сохранении; (2) `agreedDirty` сравнивает в
  текущем режиме; (3) `ExportBlock` читает `agreed` вместо `export_agreed`; (4) `panel_rate` только при
  `single`; (5) черновик не сбрасывается при смене строки.

## Финал (оркестратор)

- Документы: `docs/reference/screens.md` (экраны тендера: блок, ключи адреса), `docs/reference/money-axes.md`
  (единая ставка экранов тендера, блок выгрузки в ставке КП), `docs/TECH_DEBT.md` №79 (пункт 1 px
  закрыт), карта (п. 13а — реализовано), devlog `docs/devlog/2026-12-09-tender-controls.md`.
- Приёмка в браузере на копии `gca_dev` (своя пара серверов, учётка только в копии): критерии 3 (ответы
  до/после побайтно), 12 (замер неподвижности на пяти экранах, 1280 и 1920, обе темы), 13 (снимки
  рядом с макетом, `getComputedStyle` у сегментов под курсором). Скрипты — `tasks/tender-controls/accept/`.
- Пуш, CI, запрос Codex. Мерж, снятие черновика и выкатка — только по слову пользователя.

## Команды проверки

- Бэкенд: `cd backend && TEST_DATABASE_URL="postgresql+psycopg://postgres@localhost:5459/gca_test" uv run pytest -n 0 <файлы>`
- Фронт: `cd C:\Users\zhukov_v\Projects\GCA_MVP\frontend && npx vitest run <файлы>`; `npx tsc -b`;
  `npx eslint <файлы>`
- Страж документов: `cd backend && uv run python scripts/check_agents_index.py`
