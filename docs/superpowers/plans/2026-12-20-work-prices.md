# План: Цены работ

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Спека:** [`docs/superpowers/specs/2026-12-20-work-prices-design.md`](../specs/2026-12-20-work-prices-design.md), редакция 2, гейт 2 пройден 20.12.2026 (ревью Codex редакции 2 — без замечаний; по решению пользователя 20.12.2026 одобрение Codex двигает гейты этой фичи)
**Дизайн:** [`docs/superpowers/design/2026-12-19-work-prices.md`](../design/2026-12-19-work-prices.md), макет `2026-12-19-work-prices/page.html`
**Ветка:** `feat/work-prices`, черновой PR #141

**Редакция 1, 20.12.2026.**

**Редакция 2, 20.12.2026** — по ревью Codex редакции 1: `HistoryContract` несёт `object_id`, число
объектов считается по нему (задачи 1, 5); равенство прежних ответов проверяется и на фикстуре, где
тендер и все договоры без вида (задачи 2, 3).

**Goal:** бизнес-раздел «Цены работ» (список семей с ценами, карточка семьи с составом и договорами,
правка состава администратором) на пуле строк истории в памяти процесса; вид договора в истории и
свой вид по умолчанию на «Против нашей цены» и в «Подозрительных строках».

**Architecture:** общие куски выносятся из действующего кода без смены поведения (голос договора,
отбор кандидата, чистый план ИПЦ); вид договора едет в `HistoryContract` и отбирается чистой
функцией; пул раздела собирается одним снимком `REPEATABLE READ` и живёт в кэше со своей меткой;
расчёт раздела — чистые функции над пулом; маршруты — тонкие. Фронт — новый раздел
`pages/work-prices/` на shadcn и переключатели видов на двух действующих страницах.

**Tech Stack:** FastAPI, SQLAlchemy 2.0, PostgreSQL, pytest; React, TanStack Query, shadcn/ui, MSW,
Vitest.

## Global Constraints

- **Без ручной поправки приложение отвечает как до фичи** (`AGENTS.md` §10): на однородных данных
  (все договоры и тендер одного вида) ответы «Против нашей цены», справочного поиска и
  «Подозрительных строк» без новых параметров равны прежним за вычетом новых ключей (спека §2.3).
- **Деньги считает сервер**; на клиенте — только показ. Ось сравнения (нетто) не зависит от режима
  НДС (`AGENTS.md` §10): отклонения — по нетто после приведения (спека §4.2).
- **Миграций нет.** Схема не меняется ни в одной задаче.
- Права: чтение раздела — любой вошедший; правка состава, `new-family`, `DELETE pending-family` —
  `require_admin` (спека §6, §7).
- Процесс один (`AGENTS.md` §3) — кэш пула и метка версии на нём стоят.
- Литералы — дословно из спеки: коды `work_types_invalid`, `pending_changed`,
  `pending_fingerprint_incomplete`, `family_exists`, `not_in_pool`, `family_not_found`,
  `search_query_invalid`; причины §5 `price_error`, `lump`, `no_vat_base`, `no_unit`, `below_min`,
  `chapter`, `no_variant`, `archived`, `system`, `no_price`, `no_weight`, `no_chain`; слово `none` в
  `work_types`/`values`; `MIN_CONTRACTS = 3`, `MAX_SPREAD = 2`.
- `gca_dev` — только чтение (замеры); тесты — на `gca_test`:
  `TEST_DATABASE_URL="postgresql+psycopg://postgres@localhost:5459/gca_test"`, pytest `-n 0`.
- Репозиторий публичный: в тестах и фикстурах — вымышленные объекты, подрядчики, номера и цены.
- Компоненты — только shadcn/ui (`npx shadcn add …`); лоадер — серый слой поверх старых цифр
  (`RecalcOverlay`).
- Фронтовые тесты — из `C:\…` (заглавная буква диска).
- Исполнители — Sonnet 5.5 с рассуждением, модель указывается в каждом вызове. Исполнитель гоняет
  только наборы из «Проверки» своей задачи; большие соседние наборы — один раз в конце задачи;
  полный `just ci` — GitHub Actions.
- **Проверки по риску** (решения пользователя 28.10 и 10.11.2026; отступление от
  `docs/process/implementation.md` — полного протокола с перечислителем и знаменателем нет): ревью
  общим агентом Opus с узким брифом, не больше 7 снятий на задачу, — у задач 1, 3, 4, 5, 7 (деньги;
  деньги и равенство ответов; конкурентность кэша; деньги; права и атомарность). Задачи 2 и 6 —
  ревью по изменённому без снятий сверх двух. Задачи 8–10 (фронт) — приёмка оркестратором: тесты,
  `tsc`, `eslint`, снимок стенда в обеих темах рядом с макетом той же ширины. Итоговое ревью —
  Codex.

## Review Focus

1. Равенство ответов действующих страниц до и после фичи на однородных данных — тестом на
   словарях, а не чтением.
2. Строка с `price_error` и корректной ценой не попадает ни в одно число раздела.
3. Одна метка пула — одни данные: запись во время сборки, после захвата пула, между частями
   страницы.
4. План ИПЦ строится только по договорам ответа; отказ подключённого вида изолирован.
5. Перенос в новую семью атомарен; отмена с отпечатком не трогает чужое ожидание.

## Замеры для плана

- Пул на `gca_dev` 20.12.2026: 10 договоров, 8 994 строки истории, 8 690 в пуле, 281 семья; чтение
  ~4,2 с, отбор 0,1 с (дизайн §3, §7). Задача 4 повторяет замер сборкой пула на свежем `gca_dev`
  (только чтение) и пишет время в devlog-черновик.
- Наборы тестов, которые трогает фича, сейчас выбирают: `tests/unit/test_suspicious_rules.py` — 58,
  `tests/integration/test_suspicious_api.py` — 90, `test_suspicious_panel.py` — 16,
  `test_our_price_inflation.py` — 26, `test_our_price_load.py` — 153, `test_our_price_offer_api.py`
  — 177, `test_our_price_single_rate.py` — 23, `test_ref_analogs_search.py` — 49,
  `test_stage_cache_tracking.py` — 35, `tests/unit/test_stage_cache.py` — 10,
  `test_work_variants_family_change.py` — 136, `test_work_variants_api.py` — 280,
  `test_semantic_api.py` — 197; фронт: `LineSheet.work.test.tsx` — 80, `SuspiciousTab.test.tsx` —
  25, `TopNav.test.tsx` — 9.

## Структура файлов

Бэкенд (`backend/`):

- Create: `services/price_votes.py`, `services/work_types_filter.py`, `services/work_prices.py`,
  `services/work_prices_cache.py`, `crud/work_prices_load.py`, `routers/work_prices.py`.
- Edit: `services/price_basis.py` (`HistoryContract`), `crud/our_price_load.py` (`load_history`),
  `services/suspicious_lines.py`, `crud/suspicious_lines.py`, `crud/our_price_inflation.py`,
  `crud/our_price.py`, `crud/reference_search.py`, `routers/tenders.py`, `services/stage_cache.py`
  (слушатель), `services/family_change.py`, `routers/semantic.py`, `main.py` (роутер, прогрев),
  `config.py` (`WORK_PRICES_POOL_ENABLED`).
- Tests: `tests/unit/test_price_votes.py`, `tests/unit/test_work_types_filter.py`,
  `tests/unit/test_work_prices_calc.py`, `tests/integration/test_work_prices_pool.py`,
  `tests/integration/test_work_prices_api.py`, `tests/integration/test_work_types_surfaces.py`,
  `tests/integration/test_work_prices_composition.py`; правки существующих — только там, где их
  требует новый ключ ответа или новый маршрут в литеральном наборе.

Фронт (`frontend/src/`):

- Create: `pages/work-prices/` (страницы, компоненты, хуки), `hooks/usePriceDisplayUrl.ts`,
  `components/ui/skeleton.tsx` (shadcn), `lib/scaleGeometry.ts` (перенос из
  `pages/tenders/our-price/scaleGeometry.ts`, реэкспорт со старого места).
- Edit: `App.tsx`, `components/layout/TopNav.tsx`, `lib/pageWidth.ts`, `services/queries.ts`,
  `services/queryKeys.ts`, `services/api/domain.ts`, `types/domain.ts`, `index.css`,
  `pages/tenders/our-price/PriceControls.tsx`, `pages/tenders/our-price/LineSheet.tsx`,
  `pages/contracts/SuspectItem.tsx`, `test/handlers.ts`, `test/fixtures.ts`.

Документы: `docs/reference/screens.md`, `docs/reference/money-axes.md`, `AGENTS.md` (роли,
ревизия), `docs/devlog/2026-12-20-work-prices.md`, при надобности `docs/TECH_DEBT.md`.

## Решения плана, которых нет в спеке

1. **Порядок:** сначала выносы без смены поведения (задача 1), затем вид на действующих страницах
   (2, 3), затем пул (4), расчёт (5), маршруты (6), правка состава (7), фронт (8–10). Действующие
   страницы раньше раздела: их равенство ответов — главный риск фичи, и он проверяется до того, как
   появится новый код, который мог бы его маскировать.
2. **`build_inflation_plan` живёт в `crud/our_price_inflation.py`** рядом с `plan_history_inflation`
   (тексты отказов — там), принимает датаклассы `SeriesData` и `EstimateDating`, объявленные там же.
3. **`contract_votes` принимает пары `(contract_id, Fraction)`**, а `_group_stats` «Подозрительных
   строк» сохраняет свою подпись и вызывает его — так её существующие тесты не меняются.
4. **Сброс пула и индекса подозрений — в одном слушателе** `stage_cache._on_after_commit`:
   `work_prices_pool_cache.invalidate()` третьей строкой под `_should_reset`;
   `suspicion_cache.invalidate()` — отдельным условием «записаны `contracts` или `tenders`».
5. **Ожидание запроса на сборку** — `threading.Condition` над замком кэша; запрос запоминает
   `generation` при входе (спека §3.2). Фоновый прогрев — `threading.Thread(daemon=True)` из
   `lifespan`.
6. **Счётчик SQL в тестах «после захвата пула»** — слушатель `before_cursor_execute` на движке
   тестовой сессии, включаемый фикстурой после `get_pool()`.
7. **Фронтовый хук карточки** `useWorkPricesCard` владеет меткой и инвалидацией частей; раскрытия и
   вкладка — отдельные `useQuery` с ключами под общим префиксом карточки, чтобы инвалидировать их
   одним вызовом.
8. **Ссылка «Вся история семьи»** из панели строки — в задаче 10, когда маршрут раздела уже есть.
9. **Пилюли НДС и приведения** — `PriceControls` получает проп `monthMode: "locked" | "free"`
   (по умолчанию `"locked"`, поведение тендера прежнее).

## Задачи

### Task 1: общие куски — голос договора, вид в истории, чистый план ИПЦ

**Files**
- Create: `backend/services/price_votes.py`, `backend/services/work_types_filter.py`
- Edit: `backend/services/suspicious_lines.py`, `backend/services/price_basis.py`,
  `backend/crud/our_price_load.py`, `backend/crud/our_price_inflation.py`
- Test: `backend/tests/unit/test_price_votes.py`, `backend/tests/unit/test_work_types_filter.py`,
  `backend/tests/integration/test_our_price_load.py` (новый класс про вид),
  `backend/tests/integration/test_our_price_inflation.py` (новый класс про `build_inflation_plan`)

**Interfaces**
- Потребляет: `_candidate_net`, `_group_stats`, `quartiles`, `MIN_CONTRACTS`, `MAX_SPREAD`,
  `ContractPrice` (`services/suspicious_lines.py`, существуют); `load_history`, `HistoryContract`,
  `plan_history_inflation`, `InflationPlan`, `_estimate_period` (существуют).
- Производит:

```python
# services/price_votes.py
MIN_CONTRACTS: int = 3
MAX_SPREAD: Decimal = Decimal(2)

@dataclass(frozen=True)
class VoteStats:
    usual: Fraction | None
    q1: Fraction | None
    q3: Fraction | None
    homogeneous: bool
    low: Fraction
    high: Fraction
    contracts: tuple[ContractPrice, ...]

def candidate_net(line: WorkHistoryLine) -> Fraction | None
def candidate_reason(line: WorkHistoryLine) -> str | None   # lump | no_vat_base | no_unit | below_min | None
def quartiles(values: Sequence[Fraction]) -> tuple[Fraction, Fraction]
def contract_votes(items: Iterable[tuple[int, Fraction]]) -> VoteStats

# services/work_types_filter.py
WorkTypeKey = int | None
def contracts_of_types(contracts: Sequence[HistoryContract], types: Collection[WorkTypeKey] | None) -> list[HistoryContract]
def parse_work_types(raw: str | None) -> frozenset[WorkTypeKey] | None   # DomainError 422 work_types_invalid

# services/price_basis.py — HistoryContract: + object_id: int | None = None, work_type_id: int | None = None, work_type_title: str | None = None

# crud/our_price_inflation.py
@dataclass(frozen=True)
class SeriesData: ...          # имя, примечание, updated_at, годы → строка значения
@dataclass(frozen=True)
class EstimateDating:
    estimate_id: int
    amendment_no: int | None
    prepared_on: date | None
    signed_date: date | None
    contract_number: str
def build_inflation_plan(series: SeriesData, dating: Sequence[EstimateDating], *, series_id: int, target_month: YearMonth | None) -> InflationPlan
```

Основание утверждений: спека §1, §4.1, §4.2, §5.

**Утверждения**
- `suspicious_lines` берёт `candidate_net`, `quartiles`, `MIN_CONTRACTS`, `MAX_SPREAD` из
  `price_votes` (имена в `suspicious_lines` остаются ре-экспортом), `_group_stats` считает через
  `contract_votes`; 58 тестов `test_suspicious_rules.py` и 90 + 16 интеграционных проходят без правок.
- `contract_votes` на 3 договорах даёт `usual` = медиана медиан, на 2 — `usual is None`, а `low`/`high`
  в обоих случаях — минимум и максимум **всех цен**, не медиан договоров;
  `homogeneous` ложно при `q3 = 2·q1 + ε` и истинно при `q3 = 2·q1`.
- `candidate_reason` возвращает причину ровно тогда, когда `candidate_net` возвращает `None`, по
  порядку `lump`, `no_vat_base`, `no_unit`, `below_min`; флаг `price_error` не проверяет (это
  решает пул, задача 4).
- `contracts_of_types(c, None)` — тот же список в том же порядке; `{None}` — только договоры без вида;
  набор без `None` их не возвращает; `parse_work_types("")` и `None` → `None`, `"3,none"` →
  `{3, None}`, `"x"` → 422 `work_types_invalid`.
- `load_history` отдаёт `object_id`, `work_type_id`, `work_type_title` договора (договор без вида —
  оба поля вида `None`); состав и порядок договоров и строк прежние (153 теста
  `test_our_price_load.py` проходят).
- `plan_history_inflation` = два чтения + `build_inflation_plan`: 26 тестов
  `test_our_price_inflation.py` проходят без правок; `build_inflation_plan` на тех же данных даёт тот
  же план и те же отказы (`amendment_date_missing`, `missing_inflation_years`,
  `inflation_target_missing`).

**Имена**
- Заводятся этой задачей: `price_votes`, `VoteStats`, `candidate_net`, `candidate_reason`,
  `contract_votes`, `work_types_filter`, `WorkTypeKey`, `contracts_of_types`, `parse_work_types`,
  `SeriesData`, `EstimateDating`, `build_inflation_plan`, поля `object_id`, `work_type_id`,
  `work_type_title`.
- Существуют, проверено `grep`-ом: `_candidate_net`, `_group_stats`, `quartiles`, `ContractPrice`,
  `GroupStats`, `build_suspicion_index`, `load_history`, `HistoryContract`, `plan_history_inflation`,
  `InflationPlan`, `_estimate_period`, `DomainError`.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/unit/test_price_votes.py tests/unit/test_work_types_filter.py tests/unit/test_suspicious_rules.py`
  — ДО: 58 (новых файлов нет), ПОСЛЕ: 58 + новые тесты задачи.
- Один раз в конце: `tests/integration/test_suspicious_api.py test_suspicious_panel.py
  test_our_price_load.py test_our_price_inflation.py` — ДО 90 + 16 + 153 + 26 = 285, ПОСЛЕ 285 +
  новые классы задачи.

### Task 2: «Подозрительные строки» по видам и сброс индекса

**Files**
- Edit: `backend/services/suspicious_lines.py`, `backend/crud/suspicious_lines.py`,
  `backend/services/stage_cache.py`, `frontend/src/pages/contracts/SuspectItem.tsx`,
  `frontend/src/types/domain.ts`, `frontend/src/test/fixtures.ts`
- Test: `backend/tests/integration/test_work_types_surfaces.py` (новый, класс «Подозрительные
  строки»), `backend/tests/integration/test_stage_cache_tracking.py` (новый класс про
  `suspicion_cache`), `frontend/src/pages/contracts/SuspiciousTab.test.tsx`

**Interfaces**
- Потребляет: `contract_votes`, `WorkTypeKey`, `HistoryContract.work_type_id` (задача 1);
  `suspicion_cache`, `_on_after_commit`, `_WRITES_KEY` (существуют).
- Производит:

```python
GroupKey = tuple[int, int, WorkTypeKey]   # (family_id, unit_id, work_type_id)
def build_suspicion_index(lines, neighbors, *, work_type_of: Mapping[int, WorkTypeKey] | None = None) -> SuspicionIndex
# GroupStats: + work_type_id: WorkTypeKey
# пункт ответа: + other_types: list[{work_type, usual, homogeneous, contracts}]
```

Основание утверждений: спека §2.2, §2.3, §9 пп. 2, 8а.

**Утверждения**
- Без `work_type_of` индекс равен прежнему (все договоры — группа `None`); 58 + 90 + 16 тестов
  проходят без правок, кроме ожидаемых новых ключей ответа.
- Равенство прежнему ответу списка подозрений и панели подозрения (после удаления `other_types` и
  `work_type`) — на двух фикстурах: все договоры одного известного вида и **все договоры без вида**
  (`work_type_id IS NULL`): группа `None` ведёт себя как прежняя единая группа.
- Фикстура «3 генподряда + 3 отделки + 1 без вида», строка отделки с ценой ×10 к генподряду и ×1 к
  отделке: подозрения нет; та же строка ×10 к отделке — подозрение; группа генподряда в
  `other_types` строки отделки есть, подозрение по ней не ставится.
- После коммита, записавшего `contracts` (правка вида договора), `tenders` (смена вида тендера с
  договорами) или выравнивание при привязке, следующий запрос списка подозрений строит индекс
  заново (счётчик вызовов загрузчика +1); запись только в `kp_line_comments` индекс не сбрасывает.
- `grep` по `backend/crud backend/services backend/routers` не находит сырого SQL, пишущего
  `contracts` или `tenders`.
- Фронт: «Показать другие виды» в блоке цен группы — выключен по умолчанию; включённый показывает
  `other_types` таблицей того же вида; при пустом `other_types` переключателя нет.

**Имена**
- Заводятся этой задачей: аргумент `work_type_of`, поле `GroupStats.work_type_id`, ключ ответа
  `other_types`, проп `SuspectItem` для переключателя.
- Существуют, проверено `grep`-ом: `build_suspicion_index`, `SuspicionIndex`, `GroupStats`,
  `suspicion_cache`, `_on_after_commit`, `_should_reset`, `update_contract`,
  `_reconcile_work_types_on_link`, `GroupPricesTable`, `SuspectItem`.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/integration/test_work_types_surfaces.py tests/integration/test_stage_cache_tracking.py`
  — ДО: 35, ПОСЛЕ: 35 + новые.
- В конце: `tests/unit/test_suspicious_rules.py tests/integration/test_suspicious_api.py
  tests/integration/test_suspicious_panel.py` — 164 + правки ключей.
- Фронт (из `C:\`): `npx vitest run src/pages/contracts/SuspiciousTab.test.tsx` — ДО 25, ПОСЛЕ 25 +
  новые.

### Task 3: «Против нашей цены» — свой вид и подключённые виды

**Files**
- Edit: `backend/crud/our_price.py`, `backend/crud/reference_search.py`, `backend/routers/tenders.py`,
  `frontend/src/pages/tenders/our-price/LineSheet.tsx`, `frontend/src/types/domain.ts`,
  `frontend/src/services/queries.ts`, `frontend/src/services/api/domain.ts`,
  `frontend/src/test/fixtures.ts`, `frontend/src/test/handlers.ts`
- Test: `backend/tests/integration/test_work_types_surfaces.py` (классы «сцена», «панель»,
  «справочный поиск»), `frontend/src/pages/tenders/our-price/LineSheet.work.test.tsx`

**Interfaces**
- Потребляет: `contracts_of_types`, `parse_work_types` (задача 1); `_Head`, `_load_head`,
  `_build_scene`, `ladder_for`, `WorkHistory`, `HistoryIndex`, `plan_history_inflation`,
  `search_reference` (существуют).
- Производит:

```python
# _Head: + work_type_id: int | None
@dataclass(frozen=True)
class OtherTypeLadder:
    work_type: WorkTypeRef | None
    rung: str | None
    contracts: int
    analogs: int
    range: PriceRange | None
    refused: Refusal | None
# query-параметр extra_work_types у .../lines/{position_item_id} и .../reference-search
# ответы сцены и панели: + tender_work_type, available_work_types; панель: + other_types
```

Основание утверждений: спека §2.1, §2.3, §4.2, §9 пп. 2, 5.

**Утверждения**
- Однородная фикстура (все договоры и тендер — один вид): ответы этапа, КП, панели строки и
  справочного поиска без `extra_work_types` равны ответам до задачи после удаления ключей
  `tender_work_type`, `available_work_types`, `other_types`, `work_type` — сравнение словарей; 177 +
  23 + 49 тестов проходят с правками только этих ключей.
- Фикстура «генподряд + отделка + без вида», тендер — генподряд: ни одна ступень, вилка, медиана
  класса и сумма статей не содержит договоров отделки и без вида; договор отделки без даты ДС не
  срывает приведение (ответ 200 с планом); с `extra_work_types=<отделка>,none` — два элемента
  `other_types`, медиана своего вида та же, что без параметра; отделка без даты ДС — элемент с
  `refused.code == "amendment_date_missing"` и без цен, остальной ответ с ценами.
- **Тендер и все договоры без вида** (`work_type_id IS NULL` у всех): ответы этапа, КП, панели строки и
  справочного поиска без `extra_work_types` равны ответам до задачи после удаления новых ключей —
  та же проверка словарей, что для однородной фикстуры известного вида.
- Тендер без вида и договоры только генподряда: своих ступеней нет, `tender_work_type is None`;
  подключение генподряда даёт `other_types` с ценами.
- Справочный поиск с `extra_work_types` отдаёт строки подключённых видов с `work_type`, приведённые
  по плану своего вида.
- Фронт: переключатель «Другие виды договоров» выключен с подсказкой при пустом
  `available_work_types`; выбранные виды попадают в `extra_work_types` запроса панели; блок
  `other_types` показывает вид, ступень, договоры, вилку, медиану; `refused` — текстом отказа.

**Имена**
- Заводятся этой задачей: `OtherTypeLadder`, `extra_work_types`, `tender_work_type`,
  `available_work_types`, `other_types` (панель).
- Существуют, проверено `grep`-ом: `_Head`, `_load_head`, `_build_scene`, `_scene_for`,
  `ladder_for`, `WorkHistory`, `HistoryIndex`, `class_contracts`, `net_by_root`,
  `search_reference`, `search_context`, `WorkComparison`, `LineSheet`, `useOurPriceLine`.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/integration/test_work_types_surfaces.py` — ДО: классы
  задачи 2, ПОСЛЕ: + классы задачи 3.
- В конце: `tests/integration/test_our_price_offer_api.py test_our_price_single_rate.py
  test_ref_analogs_search.py` — ДО 177 + 23 + 49 = 249, ПОСЛЕ 249.
- Фронт: `npx vitest run src/pages/tenders/our-price/LineSheet.work.test.tsx` — ДО 80, ПОСЛЕ 80 +
  новые.

### Task 4: пул раздела и кэш с меткой версии

**Files**
- Create: `backend/crud/work_prices_load.py`, `backend/services/work_prices_cache.py`,
  `backend/services/work_prices.py` (только датаклассы пула)
- Edit: `backend/services/stage_cache.py`, `backend/main.py`, `backend/config.py`
- Test: `backend/tests/integration/test_work_prices_pool.py`

**Interfaces**
- Потребляет: `load_history`, `load_work_history`, `candidate_net`, `candidate_reason` (задача 1),
  `_price_ok`, `_weight_ok`, `_WEIGHT`, `_variant_infos`, `SeriesData`, `EstimateDating`,
  `_should_reset`, `run_startup_maintenance` (существуют).
- Производит:

```python
@dataclass(frozen=True)
class PoolLine: ...          # поля — спека §3.1
@dataclass(frozen=True)
class RejectedLine:
    position_item_id: int
    contract_id: int
    family_id: int
    reason: str
@dataclass(frozen=True)
class WorkPricesPool:
    version: str
    contracts: Mapping[int, HistoryContract]
    lines: tuple[PoolLine, ...]
    rejected: tuple[RejectedLine, ...]
    sql_excluded: Mapping[int, Mapping[str, int]]
    series: Mapping[int, SeriesData]
    dating: Mapping[int, EstimateDating]
    # справочники: work_types, categories, rate_classes, families, variants, contexts

def load_work_prices_pool(db: Session, *, version: str) -> WorkPricesPool

class WorkPricesPoolCache:
    boot_id: str
    def generation(self) -> int
    def invalidate(self) -> None
    def get_pool(self, session_factory: Callable[[], Session]) -> WorkPricesPool
    def warm_in_background(self, session_factory: Callable[[], Session]) -> threading.Thread

work_prices_pool_cache: WorkPricesPoolCache
# config: WORK_PRICES_POOL_ENABLED: bool = True
```

Основание утверждений: спека §3.1–§3.3, §5, §9 пп. 6, 8.

**Утверждения**
- Сборка открывает транзакцию `REPEATABLE READ, READ ONLY` (проверка — `SHOW transaction_isolation`
  внутри сборки = `repeatable read`); все чтения пула — в ней.
- Строка с корректной ценой и `PriceErrorMark` — в `rejected` с причиной `price_error`, в `lines`
  её нет; комплект — `lump`; без базы НДС — `no_vat_base`; нетто 0,5 ₽ — `below_min`.
- `sql_excluded` по семье: по одной строке на причину `chapter`, `no_variant`, `archived`, `system`,
  `no_price`, `no_weight`, `no_chain` — счётчик ровно у своей причины; выражения цены и веса — те же
  объекты, что в `load_work_history` (импорт, `is`-сравнение в тесте).
- Метка `boot_id:seq`; у двух последовательных сборок метки разные.
- Две параллельные `get_pool` при пустом кэше — загрузчик вызван один раз, обе получают один объект.
- Запись (коммит вне `DECISION_TABLES`) во время сборки: ожидавший запрос получает эту сборку
  (её метка и данные без записи), пул не становится текущим; следующий `get_pool` — новая метка и
  данные с записью. Запрос, вошедший после записи, пока идёт сборка, начатая до неё, её не
  принимает и получает следующую.
- Коммит только в `kp_line_agreements` с `mark_decision_write` метку не меняет.
- `lifespan` запускает прогрев; запрос до его конца ждёт на замке и получает прогретый пул.
- Замер на `gca_dev` (только чтение): время сборки и число строк пула — в черновик devlog;
  расхождение с дизайном §3 больше 10 % по числу строк — отчёт оркестратору до следующей задачи.

**Имена**
- Заводятся этой задачей: `PoolLine`, `RejectedLine`, `WorkPricesPool`, `load_work_prices_pool`,
  `WorkPricesPoolCache`, `work_prices_pool_cache`, `WORK_PRICES_POOL_ENABLED`.
- Существуют, проверено `grep`-ом: `load_work_history`, `_variant_infos`, `_price_ok`, `_weight_ok`,
  `_WEIGHT`, `PriceErrorMark`, `DECISION_TABLES`, `mark_decision_write`, `_should_reset`,
  `stage_scene_cache`, `typical_rates_cache`, `lifespan`, `run_startup_maintenance`.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/integration/test_work_prices_pool.py` — ДО 0, ПОСЛЕ —
  новые тесты задачи.
- В конце: `tests/integration/test_stage_cache_tracking.py tests/unit/test_stage_cache.py` — ДО 35 +
  новые задачи 2 + 10, ПОСЛЕ то же.

### Task 5: расчёт раздела — чистые функции над пулом

**Files**
- Edit: `backend/services/work_prices.py`
- Test: `backend/tests/unit/test_work_prices_calc.py`

**Interfaces**
- Потребляет: `WorkPricesPool`, `PoolLine` (задача 4), `contract_votes`, `VoteStats`,
  `build_inflation_plan` (задача 1), `parse_query`, `normalize_job_title_with_lemmatization`,
  `_mode_then_larger` (существуют).
- Производит:

```python
@dataclass(frozen=True)
class Display:
    vat_mode: str
    single_rate: Decimal | None
    series_id: int | None
    target_month: YearMonth | None
@dataclass(frozen=True)
class Selection:
    work_types: frozenset[WorkTypeKey] | None
    zone: Zone | None
    rate_class_id: int | None
    period_from: YearMonth | None
    period_to: YearMonth | None
    values: Mapping[int, frozenset[int | None]]
    q: tuple[str, ...] | None
@dataclass(frozen=True)
class TypeStats: ...   # поля — спека §4.4

def resolve_display(pool: WorkPricesPool, contract_ids: Collection[int], display: Display) -> ResolvedDisplay
def family_list(pool, *, category_id, unit_id, work_types, q, sort, display) -> FamilyListResult
def family_card(pool, family_id: int, selection: Selection, display: Display) -> FamilyCardResult
def variant_contexts(pool, family_id: int, variant_id: int, selection, display) -> list[ContextRow]
def context_lines(pool, family_id: int, context_id: int, selection, display) -> list[LineRow]
def family_contracts(pool, family_id: int, selection, display) -> ContractsResult
```

Основание утверждений: спека §4.2–§4.6, §5, §9 пп. 3–6.

**Утверждения**
- `resolve_display`: ряд без месяца — месяц `current_period()`; `single` без ставки — ставка по
  `_mode_then_larger` из ставок договоров; план — `build_inflation_plan` только по сметам переданных
  договоров: договор вне набора без даты ДС отказа не даёт, внутри — 422 с его номером.
- При `net` и `single` медиана вида = показанная медиана нетто (сверка с `contract_votes` на нетто);
  `ratio` и `deviation` одинаковы при `net`, `own`, `single`.
- «2 генподряда + 1 отделка»: два `TypeStats` без `usual`, `low`/`high` — крайние строки вида; семья
  не в `families_with_usual`, её строки не в `lines_under_usual`.
- Строгая зона: строк зоны нет — все блоки карточки пусты, цен другой зоны нет.
- Фасеты: «не уточнено» — значение `none`, конфликт — `conflict`, выбор `none` не совпадает с
  конкретным значением; внутри параметра — ИЛИ, между параметрами — И.
- Поиск: совпадение по названию семьи — `match.kind == "family"`, по строке — `"line"` с её
  названием; карточка с `q` берёт только контексты с совпавшей строкой.
- «Договоры»: договор с двумя общими вариантами — в `early`; отклонение — медиана отношений минус 1,
  только против договоров того же вида.
- `TypeStats.objects` — число различных `object_id`: два договора одного объекта — 1 объект; два
  разных объекта с одинаковым названием — 2 объекта; `contractors` — по `contractor_id`.
- `excluded` карточки = причины `rejected` семьи + `sql_excluded` семьи, без фильтров карточки.
- Карточка и индекс подозрений (задача 2) на одних строках дают одинаковые `usual`, число договоров
  и `homogeneous`.

**Имена**
- Заводятся этой задачей: `Display`, `Selection`, `TypeStats`, `ResolvedDisplay`, `resolve_display`,
  `family_list`, `FamilyListResult`, `family_card`, `FamilyCardResult`, `variant_contexts`,
  `ContextRow`, `context_lines`, `LineRow`, `family_contracts`, `ContractsResult`.
- Существуют, проверено `grep`-ом: `parse_query`, `normalize_job_title_with_lemmatization`,
  `_mode_then_larger`, `current_period`, `YearMonth`, `Zone`.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/unit/test_work_prices_calc.py` — ДО 0, ПОСЛЕ — новые.

### Task 6: маршруты раздела

**Files**
- Create: `backend/routers/work_prices.py`
- Edit: `backend/main.py`
- Test: `backend/tests/integration/test_work_prices_api.py`

**Interfaces**
- Потребляет: `work_prices_pool_cache.get_pool` (задача 4), функции задачи 5, `parse_work_types`,
  `validate_display_params`, `parse_target_month`, `get_current_user`, `_auth_dep` (существуют).
- Производит: маршруты `GET /api/v1/work-prices/families`, `…/families/{family_id}`,
  `…/families/{family_id}/variants/{variant_id}/contexts`,
  `…/families/{family_id}/contexts/{context_id}/lines`, `…/families/{family_id}/contracts`; ответы
  — спека §6, в каждом `pool_version`, `caption`, `inflation`, `target_month`, `single_rate`,
  `rate_options`.

Основание утверждений: спека §3.2, §6, §9 п. 8.

**Утверждения**
- Любой вошедший получает 200; без входа — 401; `family.can_edit` истинно только у `admin`.
- После `get_pool` обработчики пяти маршрутов не выполняют ни одного SQL-оператора (счётчик
  `before_cursor_execute` = 0), в том числе список с `q` и карточка с приведением.
- Вариант или контекст, которых нет в пуле, — 404 `not_in_pool` с `pool_version`; неизвестная
  семья — 404 `family_not_found`; `q` из одного знака — 422 `search_query_invalid`; `work_types=x`
  — 422 `work_types_invalid`; месяц без ряда — 400 текстом `validate_display_params`.
- Метки ответов карточки и раскрытия, запрошенных без записи между ними, равны; с записью между
  ними — различны.
- Ответ на `gca_test`-фикстуре из 10 договоров: список и карточка — до 1 с на собранном пуле
  (замер в тесте с запасом ×3, точный замер — на стенде в задаче 10).

**Имена**
- Заводятся этой задачей: `routers/work_prices.py`, `router` в нём.
- Существуют, проверено `grep`-ом: `validate_display_params`, `parse_target_month`,
  `get_current_user`, `_auth_dep`, `DomainError`.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/integration/test_work_prices_api.py` — ДО 0, ПОСЛЕ — новые.

### Task 7: правка состава — отпечаток ожидания, перенос в новую семью

**Files**
- Edit: `backend/services/family_change.py`, `backend/routers/semantic.py`
- Test: `backend/tests/integration/test_work_prices_composition.py`,
  `backend/tests/integration/test_semantic_api.py` (литеральный набор маршрутов),
  `backend/tests/integration/test_work_variants_api.py` (ключ `pending_at` в ответе)

**Interfaces**
- Потребляет: `request_family_change`, `cancel_pending_family`, `clear_pending`, `_acquire_single`,
  `_load_context`, `create_family`, `activate_family`, `require_category`, `_mutating`,
  `_STATUS_CONFLICT`, `ContextOperationError` (существуют).
- Производит:

```python
# FamilyChangeOutcome: + pending_at: datetime | None
@dataclass(frozen=True)
class PendingFingerprint:
    family_id: int
    at: datetime
def cancel_pending_family(db, *, context_id: int, actor_id: int, expected: PendingFingerprint | None = None) -> None
def create_family_and_move(db, *, context_id: int, title: str, definition: str, family_category_id: int, actor_id: int) -> tuple[int, FamilyChangeOutcome]
# POST /api/v1/semantic/contexts/{context_id}/new-family  (require_admin)
# DELETE /api/v1/semantic/contexts/{context_id}/pending-family?expected_family_id=&expected_at=
```

Основание утверждений: спека §7, §9 п. 7.

**Утверждения**
- Перенос контекста с вариантом отдаёт `outcome == "pending"` и `pending_at`, равный
  `catalog_contexts.pending_at`.
- `new-family` на контексте с вариантом: семья действующая, единица — единица строки каталога
  контекста, исход `pending`, событие `family_created` есть; на архивном контексте — 409
  `context_archived`, новой строки в `work_families` и события `family_created` нет; дубль
  действующей семьи — 409 `family_exists` с `family_id`.
- `DELETE` с отпечатком текущего ожидания — ожидание снято, ответ — карточка; ожидание A заменено на
  B — 409 `pending_changed` с `pending.family_id == B`, ожидание B на месте; A применено — 409 с
  `pending is None`, контекст не изменился; только один из двух параметров — 422
  `pending_fingerprint_incomplete`; без параметров — прежнее поведение (136 + 280 тестов проходят).
- `member` получает 403 на `new-family` и на `DELETE` с отпечатком.

**Имена**
- Заводятся этой задачей: `PendingFingerprint`, `create_family_and_move`, поле
  `FamilyChangeOutcome.pending_at`, коды `pending_changed`, `pending_fingerprint_incomplete`.
- Существуют, проверено `grep`-ом: `FamilyChangeOutcome`, `request_family_change`,
  `cancel_pending_family`, `clear_pending`, `_acquire_single`, `create_family`, `activate_family`,
  `require_category`, `duplicate_active_family`, `_mutating`, `_STATUS_CONFLICT`,
  `ContextOperationError`, `require_admin`.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/integration/test_work_prices_composition.py` — ДО 0,
  ПОСЛЕ — новые.
- В конце: `test_work_variants_family_change.py test_work_variants_api.py test_semantic_api.py` — ДО
  136 + 280 + 197 = 613, ПОСЛЕ 613 + правки ключа и литерального набора.

### Task 8: фронт — раздел и список семей

**Files**
- Create: `frontend/src/pages/work-prices/WorkPricesListPage.tsx`, `WorkPricesSummary.tsx`,
  `FamilyRow.tsx`, `FamilyFilters.tsx`, `ContractsAroundMedian.tsx`,
  `frontend/src/hooks/usePriceDisplayUrl.ts`, `frontend/src/components/ui/skeleton.tsx` (shadcn),
  `frontend/src/lib/scaleGeometry.ts`
- Edit: `App.tsx`, `components/layout/TopNav.tsx`, `lib/pageWidth.ts`,
  `pages/tenders/our-price/PriceControls.tsx`, `pages/tenders/our-price/scaleGeometry.ts`
  (реэкспорт), `services/queries.ts`, `services/queryKeys.ts`, `services/api/domain.ts`,
  `types/domain.ts`, `index.css`, `test/handlers.ts`, `test/fixtures.ts`
- Test: `frontend/src/pages/work-prices/WorkPricesListPage.test.tsx`,
  `frontend/src/components/layout/TopNav.test.tsx`

**Interfaces**
- Потребляет: маршрут списка (задача 6), `PriceControls`, `RecalcOverlay`, `useInflationSeries`
  (существуют).
- Производит: `usePriceDisplayUrl()`, `workPricesApi`, `useWorkPricesList`, проп
  `PriceControls.monthMode`, маршрут `/work-prices`, пункт меню «Цены работ», токены `--level1`,
  `--level2`, `--rail`, `--rail-strong`, `--work-type-*`.

Основание утверждений: спека §8.1–§8.4, дизайн §6.1, §6.2, §6.6.

**Утверждения**
- Пункт «Цены работ» виден `member` и `admin`; маршрут широкий.
- НДС, приведение, `category`, `unit`, `sort`, `work_types`, `q` живут в адресе; перезагрузка
  страницы восстанавливает выбор.
- Строка семьи с одним видом — без метки вида; с двумя — две строки цены с метками; без медианы —
  диапазон и подпись «медианы нет: меньше трёх договоров у каждого вида».
- Смена фильтра держит прежние строки под `RecalcOverlay`; первая загрузка — `Skeleton`.
- Переход в карточку несёт `q` только у семьи с `match.kind == "line"`.
- `PriceControls` без `monthMode` ведёт себя как прежде (тесты тендера не меняются).

**Имена**
- Заводятся этой задачей: перечисленные в «Производит» и в Files.
- Существуют, проверено `grep`-ом: `PriceControls`, `InflationControls`, `VatModeControls`,
  `RecalcOverlay`, `useInflationSeries`, `NAV`, `WIDE_PAGE_ROUTES`, `isWidePagePath`.

**Проверка**
- Фронт (из `C:\`): `npx vitest run src/pages/work-prices src/components/layout/TopNav.test.tsx
  src/pages/tenders/our-price/PriceControls.test.tsx` — ДО 9 + 1, ПОСЛЕ + новые; `npx tsc -b`,
  `npx eslint src`.
- Приёмка оркестратором: снимок списка в обеих темах рядом с макетом той же ширины.

### Task 9: фронт — карточка семьи (чтение)

**Files**
- Create: `frontend/src/pages/work-prices/WorkPricesFamilyPage.tsx`, `FamilyHead.tsx`,
  `TypeFilter.tsx`, `PricePlate.tsx`, `PriceCloud.tsx`, `CompositionTab.tsx`, `FacetBar.tsx`,
  `VariantRow.tsx`, `ContextRows.tsx`, `EstimateLines.tsx`, `ContractsTab.tsx`, `ExcludedLines.tsx`,
  `useWorkPricesCard.ts`
- Edit: `App.tsx`, `services/queries.ts`, `services/queryKeys.ts`, `services/api/domain.ts`,
  `types/domain.ts`, `test/handlers.ts`, `test/fixtures.ts`
- Test: `frontend/src/pages/work-prices/WorkPricesFamilyPage.test.tsx`,
  `frontend/src/pages/work-prices/useWorkPricesCard.test.tsx`

**Interfaces**
- Потребляет: маршруты карточки и частей (задача 6), `usePriceDisplayUrl` (задача 8), `Tabs`,
  `RecalcOverlay`, `scaleGeometry` (существуют / задача 8).
- Производит: маршрут `/work-prices/:familyId`, `useWorkPricesCard`, хуки частей.

Основание утверждений: спека §8.2–§8.4, §8.7, дизайн §6.3–§6.6, §7.

**Утверждения**
- `tab` в адресе (`composition` по умолчанию, `contracts`); фильтр состава действует на обе вкладки.
- Каждый выбранный вид — свой блок плиты; общей медианы нет; меньше трёх договоров — диапазон
  строк и подпись дизайна §6.3.
- Варианты с одним договором свёрнуты строкой «Ещё N вариантов…»; с неуточнёнными параметрами —
  отдельной группой.
- Три ступени раскрытия: вариант → контексты → строки сметы, раскрытия грузятся по требованию.
- Ответ раскрытия с другой `pool_version` или 404 `not_in_pool` — перезапрос карточки, раскрытий и
  вкладки разом, старые данные под `RecalcOverlay`; раскрытие исчезнувшего контекста свёрнуто с
  пометкой «Контекст изменился, состав обновлён».
- «Не вошли в цены: N строк» с причинами словами (спека §8.7).

**Имена**
- Заводятся этой задачей: перечисленные в Files и `useWorkPricesFamily`, `useWorkPricesContexts`,
  `useWorkPricesLines`, `useWorkPricesContracts`.
- Существуют, проверено `grep`-ом: `Tabs`, `TabsList`, `TabsTrigger`, `TabsContent`,
  `RecalcOverlay`, `keepPreviousData`.

**Проверка**
- Фронт: `npx vitest run src/pages/work-prices` — ДО — тесты задачи 8, ПОСЛЕ — + новые; `tsc`,
  `eslint`.
- Приёмка: снимки карточки (обе вкладки, раскрытия трёх ступеней) в обеих темах рядом с макетом.

### Task 10: фронт — правка состава и вход из «Против нашей цены»

**Files**
- Create: `frontend/src/pages/work-prices/CompositionMenu.tsx`, `MoveToFamilyDialog.tsx`,
  `MoveToNewFamilyDialog.tsx`, `ExcludeContextDialog.tsx`, `SessionChanges.tsx`
- Edit: `pages/work-prices/ContextRows.tsx`, `services/queries.ts` (`useCreateFamilyAndMove`,
  отпечаток в `useCancelPendingFamily`), `services/api/domain.ts`, `types/domain.ts`,
  `pages/tenders/our-price/LineSheet.tsx` (ссылка «Вся история семьи»), `test/handlers.ts`
- Test: `frontend/src/pages/work-prices/CompositionMenu.test.tsx`,
  `frontend/src/pages/tenders/our-price/LineSheet.work.test.tsx`

**Interfaces**
- Потребляет: `POST …/family`, `POST …/new-family`, `DELETE …/pending-family` с отпечатком (задача
  7), `useAssignFamily`, `useCancelPendingFamily`, `useWorkFamilies`, `useFamilyCategories`,
  `EntityCombobox`, `AlertDialog` (существуют).
- Производит: `useCreateFamilyAndMove`, меню и диалоги правки.

Основание утверждений: спека §8.5, §8.6, дизайн §6.4.

**Утверждения**
- Меню «⋯» рендерится только при `family.can_edit`.
- «Перенести в другую семью» предлагает только действующие семьи той же единицы, без текущей.
- «Перенести в новую семью»: единица показана и не правится; `family_exists` — «Такая семья уже
  есть» с переходом к переносу в неё.
- «Исключить из семьи» — `AlertDialog` с «Отменить нельзя».
- «Правки состава в этой сессии»: у ожидающего переноса — «Отменить перенос» с отпечатком из ответа;
  `409 pending_changed` с `pending: null` — «Отменить нельзя: перенос уже применён», с другим
  ожиданием — «…: перенос заменён другим»; кнопка пропадает, карточка перезапрашивается.
- После любой правки инвалидируются ключи раздела целиком.
- Панель строки «Против нашей цены»: ссылка «Вся история семьи» ведёт в `/work-prices/:familyId` с
  зоной и видом строки.

**Имена**
- Заводятся этой задачей: перечисленные в Files, `useCreateFamilyAndMove`.
- Существуют, проверено `grep`-ом: `useAssignFamily`, `useCancelPendingFamily`, `useWorkFamilies`,
  `useFamilyCategories`, `EntityCombobox`, `AlertDialog`, `WorkComparison`.

**Проверка**
- Фронт: `npx vitest run src/pages/work-prices src/pages/tenders/our-price/LineSheet.work.test.tsx`
  — ДО — тесты задач 8–9 и 80 + задачи 3, ПОСЛЕ — + новые; `tsc`, `eslint`.
- Приёмка на стенде (папка на ветке, фронт 5175, бэкенд из ветки на `gca_dev`, только чтение кроме
  правки состава в отдельной учётке-администраторе, заведённой и убранной скриптом
  `tasks/stand-accounts/`): обе темы, роли `admin` и `member`, снимки рядом с макетом той же ширины,
  ховеры; замер скорости спеки §9 п. 10 — в devlog.

## Команды проверки

- По задаче: указаны в самой задаче.
- По фиче целиком: `just ci` в GitHub Actions после каждого пуша (`gh run list`), стенд — в задаче 10.

## Финальные документы

- `docs/reference/screens.md`, `docs/reference/money-axes.md`, `AGENTS.md` (роли, ревизия) — по
  спеке §10, отдельным коммитом после задачи 10.
- `docs/devlog/2026-12-20-work-prices.md` — замеры (пул, скорость, волна), отступления от плана,
  уроки.
- `docs/TECH_DEBT.md` — если замер во время волны покажет, что пересборка мешает (спека §3.3).
