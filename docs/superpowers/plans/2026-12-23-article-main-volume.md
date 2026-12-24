# План: Главный объём статьи, очередь 1 — нулевой цикл

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task.

**Спека:** [`docs/superpowers/specs/2026-12-23-article-main-volume-design.md`](../specs/2026-12-23-article-main-volume-design.md),
гейт 2 пройден 23.12.2026 (ревью Codex редакции 2: «можно переходить к плану»)
**Дизайн:** [`docs/superpowers/design/2026-12-14-article-main-volume.md`](../design/2026-12-14-article-main-volume.md), макет
[`page.html`](../design/2026-12-14-article-main-volume/page.html)
**Ветка:** `feat/article-main-volume`, черновой PR #138

**Редакция 1, 23.12.2026.**

**Редакция 2, 23.12.2026** — по ревью Codex к `ac1c1155`: объект истории по ID и охват при `min_objects = 2` (задача 4), базы НДС
всех участников этапа в разборе (задача 4), путь фонового запроса до экрана и администратора (задачи 5–7), проверки задач 4 и 5
разведены, команды полные. `main` влит в ветку: `object_id` и `work_type_id` договора и вид работ тендера уже в коде.

**Goal:** на нулевом цикле раздел КП сравнивается с договорами целиком, ставкой за главный объём; объём называет модель, арифметика
сверяет, администратор подтверждает спорное.

**Architecture:** чистые функции (строки → запрос → владельцы, объём, цена → сравнение) без базы; загрузчик и поток запросов
вокруг них; сцена этапа получает готовые разделы и отдаёт их итогам и ответу. Построчный расчёт `evaluate_offer` не меняется.

**Tech Stack:** FastAPI, SQLAlchemy 2.0, PostgreSQL, pytest; React, TanStack Query, shadcn/ui, MSW, Vitest; OpenRouter.

## Global Constraints

- **Без видов приложение отвечает как до фичи**: ответы этапа, разбора и панели строки посимвольно прежние, новых ключей нет.
- **Каждая строка считается один раз**: либо раздел целиком, либо его строки. Каждая строка статьи имеет одного владельца.
- **Наружу** уходят наименования, разделы, единицы, описания видов, безымянные номера мест и объёмы **участника**. Никогда —
  цены, суммы, подрядчики, договоры, объекты, корпуса, объём заказчика.
- **Каталог не трогать**: `claim_paused` не читается и не пишется, `semantic_jobs` не меняется. Суточный бюджет общий.
- Деньги — `Decimal`, считает сервер, в ответе только пары `{net, shown}`. Отклонения и медианы — по нетто.
- `below` в ядре и ответе — со знаком минус; модуль берёт только показ.
- Чтение — любой вошедший; запись видов и подтверждений — `require_admin`, свой на каждом маршруте.
- Литералы — дословно из спеки: состояния и причины §3.4, §3.5, §5.1, коды отказов §1 и §6, `RUN_SECTION_VOLUME_WORKER`.
- `gca_dev` — только чтение. Тесты — `gca_test`, `pytest -n 0`:
  `TEST_DATABASE_URL="postgresql+psycopg://postgres@localhost:5459/gca_test"`. Стенд фичи — копия базы (задача 7).
- Репозиторий публичный: в тестах и фикстурах вымышленные объекты, подрядчики, адреса и цены.
- Компоненты — только shadcn/ui; лоадер — `RecalcOverlay`. Фронтовые тесты запускать из `C:\…` (заглавная буква диска).
- **Исполнение**: исполнители — Sonnet 5.5, гоняют только наборы своей «Проверки»; полный `just ci` — GitHub Actions.
- **Проверки по риску** (решения пользователя 28.10 и 10.11.2026, отступление от `docs/process/implementation.md`): ревью
  Opus, не больше 7 снятий на задачу, — задачи 2, 3, 4, 5. Задача 1 — ревью по изменённому. Задачи 6, 7 — приёмка
  оркестратором: тесты, `tsc`, `eslint`, снимок рядом с макетом. Итоговое ревью — Codex.

## Review Focus

1. Двойной счёт и знак: раздел вместе со строками, группа системы поперёк границы, статья, где отклонение дают только разделы.
2. Раздел с неполной ценой или неподтверждённым объёмом попал в итоги **или в историю** другого тендера.
3. Разбор участника считает разделы без других участников этапа: признак «предусмотрена» разойдётся с экраном этапа.
4. Имя корпуса, цена или объём заказчика в теле запроса; два захвата на один остаток бюджета.
5. Старое подтверждение действует после смены строк, семей или ответа модели.

## Замеры для плана

- Наборы, которых касается фича, сейчас выбирают: `test_our_price_offer_api.py` — 177, `test_our_price_round_api.py` — 84,
  `test_our_price_single_rate.py` — 23, `test_our_price_inflation.py` — 33, `test_stage_cache_api.py` — 24,
  `test_stage_cache_tracking.py` — 40, `test_work_families.py` — 138, `test_work_variants_family_merge.py` — 30,
  `test_semantic_queue_worker.py` — 77, `test_semantic_queue_cost.py` — 34, `test_semantic_queue_runner.py` — 27,
  `test_provider_budget_pause.py` — 60; unit: `test_breakdown_totals.py` — 9, `test_analog_totals.py` — 56,
  `test_our_price_systems.py` — 38, `test_semantic_queue_privacy.py` — 100.
- Фронт: `OurPriceOfferPage` — 116, `OurPriceRoundPage` — 66, `LineSheet.work` — 95, `OfferTree` — 29, `ParticipantCard` — 26, `breakdownModel` — 25,
  `OfferComposition` — 10, `VerdictCard` — 8, `offerFilter` — 4.
- Модель: 20 разных запросов на 92 пары «смета × статья», 0,12 $; место раздела понадобилось 4 запросам.

## Структура файлов

Бэкенд (`backend/`):

- Create: `alembic/versions/2026_12_23_0041-section_kinds.py`, `services/section_kinds.py`, `services/section_rows.py`,
  `services/section_volume_request.py`, `services/section_volume.py`, `services/section_volume_runner.py`,
  `services/section_compare.py`, `crud/section_load.py`, `crud/section_scene.py`, `routers/section_kinds.py`.
- Edit: `models.py`, `cli.py`, `config.py`, `.env.example`, `main.py`, `services/work_families.py`,
  `services/semantic_cost.py`, `services/semantic_privacy.py`, `services/our_price.py`, `crud/our_price.py`.
- Test: unit — `test_section_rows.py`, `test_section_volume_request.py`, `test_section_volume.py`, `test_section_compare.py`,
  `test_section_totals.py`; integration — `test_section_kinds_schema.py`, `test_section_volume_queue.py`,
  `test_section_scene.py`, `test_section_kinds_api.py`.

Фронт (`frontend/src/pages/tenders/our-price/`):

- Create: `SectionKindRow.tsx`, `SectionDetails.tsx`, `SectionKindDialog.tsx`, `sectionModel.ts` и тесты к ним.
- Create в задаче 7: `SectionRequestDialog.tsx`.
- Edit: `OfferArticlesTable.tsx`, `OfferTree.tsx`, `OfferComposition.tsx`, `breakdownModel.ts`, `offerFilter.ts`,
  `VerdictCard.tsx`, `ParticipantCard.tsx`, `LineSheet.tsx`, `ourPriceCopy.ts`; `types/domain.ts`, `services/queries.ts`,
  `services/queryKeys.ts`, `services/api/domain.ts`, `test/handlers.ts`, `test/fixtures.ts`.

Документы — задачи 3 и 7.

## Решения плана, которых нет в спеке

1. **Порядок**: данные → чистый расчёт → очередь → деньги → маршруты → таблица → окно и приёмка. Итоги (задача 4) проверяются
   до появления экрана.
2. **Разделы грузятся по всем участникам этапа и в разборе одного участника.** Сцена разбора читает строки КП только своей
   сметы, а правило «цену дал другой участник» и медианы частей требуют всех. Поэтому `build_section_scene` получает все сметы
   этапа отдельно от `kp_ids` и **сам читает их базы НДС** (`kp_vat_bases`): словарь сцены разбора знает только свою смету.
3. **`crud/section_scene.py`** — отдельный модуль: в `crud/our_price.py` уже 3 009 строк. Сцена зовёт его одной функцией.
4. **Итоги принимают разделы аргументом** `sections` со значением по умолчанию «пусто»: прежние вызовы и тесты не меняются.
5. **Счётчик `unit_mismatch_lines` ячейки статьи** (`_cell_of`) тоже исключает строки сравнённых разделов: иначе сумма по
   статьям разойдётся с «Итого».
6. **Путь фонового запроса до экрана** — `request_status` и `request_id` у строки статьи, счётчики `section_requests` в обоих
   ответах (спека §6, §7). Опрос идёт только при включённом потоке: иначе страница опрашивала бы сервер бесконечно.
7. **Условие «—» в ячейках «дороже» и «ниже»** (P2 Codex к `b87f9a52`): ячейка пуста, если такой разницы нет ни у строк, ни у
   сравнённых разделов статьи. `below_lines` остаётся счётчиком строк.
8. **Компонент строки вида — `SectionKindRow`**: имя `SectionRow` на фронте занято (`UnallocatedWorkbench.tsx`).
9. **Записи потока сбрасывают кэш сцен** при захвате и при ответе. Отдельного исключения не заводим: запросов мало, а проход
   постановки без новых запросов ничего не пишет и кэш не трогает.
10. **Запрос строится без пробуждения каталога**: поток сам по себе, общие только замок строки `semantic_worker_state`,
    расход и словарь.
11. **AGENTS.md о внешней модели** правится в задаче 3, вместе с кодом, который шлёт объёмы.

## Перед задачей 1

`main` уже влит в ветку. Если он с тех пор ушёл, оркестратор вливает его снова, сверяет голову миграций (0040) и ждёт зелёный
прогон CI.

**Числа «ПОСЛЕ»** в разделах «Проверка» — нижняя граница по перечисленным случаям. Меньше — часть утверждений не проверена.
Точное число исполнитель пишет в отчёт задачи.

## Задачи

### Task 1: таблицы, начальные виды, правила семей

**Files**
- Create: `backend/alembic/versions/2026_12_23_0041-section_kinds.py`, `backend/services/section_kinds.py`
- Edit: `backend/models.py`, `backend/cli.py`, `backend/services/work_families.py`
- Test: `backend/tests/integration/test_section_kinds_schema.py`

**Interfaces**
- Потребляет: `merge_families`, `archive_family`, `WorkFamilyError`, `_guard` (существуют).
- Производит:

```python
# models.py: SectionKind, SectionKindFamily, SectionVolumeRequest, SectionVolumeAttempt, SectionConfirmation — поля спеки §1

# services/section_kinds.py
@dataclass(frozen=True)
class KindSpec:
    id: int
    work_category_id: int
    work_type_id: int
    title: str
    unit_code: str
    unit_label: str
    description: str
    divisor: Literal["none", "thickness"]
    check_mode: Literal["sum", "max"]
    min_objects: int
    sort_order: int
    version: int
    check_families: frozenset[int]
    excluded_families: frozenset[int]

@dataclass(frozen=True)
class SeedReport:
    created: tuple[str, ...]
    skipped_existing: tuple[str, ...]

class SectionKindError(Exception):
    code: str

def load_kinds(db: Session, work_type_id: int | None) -> list[KindSpec]
def seed_section_kinds(db: Session) -> SeedReport
def move_family(db: Session, *, source_family_id: int, target_family_id: int) -> None
# cli: python -m cli seed-section-kinds
```

**Утверждения**
- `upgrade` 0040 → 0041 и `downgrade` обратно проходят на пустой и на заполненной базе; метаданные моделей и схема совпадают.
- База отклоняет: `min_objects = 0`; второй вид с той же тройкой (статья, вид работ, название); одну семью в двух ролях одного
  вида; `answer` при статусе, отличном от `done`, и `done` без `answer`; второй запрос с тем же `request_hash`; второе
  подтверждение того же `subject`; `volume` без объёма или источника; `price` без места цены.
- Удаление сметы удаляет её подтверждения.
- Команда заводит ровно 6 видов таблицы §1 спеки: семьи сверки 6, вынесенные — 4 у стены и ни одной у прочих; у стены делитель
  `thickness`, у водопонижения `check_mode = max`; `min_objects = 1` у всех. Описания — дословно из замера.
- Повторный запуск: создано 0, пропущено 6; изменённое вручную описание остаётся.
- Нет семьи, есть только в другой единице или их две с одним именем — команда называет её и не создаёт ни одного вида.
- `load_kinds(db, None)` и вызов с видом «Генподряд» — пустой список.
- Слияние: ссылка вида переходит на целевую семью; цель уже в той же роли того же вида — остаётся одна запись; цель в другой
  роли — отказ `merge_section_role_conflict`, семьи и контексты не изменены. Архивация семьи из вида —
  `family_used_in_section_kind`; семьи вне видов архивируются как раньше.
- Слияние повышает `version` затронутого вида; незатронутые виды прежние.

**Имена**
- Заводятся этой задачей: модели и функции выше, коды `merge_section_role_conflict`, `family_used_in_section_kind`.
- Существуют, проверено `grep`-ом: `merge_families`, `archive_family`, `WorkFamilyError`, `load_seed`, `_guard`.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/integration/test_section_kinds_schema.py` — ДО 0, ПОСЛЕ ≥ 20.
- В конце, без правок: `cd backend && uv run pytest -n 0 tests/integration/test_work_families.py
  tests/integration/test_work_variants_family_merge.py` — 168 и 168.

### Task 2: чистый расчёт — строки, запрос, владельцы, объём, цена

**Files**
- Create: `backend/services/section_rows.py`, `backend/services/section_volume_request.py`, `backend/services/section_volume.py`
- Test: `backend/tests/unit/test_section_rows.py`, `test_section_volume_request.py`, `test_section_volume.py`

**Interfaces**
- Потребляет: `KindSpec` (задача 1).
- Производит:

```python
# services/section_rows.py
PRICE_FLOOR: Decimal = Decimal("0.5")

@dataclass(frozen=True)
class SectionRow: ...        # поля спеки §2.1

def row_volume(row: SectionRow) -> Decimal | None
def has_rate(row: SectionRow) -> bool
def has_total(row: SectionRow) -> bool
def is_priced(row: SectionRow) -> bool
def same_customer_row(a: SectionRow, b: SectionRow) -> bool
def is_expected(row: SectionRow, peers: Sequence[SectionRow]) -> bool

# services/section_volume_request.py
PROMPT_VERSION: int = 1

@dataclass(frozen=True)
class SectionRequest:
    work_category_id: int
    body: dict
    request_hash: str
    row_ids: tuple[int, ...]          # position_item_id по номеру строки запроса
    chapter_ids: tuple[int, ...]      # глава по номеру раздела S…
    texts: tuple[str, ...]            # всё, что сверяется со словарём приватности

@dataclass(frozen=True)
class AnswerGroup:
    row: int
    thickness_mm: int | None
    thickness_from: str | None

@dataclass(frozen=True)
class SectionAnswer:
    sections: Mapping[str, str]
    groups: Mapping[str, tuple[AnswerGroup, ...]]
    reasons: Mapping[str, str]

class AnswerShapeError(ValueError): ...

def place_labels(rows: Sequence[SectionRow]) -> Mapping[int, str]   # пусто — места не нужны
def build_request(rows: Sequence[SectionRow], kinds: Sequence[KindSpec], *, settings: Settings) -> SectionRequest
def parse_answer(content: str, request: SectionRequest, kinds: Sequence[KindSpec]) -> SectionAnswer

# services/section_volume.py
@dataclass(frozen=True)
class Ownership:
    by_kind: Mapping[int, tuple[SectionRow, ...]]
    excluded: Mapping[int, tuple[SectionRow, ...]]     # вынесенные из разделов вида
    rest: tuple[SectionRow, ...]
    unclear_kinds: frozenset[int]

@dataclass(frozen=True)
class VolumeResult:
    state: Literal["confirmed_by_admin", "pending", "none", "confirmed", "check"]
    reasons: tuple[str, ...]
    volume: Decimal | None
    model_volume: Decimal | None
    check_volume: Decimal | None
    basis: tuple[int, ...]             # position_item_id строк главного объёма

@dataclass(frozen=True)
class Unpriced:
    position_item_id: int
    reason: Literal["no_rate", "no_total"]
    excluded: bool
    comment: str | None

@dataclass(frozen=True)
class PriceResult:
    state: Literal["none", "check", "ok", "inside"]
    unpriced: tuple[Unpriced, ...]
    place: Literal["inside", "elsewhere"] | None

@dataclass(frozen=True)
class Confirmation:
    subject: Literal["volume", "price"]
    volume: Decimal | None
    price_place: Literal["inside", "elsewhere"] | None
    fingerprint: str

def assign_owners(rows, answer: SectionAnswer, request: SectionRequest, kinds) -> Ownership
def volume_state(kind: KindSpec, ownership: Ownership, answer: SectionAnswer | None, request: SectionRequest, *,
                 request_status: str | None, confirmation: Confirmation | None) -> VolumeResult
def price_state(kind: KindSpec, ownership: Ownership, peers: Mapping[int, Sequence[SectionRow]], *,
                confirmation: Confirmation | None) -> PriceResult
def fingerprint(kind: KindSpec, ownership: Ownership, request: SectionRequest, answer: SectionAnswer,
                volume: VolumeResult, *, unpriced: Sequence[Unpriced] | None) -> tuple[str, dict]
```

Основание утверждений: спека §2.2, §3, §9 пп. 2–7, 10.

**Утверждения**
- *Строка.* `own_qty = 1` при нуле заказчика и без цены — объёма нет; та же строка с объёмом заказчика или с ценой — объём 1.
  Пустой `own_qty` при объёме заказчика 50 — объёма нет, 50 не подставляется. 0,49 ₽ — `has_rate` ложно, 0,50 ₽ — истинно;
  NaN и бесконечность — ложно. У системы цена — итог строки.
- *Предусмотренность.* Четыре строки таблицы §2.2 — свой случай на каждую; ненулевой, отрицательный и NaN итог делают строку
  предусмотренной. Совпал ключ, но отличается только наименование или только единица — строки разные.
- *Запрос.* В теле есть каждое наименование, единица и объём участника; метки цены, итога, объёма заказчика и названий корпусов из
  фикстуры не встречаются. Одни и те же входы дают один хэш; отдельно меняют его: порядок строк, повтор строки, объём, единица,
  путь, описание вида, модель, версия промпта. Семьи вида и цены хэш не меняют.
- *Место.* Два раздела с одинаковыми строками и путями: в одном корпусе — «1.1.1» и «1.1.2», в разных — «1.1.1» и «1.2.1», хэши
  разные. Одно место и различимые пути — номеров и строки о них нет. Две разные родительские главы с одним названием — номера есть.
- *Ответ.* Отклоняются: не JSON, неизвестный вид, пропущенный раздел запроса, нецелый номер строки. Правильный ответ в
  Markdown-ограждении принимается.
- *Владельцы.* Пример 70 + 40 + 35 = 145: каждая строка ровно в одном месте. «Не ясно» у родителя без своих строк ничего не
  меняет. Раздел с объёмом семей сверки двух видов — «не ясно», оба вида в `unclear_kinds`. Раздел вида без семьи сверки
  остаётся за видом. Jet и анкеры — в `excluded` стены и в `rest`, не в `by_kind`.
- *Стена.* 300 м³ при 600 мм и 300 м³ при 400 мм — 1 250 м². «шириной 0,6м» и «600 мм» — 600; «0,6 м³» размером не считается; два
  размера в источнике, размер против ответа, толщина каталога против ответа — `not_assembled`.
- *Сборка.* Ссылка вне запроса, повтор строки, строка чужого вида, строка без объёма, строка в другой единице — каждая отдельно
  даёт `not_assembled`.
- *Сверка.* Водопонижение 6 и 8 месяцев — 8, сваи 1 622,04 + 1 622,04 — 3 244,08. Строка без цены в сверку входит. У стены без
  толщины в каталоге хотя бы у одной строки с объёмом — `no_check`.
- *Состояние.* По случаю на каждую строку таблицы §3.4 и каждую причину; расхождение ровно 10 % — `confirmed`, 10,01 % — `check`
  с `mismatch`. Сваи замера (модель назвала одну марку) — `check`, `mismatch`; с подтверждением сверки — 3 244,08 и
  `confirmed_by_admin`.
- *Цена.* Участники 1 и 4 на одной строке Jet: у четвёртого `check`, вынесенная строка названа. Пустой шаблон без цен у всех —
  `ok`. Цена за единицу есть, итог пуст, 0, отрицательный или NaN — `check` с `no_total` даже при подтверждении `inside`.
  Подтверждение `inside` при `no_rate` своей строки — `inside`; `elsewhere` — `check`. Ни цен, ни итогов у вида — `none`.
- *Отпечаток.* Меняется от: другого ответа модели, семьи строки, списка семей вида, толщины, объёма. Правка цены не меняет
  отпечаток объёма. Подтверждение с чужим отпечатком не действует. `coverage` называет строки, семьи и объём.

**Имена**
- Заводятся этой задачей: всё перечисленное в «Производит».
- Существуют, проверено `grep`-ом: `Settings`. `row_volume`, `has_rate`, `section_rows` в коде свободны.

**Проверка**
- `cd backend && uv run pytest tests/unit/test_section_rows.py tests/unit/test_section_volume_request.py
  tests/unit/test_section_volume.py` — ДО 0, ПОСЛЕ ≥ 65.

### Task 3: загрузка строк и очередь запросов

**Files**
- Create: `backend/crud/section_load.py`, `backend/services/section_volume_runner.py`
- Edit: `backend/config.py`, `backend/.env.example`, `backend/main.py`, `backend/services/semantic_cost.py`,
  `backend/services/semantic_privacy.py`, `AGENTS.md` («Что уходит наружу»)
- Test: `backend/tests/integration/test_section_volume_queue.py`

**Interfaces**
- Потребляет: задачи 1 и 2; `ModelClient`, `ModelResponse`, `TransientModelError`, `PermanentModelError`, `ProviderBudgetError`,
  `spent_last_24h`, `build_privacy_dictionary`, `PrivacyMatch`, `stage_scene_cache` (существуют).
- Производит:

```python
# crud/section_load.py
def load_section_rows(db: Session, estimate_ids: Sequence[int], kinds: Sequence[KindSpec]) -> dict[int, list[SectionRow]]

# services/semantic_privacy.py
def scan_texts(dictionary: PrivacyDictionary, texts: Sequence[str], where: str) -> list[PrivacyMatch]   # бывший _scan

# services/section_volume_runner.py
@dataclass(frozen=True)
class SectionClaim:
    request_id: int
    attempt_id: int
    body: dict

def request_reserve(request: SectionRequest, settings: Settings) -> Decimal
def enqueue_missing(db: Session, *, settings: Settings) -> int
def claim_section_request(db: Session, *, settings: Settings, now: datetime) -> SectionClaim | None
def process_section_request(session_factory, client: ModelClient, *, settings: Settings, now: datetime) -> bool
def recover_section_requests(db: Session, *, now: datetime) -> int

class SectionVolumeRunner:
    def start(self) -> None
    def stop(self, *, timeout_s: float) -> None
```

Основание утверждений: спека §2.1, §4, §8, §9 п. 10.

**Утверждения**
- *Загрузка.* Берутся только рабочие строки последней сметы в ветке статьи вида, статья — с учётом ручного разноса. Порядок — лот,
  затем `id`. Толщина читается по нормализованному имени параметра. Число SQL-запросов не зависит от числа смет.
- *Постановка.* Два КП с одинаковыми строками — один запрос; второй проход вставляет 0 и не меняет `generation()`. Проходы ловят
  новую смету, ручной разнос, смену вида работ тендера и правку описания. Тендер и договор другого вида работ запросов не дают.
- *Каталог не тронут.* При `claim_paused = true` запрос раздела выполняется, флаг, его причина и все строки `semantic_jobs`
  прежние.
- *Бюджет.* Попытка раздела 7 $ уменьшает остаток каталога на 7 $. На двух соединениях с барьером и остатком на один резерв
  возникает ровно одна попытка: проверено с первым захватом каталога и с первым захватом разделов. Расход плюс резерв ровно
  равны лимиту — захват разрешён, на минимальную единицу больше — нет, запрос остаётся `pending`.
- *Транзакция.* В момент вызова провайдера вторая сессия видит `running` и попытку с резервом; замок
  `semantic_worker_state` свободен.
- *Исходы.* Верный ответ — `done`, `answer`, стоимость. Неверная форма и временная ошибка — повтор до `SEMANTIC_MAX_ATTEMPTS`,
  затем `failed`. Отказ провайдера по деньгам — попытка не засчитана, `next_attempt_at` всех ждущих сдвинут на срок сброса, без
  срока — на час. Пауза каталога по деньгам действует до своего срока, поток её не снимает.
- *Приватность.* Имя из словаря в наименовании — `privacy_hold`, вызова нет; отпущенный администратором запрос с тем же телом
  уходит.
- *Перезапуск.* `running` становится `pending`, незакрытая попытка — `interrupted`, её резерв остаётся в расходе.
- *Запуск.* Флаг выключен — потока нет. Включён без ключа или без `RUN_STARTUP_MAINTENANCE` — приложение не стартует. Поток
  работает и при выключенном `RUN_SEMANTIC_WORKER`. Исключение прохода поток не убивает.
- *AGENTS.md*: объёмы строк участника разрешены только запросу главного объёма; запреты на цены, подрядчиков, договоры и
  объекты прежние.

**Имена**
- Заводятся этой задачей: перечисленное выше, `RUN_SECTION_VOLUME_WORKER`, `SECTION_VOLUME_MODEL`,
  `SECTION_VOLUME_REASONING_EFFORT`, `SECTION_VOLUME_MAX_TOKENS`.
- Существуют, проверено `grep`-ом: `claim_next`, `_lock_worker_state`, `spent_last_24h`, `find_privacy_matches`, `_scan`,
  `SemanticRunner`, `_make_semantic_client`, `SEMANTIC_DAILY_BUDGET_USD`, `SEMANTIC_MAX_ATTEMPTS`, `generation`.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/integration/test_section_volume_queue.py` — ДО 0, ПОСЛЕ ≥ 28.
- В конце, без правок: `cd backend && uv run pytest -n 0 tests/integration/test_semantic_queue_worker.py
  tests/integration/test_semantic_queue_cost.py tests/integration/test_semantic_queue_runner.py
  tests/integration/test_provider_budget_pause.py tests/unit/test_semantic_queue_privacy.py` — 298 и 298.
- `just check-agents-index`.

### Task 4: сравнение разделов и итоги без двойного счёта

**Files**
- Create: `backend/services/section_compare.py`, `backend/crud/section_scene.py`
- Edit: `backend/services/our_price.py`, `backend/crud/our_price.py` (`_Scene`, `_build_scene`, `_participant_view`,
  `_cell_of`, `_totals_view`, `lines_totals` статей)
- Test: `backend/tests/unit/test_section_compare.py`, `backend/tests/unit/test_section_totals.py`,
  `backend/tests/integration/test_section_scene.py`

**Interfaces**
- Потребляет: задачи 1–3; `offer_totals`, `lines_totals`, `outside_amount`, `rate_range`, `_freshest_rate`, `ContractRate`,
  `HistoryIndex`, `OfferEvaluation`, `OfferTotals`, `kp_vat_bases`, `_load_participants`, `contracts_of_types`;
  `HistoryContract.object_id`, `HistoryContract.work_type_id`, `HistoryContract.rate_class_id`, `_Head.work_type_id` (существуют).
- Производит:

```python
# services/section_compare.py
@dataclass(frozen=True)
class SectionFigures:                  # раздел одной сметы
    kind_id: int
    line_ids: tuple[int, ...]
    excluded_ids: tuple[int, ...]
    net_total: Decimal | None
    unit_price: Decimal | None
    volume: VolumeResult
    price: PriceResult

@dataclass(frozen=True)
class SectionHistory:
    scope: Literal["class", "other_class"]
    rates: tuple[ContractRate, ...]
    objects: int
    lowest: Decimal
    highest: Decimal
    median: Decimal
    freshest: Decimal | None

@dataclass(frozen=True)
class SectionResult:
    figures: SectionFigures
    compared: bool
    reason: str | None
    history: SectionHistory | None
    median_pct: Decimal | None
    over_lowest: Decimal | None
    over_freshest: Decimal | None
    below: Decimal | None              # со знаком минус

# объект и класс договора — из history.contract(contract_id): object_id, rate_class_id
def section_history(kind: KindSpec, contracts: Mapping[int, SectionFigures], history: HistoryIndex, *,
                    tender_class_id: int, target_month: YearMonth | None) -> SectionHistory | None
def compare_section(kind: KindSpec, figures: SectionFigures, history: SectionHistory | None) -> SectionResult

# crud/section_scene.py
@dataclass(frozen=True)
class EstimateSections:
    results: tuple[SectionResult, ...]
    rest_ids: Mapping[int, tuple[int, ...]]           # статья вида -> остальные строки
    requests: Mapping[int, tuple[str | None, int | None]]   # статья вида -> (request_status, request_id)

@dataclass(frozen=True)
class SectionScene:
    kinds: tuple[KindSpec, ...]
    offers: Mapping[int, EstimateSections]            # estimate_id -> …
    contracts: Mapping[int, Mapping[int, SectionFigures]]

# work_type_id — head.work_type_id; round_estimates — сметы ВСЕХ участников этапа; их базы НДС читает сама.
# history — индекс сцены: договоры своего вида работ, без объекта тендера.
def build_section_scene(db: Session, *, work_type_id: int | None, round_estimates: Sequence[int], history: HistoryIndex,
                        factors: Mapping[int, Decimal] | None, tender_class_id: int,
                        target_month: YearMonth | None) -> SectionScene | None

# services/our_price.py: OfferTotals + compared_sections: int = 0, compared_section_lines: int = 0
def offer_totals(evaluation, sections: Sequence[SectionResult] = ()) -> OfferTotals
def lines_totals(evaluation, position_item_ids, sections: Sequence[SectionResult] = ()) -> OfferTotals
```

Основание утверждений: спека §5.1, §5.2, §9 пп. 1, 6, 8, 9, 13.

**Утверждения**
- *Без видов* ответы этапа, разбора и строки равны прежним сравнением словарей; `build_section_scene` — `None`. С видами нулевого
  цикла то же верно для тендера генподряда со статьёй 2.6.
- *Условия.* Раздел КП с каждой причиной §5.1 не сравнён, его строки в итогах прежние; порядок причин — из спеки. В историю не
  попадают договоры с `check` объёма, `check` или `none` цены и неизвестной базой.
- *История.* Два договора одного объекта — `objects = 1`; два объекта **с одинаковым названием** — `objects = 2`. Договоры класса
  набирают `min_objects` — берутся только они (`class`). Не набирают — все классы (`other_class`): при `min_objects = 2` так
  будет и с одним объектом своего класса и одним другого. Не набирают и все — `no_history`. Свой объект тендера и договор
  другого вида работ в историю не входят; тендер без вида работ разделов не имеет.
- *Числа.* 100 единиц по 1 200 против наименьшей 1 000: `over_lowest = 20 000`, `below = None`. По 900: `over_lowest = 0`,
  `below = −10 000`. Ставка равна наименьшей — `below = None`. ИПЦ умножает ставки договоров и не трогает КП.
- *Знак.* Строка и раздел по 100 тыс. ₽ ниже наименьшей — `below = −200 000`.
- *Один раз.* КП из сравнённого раздела, непроверенного раздела, вынесенной строки, дополнительной работы и обычных строк:
  `comparable_amount`, `unit_mismatch_amount`, `not_comparable` и `outside_lines` — каждое отдельным равенством с числами фикстуры,
  `outside_lines` — с суммой дополнительных работ. Возврат строк раздела в итоги роняет тест.
- *Смешанная группа системы*: одна строка в сравнённом разделе, другая вне. `over_lowest`, `over_freshest`, `below` группы равны
  долям оставшейся строки. Группа целиком вне разделов считается прежней суммой группы.
- *Счётчики* строк — без строк сравнённых разделов; `compared_sections` и `compared_section_lines` — отдельно.
  `unit_mismatch_lines` статей в сумме равны «Итого». `over_freshest` пуст, только если свежей ставки нет ни у строк, ни у
  разделов.
- *Два экрана.* Два КП со ставками НДС 20 % и 10 %: `SectionScene.contracts` и разделы **каждого** участника в сцене этапа и в
  сцене разбора равны целиком, вместе с нетто-суммами чужого КП. Публичные итоги участника в двух ответах равны. Строку Jet
  оценил другой участник — `price.state = check` в обеих сценах (поле публичного ответа проверяет задача 5).
- *Статья только с разделами*: единственный сравнённый раздел на 100 тыс. ₽ ниже наименьшей — `lines_totals` статьи даёт
  `below = −100 000`, `below_lines = 0`, `compared_sections = 1`.
- *Нарушенный инвариант владельцев* — запись в журнал уровня ERROR, статья целиком построчно, ответ 200.
- *Кэш.* Ответ модели и подтверждение видны следующим запросом; решение по строке кэш не сбрасывает.
- *Скорость*: сборка сцены этапа нулевого цикла на копии `gca_dev` — не больше +0,3 с к нынешней; замер — в devlog.

**Имена**
- Заводятся этой задачей: перечисленное в «Производит», поле `_Scene.sections`.
- Существуют, проверено `grep`-ом: `_Scene`, `_build_scene`, `_cell_of`, `_participant_view`, `_totals_view`, `_totals`,
  `_line_part`, `outside_amount`, `kp_vat_bases`, `load_history`.

**Проверка**
- `cd backend && uv run pytest tests/unit/test_section_compare.py tests/unit/test_section_totals.py` — ДО 0, ПОСЛЕ ≥ 20.
- `cd backend && uv run pytest -n 0 tests/integration/test_section_scene.py` — ДО 0, ПОСЛЕ ≥ 14.
- В конце, без правок: `cd backend && uv run pytest -n 0 tests/integration/test_our_price_offer_api.py
  tests/integration/test_our_price_round_api.py tests/integration/test_our_price_single_rate.py
  tests/integration/test_our_price_inflation.py tests/integration/test_stage_cache_api.py` — 341 и 341;
  `cd backend && uv run pytest tests/unit/test_breakdown_totals.py tests/unit/test_analog_totals.py
  tests/unit/test_our_price_systems.py` — 103 и 103.

### Task 5: ответы и маршруты видов

**Files**
- Create: `backend/routers/section_kinds.py`
- Edit: `backend/crud/section_scene.py`, `backend/services/section_compare.py` (состав), `backend/services/section_kinds.py`,
  `backend/crud/our_price.py`, `backend/main.py`
- Test: `backend/tests/integration/test_section_kinds_api.py`, `test_section_scene.py`,
  `backend/tests/unit/test_section_compare.py`

**Interfaces**
- Потребляет: задачи 1–4; `money_pair`, `show_rate`, `require_admin`, `get_current_user` (существуют).
- Производит:

```python
# services/section_compare.py
@dataclass(frozen=True)
class SectionPart:
    family_id: int | None              # None — «без семьи» или «остальное»
    title: str
    volume: Decimal | None
    unit_code: str | None
    amounts: tuple[Decimal | None, Decimal | None, Decimal | None]    # КП, участники, договоры
    shares: tuple[Decimal | None, Decimal | None, Decimal | None]
    missing: bool

def section_parts(own, peers, contracts) -> tuple[SectionPart, ...] | None

# crud/section_scene.py
def section_rows_view(scene: SectionScene, estimate_id: int, *, base: Decimal | None, rate: Decimal | None, ...) -> list[dict]
def kind_estimates_view(db: Session, *, kind_id: int, tender_id: int, round_id: int) -> dict

# services/section_kinds.py
def request_view(db, request_id: int) -> dict
def retry_request(db, request_id: int) -> None
def release_request(db, request_id: int, *, actor_id: int) -> None
def preview_kind(db, kind_id: int, changes: KindChanges, *, settings) -> KindPreview     # requests: int, reserve_usd: Decimal
def update_kind(db, kind_id: int, changes: KindChanges, *, version: int, actor_id: int) -> KindSpec
def confirm_volume(db, ...) -> None
def confirm_price(db, ...) -> None
def withdraw_confirmation(db, ...) -> None
```

Маршруты, отказы и поля ответа — спека §6, включая `request_status`, `request_id` и `section_requests`.

**Утверждения**
- *Форма.* Строки `section_rows` под корнем покрывают каждую строку корня ровно один раз; сумма их `net_total` равна сумме строк
  корня. Без видов ключей `section_rows`, `section`, `compared_sections`, `ours_class_median` нет.
- *Деньги.* КП 20 %, договор без НДС, единая ставка 22 %: `net` и `shown` каждого денежного поля таблицы §6 — отдельным
  равенством; без единой ставки `shown` — по 20 %. КП без базы: поля КП и отклонения — `null`; история показана только с
  единой ставкой; объёмы видны в обоих случаях.
- *Состав.* Меньше двух семей от 5 % у всех сторон — `parts: null`. Семь семей — пять и «остальное (2)». Семья с долей 0 у КП и
  5 % у договоров помечена `missing` даже внутри «остального». Две единицы в части — объём пуст с причиной. Медиана сторон — по
  сметам, где раздел оценён.
- *Права.* Каждый маршрут записи под `member` — 403, без входа — 401; чтение под `member` — 200.
- *Правка вида.* Чужая `version` — 409 `kind_changed`, ничего не записано. Семья сверки в другой единице, архивная, в двух ролях
  — свой код 422; у стены семья сверки в м³ допустима. Правка описания даёт новый запрос, правка семей — нет.
- *Предпросмотр* ничего не пишет; число запросов равно тому, что затем вставит `enqueue_missing`.
- *Подтверждения.* Верный отпечаток — запись видна в следующем ответе, раздел сравнён. Смета изменилась между чтением и записью —
  409 `coverage_changed`. `manual` с 0, отрицательным или нечисловым объёмом — `volume_invalid`; `check` без сверки —
  `source_has_no_volume`. `inside` при вынесенной строке — `excluded_unpriced`, при `no_total` — `total_missing`, без строк без
  цены — `nothing_unpriced`. До ответа модели подтвердить нельзя. Повторная запись заменяет прежнюю.
- *Окно* показывает у каждой сметы, в том числе у договора, `request_status` и `request_id`; показывает снятое подтверждение с тем, что изменилось; денег в ответе нет ни под одной ролью.
- *Состояние цены в ответе.* Строку Jet оценил другой участник: в ответе разбора `price_state = check` и Jet назван в `unpriced`, в
  ответе этапа сумма этого раздела не входит в `comparable_amount` участника и `compared_sections` меньше на один.
- *Запросы.* `retry` — только из `failed`, `release` — только из `privacy_hold`, иначе 409 `wrong_status`. `GET
  /requests/{id}` под `member` — 403: в нём имена из словаря.
- *Путь до экрана.* До ответа модели статья несёт `request_status` и `request_id` и не имеет строк-видов; несозданный запрос —
  `pending` и `null`. `section_requests` этапа и разбора: по случаю на `waiting`, `held`, `failed`; `running` входит в `waiting`;
  два КП с одним запросом — 1; ждёт только запрос договора истории или другого участника — `waiting = 1` в обоих ответах; `worker_on` повторяет настройку. Запрос выполнен — следующий ответ без изменений в
  каталоге имеет `waiting` меньше и строку вида. `release` и `retry` по `request_id` из ответа разбора возвращают `waiting`.

**Имена**
- Заводятся этой задачей: `KindChanges`, `KindPreview` и перечисленное выше; префикс `/api/v1/section-kinds`.
- Существуют, проверено `grep`-ом: `build_offer_view`, `build_round_view`, `build_line_view`, `_line_view`, `money_pair`,
  `require_admin`.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/integration/test_section_kinds_api.py tests/integration/test_section_scene.py` — ДО —
  14 или больше (задача 4), ПОСЛЕ — на 45 больше или ещё больше.
- `cd backend && uv run pytest tests/unit/test_section_compare.py` — ПОСЛЕ на 7 или больше тестов больше, чем ДО.
- В конце, без правок, первая команда «В конце» задачи 4 — 341 и 341.

### Task 6: таблица статей и раскрытие раздела

**Files**
- Create: `frontend/src/pages/tenders/our-price/SectionKindRow.tsx`, `SectionDetails.tsx`, `sectionModel.ts`
- Edit: `OfferArticlesTable.tsx`, `OfferTree.tsx`, `OfferComposition.tsx`, `breakdownModel.ts`, `offerFilter.ts`,
  `ourPriceCopy.ts`, `types/domain.ts`, `services/queries.ts` (опрос), `test/handlers.ts`, `test/fixtures.ts`
- Test: `SectionKindRow.test.tsx`, `SectionDetails.test.tsx`, `sectionModel.test.ts`, `OurPriceOfferPage.test.tsx`,
  `OurPriceRoundPage.test.tsx`,
  `breakdownModel.test.ts`, `offerFilter.test.ts`

**Interfaces**
- Потребляет: поля ответа задачи 5; `pick`, `money`, `formatBelow`, `absDecimal`, `matchesFilter`, `OfferTree`.
- Производит:

```ts
// types/domain.ts: SectionRowView (kind | rest | article), SectionHistoryView, SectionPartView, SectionUnpriced
// sectionModel.ts
export function isInComparedSection(line: OurPriceLine): boolean
export function sectionMatchesFilter(row: SectionRowView, filter: OfferFilter): boolean
export function articleSectionRows(offer: OurPriceOffer, rootId: number | null): SectionRowView[]
```

**Утверждения**
- Ответ без `section_rows` — прежняя таблица; прежние тесты страницы проходят без правок.
- С `section_rows` — колонки макета, корень раскрывается в строки видов, «остальное» и прочие статьи.
- **Статья, где отклонение дают только разделы** (P2 Codex): `below_lines = 0`, раздел на 100 тыс. ₽ ниже — в ячейке «ниже» статьи
  100 тыс. ₽, фильтр «ниже» показывает раздел, число строк — 0. То же для «дороже» и пустых строк. Нет разницы ни у строк, ни
  у разделов — «—».
- Строка вида: каждое состояние объёма, цены и причина — свой текст из `ourPriceCopy.ts`; несравнённый раздел подписан «в итогах —
  строки», отклонения нет. Один объект истории — «по 1 договору», цвета нет. `other_class` — «другой класс».
- `request_status` статьи: «объём считается», «запрос задержан: …», «модель не ответила»; при `worker_on = false` — «объём не
  посчитан: запросы выключены».
- *Обновление без перезагрузки*, поддельные часы, `progress.in_progress = 0`: первый ответ с `waiting = 1`, второй со строкой вида —
  она появляется на этапе (итоги участника) и в разборе сама; после `waiting = 0` запросов больше нет. `waiting = 1` при
  `worker_on = false`, а также только `held` или `failed` — опроса нет. Ответ без `section_requests` опрашивается как раньше.
  Уменьшение `waiting` на этапе помечает устаревшими разборы его участников.
- Переключатель НДС меняет раздел и его строки вместе; клиент ставку не считает.
- Раскрытие: основание, три полосы, плашка «нет части», таблица частей, вынесенное, строки. `parts: null` — без полос и таблицы.
  Суммы отклонений строк сравнённого раздела — серые (метки и полосы цветные), с подписью «для справки: раздел сравнён целиком».
- Строки сравнённых разделов не входят в счётчики вкладок и группы «Из чего состоит КП»; их сумма — в «сравнено», и части полосы
  в сумме равны сумме КП.
- С клавиатуры раскрываются корень и раздел; `aria-expanded` верен.

**Имена**
- Заводятся этой задачей: перечисленное выше.
- Существуют, проверено `grep`-ом: `OfferArticlesTable`, `matchesFilter`, `OfferFilter`, `stripParts`, `breakdownGroups`,
  `formatBelow`, `absDecimal`. `SectionRow` занято — не использовать.

**Проверка**
Из `C:\Users\…\frontend`, `P = src/pages/tenders/our-price`:

- `npx vitest run P/OurPriceOfferPage.test.tsx P/OurPriceRoundPage.test.tsx P/breakdownModel.test.ts P/offerFilter.test.ts
  P/SectionKindRow.test.tsx P/SectionDetails.test.tsx P/sectionModel.test.ts` — ДО 211 (116 + 66 + 25 + 4), ПОСЛЕ ≥ 256.
- Без правок: `npx vitest run P/OfferTree.test.tsx P/OfferComposition.test.tsx` — 39 и 39.
- `npx tsc -b --noEmit`, `npm run lint`.
- Снимок с данными фикстуры рядом с макетом той же ширины, светлая и тёмная тема.

### Task 7: окно вида, карточки, панель; документы и приёмка

**Files**
- Create: `frontend/src/pages/tenders/our-price/SectionKindDialog.tsx`, `SectionRequestDialog.tsx`,
  `docs/devlog/2026-12-23-article-main-volume.md`
- Edit: `OfferArticlesTable.tsx` (вход к запросу), `VerdictCard.tsx`, `ParticipantCard.tsx`, `LineSheet.tsx`, `ourPriceCopy.ts`,
  `services/queries.ts`,
  `services/queryKeys.ts`, `services/api/domain.ts`, `test/handlers.ts`; `AGENTS.md` (роли), `docs/reference/schema.md`,
  `screens.md`, `money-axes.md`, `docs/product-roadmap.md`, `docs/TECH_DEBT.md`
- Test: `SectionKindDialog.test.tsx`, `SectionRequestDialog.test.tsx`, `VerdictCard.test.tsx`, `ParticipantCard.test.tsx`, `LineSheet.work.test.tsx`

**Interfaces**
- Потребляет: маршруты задачи 5, `SectionDetails` (задача 6), `Dialog`, `useAuth` (существуют).
- Производит: `useSectionKindEstimates`, `usePreviewSectionKind`, `useUpdateSectionKind`, `useConfirmSection`,
  `useWithdrawSection`, `useSectionRequest`, `useSectionRequestAction`.

**Утверждения**
- Администратор правит описание и семьи; перед сохранением видны число запросов и цена. `member` видит то же окно без кнопок
  записи.
- Объём: выбор модели, сверки или своего числа; пустое, 0 и нечисло не отправляются. Цена: «внутри раздела» недоступна при
  вынесенной строке и при `no_total`, причина подписана.
- 409 `coverage_changed` и `kind_changed` — окно перечитано, введённое описание не потеряно, запись не повторена сама.
- После записи обновляются окно, разбор и экран этапа; старые цифры видны под `RecalcOverlay`.
- *Задержанный и неудавшийся запрос*, строк-видов ещё нет: у статьи администратор открывает «Что с запросом», видит имена или
  ошибку, «Отпустить» шлёт `release`, «Спросить ещё раз» — `retry` с `request_id` этой статьи. После записи подпись — «объём
  считается», опрос возобновлён, строка вида появляется без перезагрузки. `member` видит подпись без кнопки. 409 — окно
  перечитано. Запрос договора доступен так же из таблицы смет окна вида.
- Карточки: «и N разделов целиком» при N > 0 с верным склонением; при 0 тексты прежние.
- Панель строки: плашка только у строки сравнённого раздела; цели, решения и аналоги прежние.
- *Документы* — по §8 спеки; долг №96 остаётся открытым для строк.
- *Стенд* — отдельная копия `gca_dev` (`gca_sections`) со своим портом бэкенда: миграция, `seed-section-kinds`, поток запросов.
  В `gca_dev` не пишется ничего; её миграция — после мержа, по слову пользователя.
- *Воспроизведение замера* новым кодом: 28 % по строкам, 37 % до подтверждений. Отличие объяснено в devlog до показа.
- *Путь запроса на стенде*: при законченном каталоге новый запрос доходит до открытой страницы без перезагрузки; имя из словаря в
  копии базы задерживает запрос, администратор отпускает его из статьи.
- *Показ*: `admin` и `member`, обе темы, снимки рядом с макетом той же ширины, наведение и курсор. Время сцены, число запросов и
  цена — в devlog.
- *Сметчик* сверяет объёмы и состав: стену с вынесенными работами, сваи с двумя равными марками, разделы с одним договором.

**Имена**
- Заводятся этой задачей: хуки выше, `SectionKindDialog`, `SectionRequestDialog`.
- Существуют, проверено `grep`-ом: `VerdictCard`, `ParticipantCard`, `LineSheet`, `RecalcOverlay`.

**Проверка**
- Из `C:\Users\…\frontend`, `P = src/pages/tenders/our-price`: `npx vitest run P/VerdictCard.test.tsx P/ParticipantCard.test.tsx
  P/LineSheet.work.test.tsx P/SectionKindDialog.test.tsx P/SectionRequestDialog.test.tsx` — ДО 129 (8 + 26 + 95), ПОСЛЕ ≥ 157;
  `npx tsc -b --noEmit`, `npm run lint`.
- `just check-agents-index`; приёмка на стенде.

## Команды проверки

- По задаче: указаны в самой задаче.
- По фиче целиком: `just ci` в GitHub Actions после каждого пуша (`gh run list`), стенд — задача 7.
