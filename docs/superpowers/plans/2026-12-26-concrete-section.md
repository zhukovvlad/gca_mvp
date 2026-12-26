# План: железобетон генподряда — сравнение раздела за м³ бетона

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task.

**Спека:** [`2026-12-26-concrete-section-design.md`](../specs/2026-12-26-concrete-section-design.md), гейт 2 пройден 26.12.2026
**Дизайн:** [`2026-12-26-concrete-section.md`](../design/2026-12-26-concrete-section.md), макет
[`page.html`](../design/2026-12-26-concrete-section/page.html)
**Ветка:** `feat/concrete-section`, черновой PR #151

**Редакция 1, 26.12.2026.**

**Редакция 2, 26.12.2026** — по ревью к `5107d3bb`: раздел `rows` отсекается от денег в задаче 3, вместе с появлением в сцене; оба способа у
одной статьи; входы признака комплекта; проверки одинаковых строк и чужого комплекта.

**Goal:** подземный и надземный железобетон генподряда получает отклонение от медианы договоров за м³ бетона; торг остаётся построчным.

**Architecture:** у вида раздела появляется способ объёма. Новый чистый модуль считает раздел по строкам и отдаёт те же `VolumeResult` и
`PriceResult`, поэтому история, сравнение, подтверждения и окна работают прежним путём. Свойство `replaces_lines` держит такие разделы вне
всех построчных сумм.

**Tech Stack:** FastAPI, SQLAlchemy 2.0, PostgreSQL, Alembic, pytest; React, TanStack Query, shadcn/ui, MSW, Vitest.

## Global Constraints

- **Нулевой цикл не меняется**: ответы, отпечатки запросов и подтверждений, очередь модели. Прежние тесты проходят без правок; исключение —
  точный перечень начальных видов и столбцов `section_kinds`.
- **Суммы торга генподряда не меняются.** Ответ этапа, панель строки и файл подрядчику — посимвольно прежние; у разбора — только ключи
  таблицы §5 спеки.
- Ветвление — по способу вида, не по названию вида работ, статьи или семьи.
- Деньги и объёмы — `Decimal`, считает сервер; доли и пороги — от неокруглённых значений, клиент деньги не считает.
- Запись подтверждений — `require_admin`, прежние адреса, тела и 409.
- `gca_dev` — только чтение; миграция и заведение видов на ней — после мержа, по слову пользователя. Тесты — `gca_test`, `pytest -n 0`,
  `TEST_DATABASE_URL="postgresql+psycopg://postgres@localhost:5459/gca_test"`.
- Репозиторий публичный: в тестах и документах вымышленные объекты, подрядчики и цены.
- Компоненты — только shadcn/ui, лоадер — `RecalcOverlay`, тексты — `ourPriceCopy.ts`. Vitest запускать из `C:\…` (заглавная буква).
- **Проверки по риску — отступление от `docs/process/implementation.md` и `AGENTS.md` §9.3 по решениям пользователя** (28.10, 10.11 и
  02.12.2026, как в плане вывода по объёмам): ревью Opus, не больше 7 снятий на задачу, — задачи 1–4. Задачи 5 и 6 — приёмка оркестратором:
  тесты, `tsc`, `eslint`, снимок рядом с макетом. Исполнители гоняют наборы своей «Проверки»; полный `just ci` идёт в GitHub Actions после
  каждого пуша, красный прогон чинится до следующей задачи. Итог — Codex.

## Review Focus

1. Раздел `rows` попал в сумму торга, матрицу, вывод по объёмам или пометил свои строки.
2. Вид `rows` дошёл до модели: запрос в очереди, предпросмотре или счётчике ожидания.
3. Недостача: явные кубы урезаны ограничением; общий пропуск скрыт медианой; лишние кубы одной строки закрыли соседнюю.
4. Подтверждение пережило изменение, от которого должно слететь, или слетело от чужого.
5. Изменился отпечаток или ответ нулевого цикла.

## Структура файлов

Бэкенд (`backend/`):

- Create: `alembic/versions/2026_12_26_0043-section_volume_method.py`, `services/section_rows_volume.py`.
- Edit: `models.py`, `cli.py`, `services/section_kinds.py`, `services/section_volume_runner.py`, `services/section_rows.py`,
  `services/section_compare.py`, `services/our_price.py`, `crud/section_load.py`, `crud/section_scene.py`, `crud/our_price.py`.
- Test: unit — `test_section_rows_volume.py`, `test_rows_section_totals.py`; integration — `test_rows_kind.py`, `test_rows_section_scene.py`,
  `test_rows_section_api.py`.

Фронт (`frontend/src/`):

- Edit: `pages/tenders/our-price/` — `OfferArticlesTable.tsx`, `SectionKindRow.tsx`, `SectionDetails.tsx`, `NotComparableBreakdown.tsx`,
  `SectionConfirmDialog.tsx`, `SectionKindDialog.tsx`, `sectionModel.ts`, `ourPriceCopy.ts`; `types/domain.ts`, `test/handlers.ts`,
  `test/fixtures.ts`.
- Test: `RowsSection.test.tsx`, `RowsSectionDialogs.test.tsx`.

Документы — задача 7.

## Решения плана, которых нет в спеке

1. **Новые проверки — в новых файлах.** Прежние наборы остаются неизменными и служат доказательством, что нулевой цикл не тронут.
2. **`KindSpec.volume_method` — последнее поле со значением `"model"`**: прежние места, где вид собирается вручную, не правятся.
3. **Расчёт отдаёт готовые `VolumeResult` и `PriceResult`**, а недостача, медиана участников, доли и делитель лежат рядом, в `RowsFacts`.
   `section_history`, `_reason` и `compare_section` получают прежние типы.
4. **Одинаковые строки внутри сметы** (совпали ключ, наименование и единица) сопоставляются по порядку: первая с первой, вторая со второй.
   Без пары — строки у другого участника нет.
5. **Комплект другого участника** не даёт ни ожидаемого объёма строки, ни вклада в покрытие, даже если его объём больше 1: администратор мог
   назвать комплектом любую строку.
6. **Признак комплекта загружается, только если среди видов есть `rows`**: у нулевого цикла число запросов к базе прежнее.
7. **Охват считает отдельная функция** `covered_by_sections`, а не `_totals`: разделы `rows` до построчных сумм не доходят вовсе.
8. **От денег раздел `rows` отсекается в одном месте** — в `_section_results`: через неё идут итоги КП и статей, ячейка матрицы, вывод по
   объёмам и его части. Таблица разделов и охват берут полный список из сцены.
9. **Оба способа у одной статьи** разрешает `load_kinds`: виды `model` такой статьи она не отдаёт, поэтому сцена, очередь и окна согласны.
   `_spec_of` и `kinds_view` читают все виды.
10. **Снятое подтверждение, когда строк раздела больше нет**, отдаёт `changed: ["rows"]`: запроса, на который ссылаются виды `model`, здесь нет.

## Перед задачей 1

Влить `main`, если он ушёл; голова миграций — 0042; CI зелёный. Числа «ПОСЛЕ» — нижняя граница, точное число исполнитель пишет в отчёт.
Команды бэкенда — из `backend/`, фронта — из `frontend/`.

## Задачи

### Task 1: способ объёма у вида раздела

**Files**
- Create: `backend/alembic/versions/2026_12_26_0043-section_volume_method.py`
- Edit: `backend/models.py`, `backend/cli.py`, `backend/services/section_kinds.py`, `backend/services/section_volume_runner.py`
- Test: `backend/tests/integration/test_rows_kind.py`

**Interfaces**
- Потребляет: `SectionKind`, `KindSpec`, `load_kinds`, `seed_section_kinds`, `kinds_view`, `update_kind`, `preview_kind`, `missing_requests`,
  `enqueue_missing`, `SectionKindError`.
- Производит:

```python
VolumeMethod = Literal["model", "rows"]

class SectionKind:                      # models.py
    volume_method: str                  # NOT NULL, server_default 'model'
    # ck_section_kinds_volume_method, ck_section_kinds_rows_method, uq_section_kinds_rows_article

class KindSpec:                         # services/section_kinds.py
    volume_method: VolumeMethod = "model"
    @property
    def replaces_lines(self) -> bool

REFUSE_ROWS_KIND_FIELD: Final = "rows_kind_field"
```

**Утверждения**
- `upgrade` 0042 → 0043: все прежние виды — `model`, их данные не изменились. Метаданные и схема совпадают.
- База отвергает способ вне списка; `rows` с делением на толщину; `rows` с `check_mode = max`; второй вид `rows` той же статьи и вида работ.
  Второй вид `model` той же статьи с другим названием проходит.
- `downgrade` при одном виде `rows` отказывает и называет число 1; без них столбец уходит.
- Заведение на пустой базе создаёт восемь видов, повтор — ноль созданных и восемь пропущенных. На базе с шестью прежними создаёт два, прежние не
  меняются, включая правленое описание и `version`. Поля двух новых — по таблице §1 спеки, `min_objects = 2`.
- Семья «Устройство жб конструкций» есть и в м³, и в комплектах: берётся м³. Нет семьи в м³, вида работ или статьи — отказ, не создано ни
  одного вида. У статьи 4.1 генподряда уже есть вид `model` — отказ `section_seed_unresolved`.
- Правка вида `rows`: описание и семьи в м³ сохраняются; непустые вынесенные семьи и другая единица — 422 `rows_kind_field`, не записано ничего;
  семья в другой единице — прежний отказ. У вида `model` правка прежняя.
- Для вида `rows` со строками в сметах `missing_requests` пуст, `enqueue_missing` возвращает 0, предпросмотр — 0 запросов и нулевой резерв. У
  базы с обоими способами набор отпечатков запросов равен набору без видов `rows`.
- **Оба способа у одной статьи**, вставлены прямо в базу: `load_kinds` отдаёт `rows` этой статьи и виды `model` других статей, в журнале ошибка;
  запросов по этой статье нет, по другим — прежние. Описание обоих видов читается и правится.
- `kinds_view` отдаёт `volume_method` только у вида `rows`; ответ о виде `model` прежний.
- Слияние семей переносит семью вида `rows` так же, как у `model`.

**Имена**
- Заводятся этой задачей: `VolumeMethod`, `volume_method`, `replaces_lines`, `REFUSE_ROWS_KIND_FIELD`, три ограничения из «Производит».
- Существуют, проверено `grep`-ом: имена из «Потребляет», код `section_seed_unresolved`.

**Проверка**
- ДО: файла нет — 0. ПОСЛЕ: `uv run pytest -n 0 tests/integration/test_rows_kind.py` — ≥ 28.
- Регрессии, ДО и ПОСЛЕ — 209 (54 + 91 + 64): `uv run pytest -n 0 tests/integration/test_section_kinds_schema.py
  tests/integration/test_section_kinds_api.py tests/integration/test_section_volume_queue.py`. Допустимая правка — перечень столбцов и
  начальных видов.

### Task 2: расчёт раздела по строкам

**Files**
- Create: `backend/services/section_rows_volume.py`
- Edit: `backend/services/section_rows.py`
- Test: `backend/tests/unit/test_section_rows_volume.py`

**Interfaces**
- Потребляет: `SectionRow`, `row_volume`, `has_rate`, `has_total`, `same_customer_row`, `PRICE_FLOOR`, `VolumeResult`, `PriceResult`,
  `Unpriced`, `Confirmation`, `_TOLERANCE`; `KindSpec` из задачи 1.
- Производит:

```python
class SectionRow:                       # services/section_rows.py, последнее поле
    is_lump: bool = False

RowClass = Literal["lost", "priced", "empty"]

def derived_rate(row: SectionRow) -> Decimal | None      # итог ÷ объём; без объёма — итог
def row_class(row: SectionRow) -> RowClass

@dataclass(frozen=True)
class RowsFacts:
    rows_count: int                          # строк бетона
    sum_volume: Decimal
    lump_share: Decimal                      # 0…1, не округлена
    no_volume_share: Decimal
    other_volume: Decimal
    missing: Decimal | None                  # None — база неизвестна
    missing_by_row: Mapping[int, Decimal]    # до ограничения
    peers_median: Decimal | None
    volume_source: Literal["check", "manual"] | None
    divisor: Decimal | None                  # None — объём или цена не пригодны

@dataclass(frozen=True)
class RowsSection:
    volume: VolumeResult
    price: PriceResult
    facts: RowsFacts
    marks: Mapping[str, tuple[str, dict]]    # "volume" | "price"

def rows_section(
    kind: KindSpec,
    rows: Sequence[SectionRow],
    others: Sequence[Sequence[SectionRow]],  # тот же раздел у других участников; у договора пусто
    *,
    volume_confirmation: Confirmation | None,
    volume_source: Literal["check", "manual"] | None,
    price_confirmation: Confirmation | None,
) -> RowsSection
```

**Утверждения**
- **Классы.** Расценка и итог — `priced`. Расценка без итога, с нулевым, отрицательным или неконечным итогом — `lost`, в том числе у арматуры без
  объёмов и без строки у других. Итог 30 млн на 3 000 м³ без расценки — `priced`; итог 0,01 на 100 м³ — `empty`; итог без объёма — `priced`.
- 370 млн на 37 000 м³ и 30 млн на 3 000 м³ без расценки: стоимость 400 млн, сумма 40 000, цена 10 000.
- **Причины объёма.** Комплекты, строки семьи без объёма или в другой единице, строки той же единицы чужой семьи: ровно 10 % — `confirmed`,
  на копейку или 0,001 м³ больше — `check` с этой причиной. Несколько причин — в порядке §3.3. Сумма 0 — `empty`, без `other_rows`.
  Неоценённая строка чужой семьи с объёмом в `other_rows` входит.
- Комплект в сумму кубов не входит, в стоимость входит; комплект без своего объёма даёт причину `lump`, а не `no_volume`.
- **Недостача.** Оценено 37 000, явных 3 000 — 3 000, цена `ok`, делитель 37 000. Оценено 9 000, явных 2 000, пустых 3 000, медиана 12 000 —
  3 000, `check`. Медиана 10 000 при тех же числах — 2 000: явные не урезаны. Недостача ровно 10 % базы — `ok`, больше — `check`.
- Пустая строка: объём заказчика 400 и медиана участников 500 — 500; «1» у заказчика и ни одного участника — 0. Строка в тоннах без цены
  недостачи не даёт.
- **Общий пропуск**, четыре участника: одни и те же строки пустые у двоих, троих, всех — у каждого из них `check`; у оценившего — `ok`.
- **Покрытие** двух строк по 500: 1 000 и 0 — не пригоден, 460 и 540 — пригоден; ровно 90 % — пригоден. Не пригоден участник с `lost`, с
  комплектами больше 10 %, с нулевой суммой. Пригодных нет — ограничения нет.
- **Одинаковые строки.** У КП две пустые строки с одним ключом, наименованием и единицей, у заказчика по 500. Другой участник оценил одну на 500
  и одну оставил пустой — покрытие 50 %, не пригоден; оценил обе по 500 — 100 %. У него строка одна — вторая пара не находит, 50 %.
- **Чужой комплект.** Строка другого участника с объёмом 500 и `is_lump`: ожидаемых кубов не даёт и в покрытие не входит, хотя комплектов у него
  меньше 10 % и остальной раздел пригоден. Та же строка без признака даёт 500 и покрывает.
- Подтверждение другого участника на вход функции не поступает: в `others` только строки.
- **Делитель и порядок.** Все строки двух таблиц §3.5. «Сумма, затем внутри» и «внутри, затем сумма» дают одно и то же: сумма плюс недостача.
  Своё число недостачей не увеличивается. «Не в разделе» и `lost` при своём числе: `volume.volume` — это число, `divisor` — `None`.
- **Комплекты.** До своего числа `missing` — `None`, цена не `check` из-за недостачи; своё число 10 000 при 6 000 пустых — недостача 6 000,
  `check`. Подтверждение суммы при сумме 0 не действует.
- Раздел без строк `priced` и `lost`: цена `none`.
- **`unpriced`**: `lost` любой семьи и `empty` строк бетона; порядок — недостающие кубы по убыванию, затем порядок сметы.
- **Отпечаток объёма** меняется от семьи, единицы, объёма, класса, признака комплекта, состава строк и семей вида. Не меняется от описания, `version`,
  названия строки, строк других участников. **Отпечаток цены** — ещё от базы и числа недостачи; чужая строка, не меняющая это число, его не
  трогает. Подтверждение не меняет собственный отпечаток. Новое число объёма при комплектах снимает решение о цене.

**Имена**
- Заводятся этой задачей: всё из «Производит».
- Существуют, проверено `grep`-ом: имена из «Потребляет», кроме `KindSpec.volume_method` (задача 1).

**Проверка**
- ДО: файла нет — 0. ПОСЛЕ: `uv run pytest -n 0 tests/unit/test_section_rows_volume.py` — ≥ 66.
- Регрессии, ДО и ПОСЛЕ — 223 (169 + 54), без правок: `uv run pytest -n 0 tests/unit/test_section_volume.py tests/unit/test_section_rows.py`.

### Task 3: сцена, сравнение, отсечение от денег и подтверждения

**Files**
- Edit: `backend/crud/section_load.py`, `backend/crud/section_scene.py`, `backend/crud/our_price.py`,
  `backend/services/section_compare.py`, `backend/services/section_kinds.py`
- Test: `backend/tests/integration/test_rows_section_scene.py`

**Interfaces**
- Потребляет: `rows_section`, `RowsFacts`, `derived_rate` (задача 2); `load_section_rows`, `build_section_scene`, `section_detail`,
  `section_requests`, `SectionDetail`, `EstimateSections`, `compare_section`, `section_history`, `confirm_volume`, `confirm_price`,
  `lump_check`, `typical_rates`, `load_lump_overrides`, `_section_results`, `EstimateSections.line_sections`, `volume_verdict`,
  `volume_parts`.
- Производит:

```python
class SectionDetail:                    # crud/section_scene.py
    facts: RowsFacts | None = None      # None — вид model

class SectionResult:                    # services/section_compare.py, последнее поле
    replaces_lines: bool = True

REFUSE_VOLUME_FIRST: Final = "volume_first"     # services/section_kinds.py

def _section_results(scene, estimate_id) -> tuple[SectionResult, ...]    # crud/our_price.py: только replaces_lines
```

**Утверждения**
- Строки 4.1.1–4.1.3 входят в вид статьи 4.1, 4.2.x — в 4.2; 4.3 и строки самого корня — ни в один. Каждая строка — не больше чем в одном разделе.
- **Признак комплекта** у строки с вариантом и расценкой совпадает с признаком в разборе: по правилу, при поправке «комплект» и при поправке «не
  комплект». Объём участника пуст, у заказчика 1, высокая расценка — комплект в обоих местах, а `row_volume` остаётся пустым.
- **Намеренное расхождение:** строка «1 м³» без расценки с итогом целого раздела и строка с семьёй без варианта — в разборе признака нет, в разделе
  комплект.
- **Ответы на этом шаге.** Виды заведены, раздел `rows` сравнён: GET этапа, разбора, панели строки и файла подрядчику отвечают 200; все
  итоги, ячейки матрицы и «разные единицы» равны ответам без видов `rows`; у строк раздела нет `compared = true`.
- **Смешанный вид с оценкой по объёмам**, `model` и `rows` у разных статей, оба сравнены: в `volume_verdict` и `volume_parts` раздел `model`
  входит целиком, строки раздела `rows` — построчно, а сам он — нет; в `section_rows` видны оба.
- Раздел `rows` есть в сцене без единой записи в `section_volume_requests`; в счётчики `section_requests` он не входит.
- `unit_price` раздела — стоимость ÷ `facts.divisor`; у договора — с множителем ИПЦ.
- История: два договора класса на разных объектах — охват «класс»; один — все классы; всего один объект — истории нет. Договор с недостачей
  больше 10 %, комплектами или «не в разделе» в вилку не входит; после «внутри раздела» возвращается с увеличенным делителем.
- Сравнённый раздел `rows`: `median_pct` есть; `over_lowest`, `over_freshest`, `below` — `None`; `replaces_lines` — `False`. У `model` — прежние.
- Подтверждения: сумма, своё число, «внутри», «не в разделе», снятие. Устаревший отпечаток — 409 `coverage_changed`. Источник `model`, а при
  нулевой сумме и `check` — 422 `source_has_no_volume`; цена при `lost` — `total_missing`; при пустом списке — `nothing_unpriced`; при комплектах или нулевой
  сумме без подтверждённого объёма — `volume_first`. Каждый отказ ничего не пишет.
- Место цены принимается в состоянии `ok` и у договора, где все строки без цены — «1» у участника и 0 у заказчика.
- Подтверждение действует в сцене сразу после записи и слетает после смены семьи строки, поправки комплекта, нового КП, изменившего недостачу. Новое
  КП, не изменившее её, решение не снимает.
- `section_detail` и сцена дают один отпечаток для одной сметы.
- Число запросов к базе при сборке сцены одинаково для двух и шести смет. У вида работ только с видами `model` оно равно прежнему.
- **Оба способа у одной статьи:** каждая строка — ровно в одном разделе, в `rows`; раздела `model` этой статьи нет, хотя ответ модели сохранён; остальные
  разделы `model` прежние.

**Имена**
- Заводятся этой задачей: `SectionDetail.facts`, `SectionResult.replaces_lines`, `REFUSE_VOLUME_FIRST`.
- Существуют, проверено `grep`-ом: остальные имена из «Потребляет».

**Проверка**
- ДО: файла нет — 0. ПОСЛЕ: `uv run pytest -n 0 tests/integration/test_rows_section_scene.py` — ≥ 46.
- Регрессии, ДО и ПОСЛЕ — 496 (33 + 91 + 17 + 57 + 37 + 177 + 84), без правок: `uv run pytest -n 0 tests/integration/test_section_scene.py
  tests/integration/test_section_kinds_api.py tests/integration/test_section_window_data.py tests/unit/test_section_compare.py
  tests/integration/test_volume_verdict_api.py tests/integration/test_our_price_offer_api.py
  tests/integration/test_our_price_round_api.py`.

### Task 4: охват и граница ответов

**Files**
- Edit: `backend/services/our_price.py`, `backend/crud/our_price.py`, `backend/crud/section_scene.py`
- Test: `backend/tests/unit/test_rows_section_totals.py`, `backend/tests/integration/test_rows_section_api.py`

**Interfaces**
- Потребляет: `SectionResult.replaces_lines`, `SectionDetail.facts` (задача 3); `OfferEvaluation`, `StateBucket`, `offer_totals`,
  `lines_totals`, `section_rows_view`, `kind_estimates_view`, `_totals_view`, `_section_results`, `_section_field`, `_section_requests_field`.
- Производит:

```python
# services/our_price.py
def covered_by_sections(evaluation: OfferEvaluation, sections: Sequence[SectionResult]) -> StateBucket
```

- Ответы — по таблицам §5 спеки: `participants[0].totals.covered_by_sections: {lines, amount}`; у записи `kind` и у сметы окна —
  `volume_method`, `volume_source`, `missing_volume`, `peers_median_volume`, `volume_facts`, `rows_count`, `unpriced[].missing_volume`.

**Утверждения**
- Раздел 100 млн, построчно сравнимо 60, без аналогов 40: сравнимо 60, «не с чем» 40, охвачено 40 и число этих строк. Раздел не сравнён —
  охвачено 0. Строка «разные единицы» в охват не входит.
- `covered_by_sections` считается по полному списку разделов сцены, а не по отсечённому.
- Группа системы, часть строк которой в разделе `rows`, не делится: деньги берутся по группе.
- **Граница ответов.** Один и тот же генподряд до и после заведения видов: этап, панель строки и файл подрядчику равны; у разбора после удаления ровно
  перечисленных в §5 ключей — равен. Проверка сравнивает наборы ключей рекурсивно, лишний ключ на любом уровне её роняет.
- `section_requests`, `compared_sections`, `compared_section_lines`, `section` у строки: только `model` — есть, только `rows` — нет, оба способа —
  есть.
- Каждое поле таблицы §5 в случаях: сравнён; комплекты; чужая семья; недостача; `lost`; «не в разделе» при своём объёме — `volume` виден,
  `unit_price` и `median_pct` — `null`; база НДС неизвестна.
- «Остальное статьи»: строки 4.3, 4.99 и корня — одна запись `rest`, сумма трёх записей равна сумме статьи, каждая строка ровно в одной; нет таких
  строк — нет записи. У нулевого цикла записи прежние.
- `peers_median_volume` — медиана пригодных участников, а не всех; совпадает с той, что ограничила недостачу.
- Окно вида: участники и договоры со строками раздела, у договора со строками «не предусмотрено» `unpriced` непуст; `check_unit_price` — стоимость ÷ сумма;
  `model_basis`, `check_basis` пусты; снятое подтверждение называет, что изменилось.
- Единая ставка НДС меняет показанные деньги и не меняет отклонение; ИПЦ меняет медиану договоров.
- `member` читает разбор и окно, запись получает 403.

**Имена**
- Заводятся этой задачей: `covered_by_sections` и поля ответа из «Производит».
- Существуют, проверено `grep`-ом: имена из «Потребляет»; поле `peers_median_volume` у записи `kind`.

**Проверка**
- ДО: файлов нет — 0. ПОСЛЕ: `uv run pytest -n 0 tests/unit/test_rows_section_totals.py tests/integration/test_rows_section_api.py` — ≥ 40.
- Регрессии, ДО и ПОСЛЕ — 556 (12 + 9 + 56 + 57 + 177 + 84 + 37 + 17 + 107), без правок: `uv run pytest -n 0
  tests/unit/test_section_totals.py tests/unit/test_breakdown_totals.py tests/unit/test_analog_totals.py tests/unit/test_volume_verdict.py
  tests/integration/test_our_price_offer_api.py tests/integration/test_our_price_round_api.py tests/integration/test_volume_verdict_api.py
  tests/integration/test_section_window_data.py tests/integration/test_kp_file_export.py`.

### Task 5: экран — таблица статей и охват

**Files**
- Edit: `OfferArticlesTable.tsx`, `SectionKindRow.tsx`, `SectionDetails.tsx`, `NotComparableBreakdown.tsx`, `sectionModel.ts`,
  `ourPriceCopy.ts`, `types/domain.ts`, `test/fixtures.ts`, `test/handlers.ts`
- Test: `frontend/src/pages/tenders/our-price/RowsSection.test.tsx`

**Interfaces**
- Потребляет: ответ задачи 4; `SectionKindView`, `OurPriceTotals`, `SectionUnpriced`, `sectionVolumeWarning`, `sectionPriceWarning`.
- Производит:

```ts
// types/domain.ts
export type SectionVolumeReason = /* прежние */ | "lump" | "empty" | "other_rows";
export interface RowsVolumeFields {
  volume_method?: "rows";
  volume_source?: "check" | "manual" | null;
  missing_volume?: Decimal | null;
  peers_median_volume?: Decimal | null;
  volume_facts?: { lump_share: string; no_volume_share: string; other_volume: Decimal };
  rows_count?: number;
}
// SectionKindView и SectionEstimateView расширяют RowsVolumeFields; SectionUnpriced — missing_volume?: Decimal | null
// OurPriceTotals — covered_by_sections?: { lines: number; amount: MoneyPair | null }
```

**Утверждения**
- Генподряд с видами `rows`: колонки «за единицу» и «К медиане договоров», колонки «Статья целиком, ₽» нет; статья 4 раскрывается в две записи и
  «Остальное статьи», а оно — в таблицу строк.
- Случаи макета — сравнён, комплекты, чужая семья, недостача, обе причины, потерянная сумма, нет истории — показывают тексты макета и §6 спеки; в каждом
  «Дороже», «Ниже» и «Не с чем» — из `lines_totals`.
- «Не в разделе» при своём объёме: число видно, цена за единицу и отклонение — прочерк, есть «Изменить».
- Раскрытый раздел `rows` не содержит слов «для справки»; у раздела `model` подпись прежняя.
- «Почему не с чем сравнить»: строка «Из них …» есть при сумме больше нуля; при нуле и без поля её нет. Сумма блока та же.
- `admin` видит кнопки, `member` — «подтверждает администратор».
- Фильтры строк, цели и карточка вывода при тех же строках дают то же, что без `section_rows`.
- Нулевой цикл: прежние тесты без правок.

**Имена**
- Заводятся этой задачей: `RowsVolumeFields`, новые значения `SectionVolumeReason`, `covered_by_sections` в типе.
- Существуют, проверено `grep`-ом: имена из «Потребляет».

**Проверка**
- ДО: файла нет — 0. ПОСЛЕ: `npx vitest run src/pages/tenders/our-price/RowsSection.test.tsx` — ≥ 24.
- Регрессии, ДО и ПОСЛЕ — 414 (70 + 16 + 29 + 145 + 5 + 106 + 28 + 15), без правок: `npx vitest run` по файлам `SectionKindRow.test.tsx`,
  `SectionDetails.test.tsx`, `NotComparableBreakdown.test.tsx`, `OurPriceOfferPage.test.tsx`, `sectionModel.test.ts`, `ourPriceCopy.test.ts`,
  `breakdownModel.test.ts`, `OfferComposition.test.tsx` в `src/pages/tenders/our-price/`.
- `npx tsc -b`, `npx eslint` по изменённым файлам; снимок рядом с макетом.

### Task 6: экран — окна объёма, цены и вида

**Files**
- Edit: `SectionConfirmDialog.tsx`, `SectionKindDialog.tsx`, `ourPriceCopy.ts`, `test/handlers.ts`
- Test: `frontend/src/pages/tenders/our-price/RowsSectionDialogs.test.tsx`

**Interfaces**
- Потребляет: `RowsVolumeFields` (задача 5); `SectionConfirmDialog`, `SectionKindDialog`, `useConfirmSection`, `useSectionKindEstimates`,
  `manualVolume`. Нового не производит.

**Утверждения**
- Окно объёма: «сумма объёмов строк» и «Своё число»; варианта модели нет. При сумме 0 — только своё число. Цена за единицу у суммы видна при
  недостаче 10 % и меньше, иначе её нет. Подсказки — медиана участников и договоров.
- Запись: сумма уходит как `source = check`, своё число — `manual`, с отпечатком показанного ответа. Ничего не выбрано — «Подтвердить» заперта.
- Окно цены: пять строк без цены — видны три и «ещё 2», раскрытие показывает все с примечаниями; недостающие кубы названы. При потерянной сумме оба
  варианта заперты с причиной; при комплектах без объёма окно говорит сначала подтвердить объём.
- 409 `coverage_changed` — окно перечитано, выбор снят. 422 `volume_first` — понятный текст.
- Окно вида `rows`: нет колонки «Модель», вынесенных семей и предпросмотра запросов; сохранение идёт сразу. У сметы «без цены N из M строк»; «Где цена»
  есть и у договора, у `member` её нет. После «Не в разделе» разбор перечитан, договор ушёл из вилки.
- В обоих окнах видны ставка НДС и месяц приведения.
- Окна видов `model` прежние: прежние тесты без правок.
- Клавиатура: выбор стрелками, Esc закрывает, фокус возвращается на кнопку.

**Имена**
- Заводятся этой задачей: нет.
- Существуют, проверено `grep`-ом: имена из «Потребляет», кроме `RowsVolumeFields`.

**Проверка**
- ДО: файла нет — 0. ПОСЛЕ: `npx vitest run src/pages/tenders/our-price/RowsSectionDialogs.test.tsx` — ≥ 22.
- Регрессии, ДО и ПОСЛЕ — 106 (49 + 39 + 18), без правок: `npx vitest run src/pages/tenders/our-price/SectionConfirmDialog.test.tsx
  src/pages/tenders/our-price/SectionKindDialog.test.tsx src/pages/tenders/our-price/confirmVolumeInput.test.ts`.
- `npx tsc -b`, `npx eslint` по изменённым файлам; снимок рядом с макетом.

### Task 7: документы, стенд, приёмка

**Files**
- Create: `docs/devlog/ДАТА-concrete-section.md`
- Edit: `docs/reference/schema.md`, `docs/reference/money-axes.md`, `docs/reference/screens.md`, `docs/product-roadmap.md`,
  `docs/superpowers/specs/2026-12-23-article-main-volume-design.md` (ссылка на второй способ), `docs/TECH_DEBT.md`, если найдутся долги

**Interfaces**
- Потребляет: всё выше. Нового не производит.

**Утверждения**
- *Стенд* — копия `gca_dev` со своим портом бэкенда. В `gca_dev` не пишется ничего; ответы «до» сняты кодом `main` с той же копии.
- *Миграция и заведение видов на копии*: шесть прежних видов и 11 подтверждений те же, новых видов два, запросов модели не прибавилось.
- *Разделы*: 26 КП, 52 раздела; состояния, суммы, недостача и отклонения сходятся с независимым расчётом, который модулей расчёта фичи не
  использует: 49 сравнены, отклонения сходятся до 0,01 п. п. Расхождение объяснено в devlog до показа пользователю.
- *Остановленные три раздела* проведены через окна: комплекты — свой объём, недостача — «внутри раздела», затем «не в разделе».
- *Торг*: ответы всех этапов, разборов, выборки панелей и файлов генподряда — по п. 3 §9 спеки. *Нулевой цикл*: ответы всех КП посимвольно прежние, 11
  подтверждений действуют.
- *Время*: холодный этап и разбор до и после, не меньше пяти замеров вперемежку, медианы в devlog. Рост больше 15 % — остановка и разбор с
  пользователем.
- *Экран*: `admin` и `member`, обе темы, ширина макета и телефона, снимки рядом с макетом; ховер и курсор.
- Свои процессы, копия базы и учётка стенда после приёмки убраны.

**Имена**
- Заводятся этой задачей: нет.
- Существуют: документы из «Edit».

**Проверка**
- `just check-agents-index` — 18 из 18 до и после; тестов задача не заводит. Приёмка — по списку выше.

## Команды проверки

- По задаче: указаны в самой задаче.
- По фиче целиком: `just ci` в GitHub Actions после каждого пуша (`gh run list`), стенд — задача 7.

## Где проверено каждое требование спеки

| Спека | Задача |
|---|---|
| §1 хранение, виды, правка | 1 |
| §2 строки, комплект, без модели | 1, 3 |
| §3 расчёт, отпечатки; §8 «Расчёт» 1–8 | 2; связка с базой — 3 |
| §4 история и сравнение; раздел вне сумм | 3 |
| §4 охват | 4 |
| §5 граница и поля ответов | 4 |
| §5 подтверждения и отказы | 3, права — 4 |
| §6 таблица, раздел, охват | 5 |
| §6 окна | 6 |
| §7 неизменность | регрессии 1–6, приёмка 7 |
| §9 приёмка, §10 документы | 7 |

## Состояние гейта

Гейт 3 пройден 26.12.2026: ревью закрыто на `97220174`, план одобрен пользователем.
