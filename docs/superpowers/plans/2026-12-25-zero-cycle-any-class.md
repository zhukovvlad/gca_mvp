# План: нулевой цикл — вывод по объёмам работ, без класса здания

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task.

**Спека:** [`2026-12-25-zero-cycle-any-class-design.md`](../specs/2026-12-25-zero-cycle-any-class-design.md), гейт 2 пройден 25.12.2026
**Дизайн:** [`2026-12-25-zero-cycle-any-class.md`](../design/2026-12-25-zero-cycle-any-class.md), макет
[`page.html`](../design/2026-12-25-zero-cycle-any-class/page.html)
**Ветка:** `feat/zero-cycle-any-class`, черновой PR #149

**Редакция 1, 25.12.2026.**

**Редакция 2, 25.12.2026** — по ревью Codex к `b0d4f04d`: комплект внутри сравнённого раздела (задачи 1–3, спека §0 п. 8), оба запрета окна
цены (задача 6), запускаемые команды ДО и ПОСЛЕ, основание режима проверок.

**Гейт 3 пройден 25.12.2026** — ревью Codex закрыто на `6455706e`, план и правило о комплекте внутри раздела одобрены пользователем.

**Goal:** КП нулевого цикла оценивается по ценам работ против медианы наших договоров, без класса и без цены на м² здания; объём и
состав цены подтверждаются прямо от предупреждения.

**Architecture:** признак у вида работ читается в шапке сцены и решает два вопроса: какой класс передать в подбор (`None` — любой) и
сравнивать ли системы. Вывод — чистый расчёт поверх готовых строк и разделов; прежние суммы не меняются. Экран ветвится по
`tender.price_basis`.

**Tech Stack:** FastAPI, SQLAlchemy 2.0, PostgreSQL, Alembic, pytest; React, TanStack Query, shadcn/ui, MSW, Vitest.

## Global Constraints

- **`area` не меняется**: ответы этапа, разбора, панели строки и файл подрядчику прежние, кроме нового `tender.price_basis`. Прежние
  тесты проходят без правок, кроме точного состава `tender`.
- Ветвление — только по признаку; названия вида работ в коде расчёта и экрана нет.
- Деньги — `Decimal`, считает сервер, в ответе пары `{net, shown}`; отклонения и доли — по нетто, клиент деньги не считает.
- `comparable_amount`, торг, блок состава и отпечатки подтверждений считаются как сейчас.
- Запись подтверждений — `require_admin`, прежние адреса, тела и отказы.
- `gca_dev` — только чтение; её миграция — после мержа, по слову пользователя. Тесты — `gca_test`, `pytest -n 0`,
  `TEST_DATABASE_URL="postgresql+psycopg://postgres@localhost:5459/gca_test"`.
- Репозиторий публичный: в тестах и документах вымышленные объекты, подрядчики и цены.
- Компоненты — только shadcn/ui, лоадер — `RecalcOverlay`, тексты — `ourPriceCopy.ts`. Vitest запускать из `C:\…` (заглавная буква).
- **Проверки по риску — отступление от `docs/process/implementation.md` и `AGENTS.md` §9.3 по решениям пользователя** (28.10, 10.11 и
  02.12.2026, так же шли планы «Цены работ» и «Главный объём статьи»): ревью Opus, не больше 7 снятий на задачу, — задачи 1–4. Задачи 5
  и 6 — приёмка оркестратором: тесты, `tsc`, `eslint`, снимок рядом с макетом, а у задачи 6 ещё и сценарий со сменой данных в браузере.
  Исполнители гоняют наборы своей «Проверки»; полный `just ci` идёт в GitHub Actions после каждого пуша, красный прогон чинится до
  следующей задачи. Итог — Codex.

## Review Focus

1. Место, где класс тендера остался: договор другого класса молча пропал или помечен «другой класс».
2. Двойной счёт: строка сравнённого раздела вошла и построчно, и в раздел, и в «остальные работы».
3. Отрицательная сумма попала в отклонение или в долю; порог сравнён с округлённым числом.
4. Этап и разбор дают разный вывод по одному КП.
5. Окно отправило отпечаток не того ответа, который показан; изменился отпечаток существующих подтверждений.

## Структура файлов

Бэкенд (`backend/`):

- Create: `alembic/versions/2026_12_25_0042-work_type_price_basis.py`, `services/volume_verdict.py`, `crud/volume_verdict_view.py`.
- Edit: `models.py`, `crud/our_price.py`, `crud/section_scene.py`, `crud/reference_search.py`, `routers/section_kinds.py`,
  `services/our_price.py`, `services/analog_ladder.py`, `services/reference_blocks.py`, `services/section_compare.py`,
  `services/section_volume.py`, `services/kp_comment.py`, `services/kp_file.py`.
- Test: unit — `test_volume_verdict.py`, `test_any_class.py`; integration — `test_price_basis_schema.py`, `test_price_basis_scene.py`,
  `test_volume_verdict_api.py`, `test_section_window_data.py`.

Фронт (`frontend/src/pages/tenders/our-price/`):

- Create: `VolumeVerdictCard.tsx`, `volumeVerdictModel.ts`, `SectionConfirmDialog.tsx`, `confirmVolumeInput.ts` и тесты к ним.
- Edit: `OurPriceOfferPage.tsx`, `OurPriceRoundPage.tsx`, `ParticipantCard.tsx`, `ArticlesMatrix.tsx`, `OfferArticlesTable.tsx`,
  `OfferComposition.tsx`, `SectionKindRow.tsx`, `SectionDetails.tsx`, `SectionKindDialog.tsx`, `LineStateText.tsx`, `breakdownModel.ts`,
  `ourPriceCopy.ts`; `types/domain.ts`, `services/queries.ts`, `services/queryKeys.ts`, `services/api/domain.ts`, `test/handlers.ts`,
  `test/fixtures.ts`.

Документы — задача 7.

## Решения плана, которых нет в спеке

1. **Класс для расчёта — свойство шапки `calc_class_id`.** `rate_class_id` остаётся для показа. Все вызовы подбора переводятся на
   новое имя; проверка — поиск по `head.rate_class_id`: он встречается только в `_tender_view`, самом свойстве и загрузке шапки.
2. **`class_contracts` при `volume` пуст.** Медианы и вилки класса становятся пустыми сами, отдельных ветвей в `_cell_of` и
   `_participant_view` не нужно.
3. **Системы выключаются аргументом `compare_systems`** у `evaluate_offer`, по умолчанию `True`: ядро не знает о видах работ.
4. **`pick_source` работает только с системами**, а они при `volume` не сравниваются; источник работы даёт `work_source`, класс там не
   участвует. Аргумент всё равно становится `int | None`, чтобы `kp_file` принимал одно значение. Проверка 4 спеки идёт через файл.
5. **Дополнительные работы хранит сцена** и только при `volume`: один запрос на все сметы, попадает в кэш сцены. Разбор берёт их оттуда же
   и второго запроса не делает; при `area` он читает их сам, как сейчас.
6. **Показ вывода — отдельный модуль** `crud/volume_verdict_view.py`: в `crud/our_price.py` уже 3 142 строки.
7. **Строки сверки — новое поле `VolumeResult.check_basis` со значением по умолчанию**; в отпечаток не входит.
8. **Ключ запроса окна получает единую ставку.** Окно описания раздела её не передаёт: денег в нём нет.

## Перед задачей 1

Влить `main`, если он ушёл; голова миграций — 0041; CI зелёный. Числа «ПОСЛЕ» — нижняя граница, точное число исполнитель пишет в отчёт.

## Задачи

### Task 1: признак, класс, системы

**Files**
- Create: `backend/alembic/versions/2026_12_25_0042-work_type_price_basis.py`
- Edit: `backend/models.py`, `backend/crud/our_price.py`, `backend/crud/section_scene.py`, `backend/crud/reference_search.py`,
  `backend/services/our_price.py`, `backend/services/analog_ladder.py`, `backend/services/reference_blocks.py`,
  `backend/services/section_compare.py`, `backend/services/kp_comment.py`, `backend/services/kp_file.py`
- Test: `backend/tests/unit/test_any_class.py`, `backend/tests/integration/test_price_basis_schema.py`,
  `backend/tests/integration/test_price_basis_scene.py`

**Interfaces**
- Потребляет: `evaluate_offer`, `ladder_for`, `excluded_trace`, `parts_reference`, `zone_groups`, `link_groups`, `section_history`,
  `build_section_scene`, `search_reference`, `pick_source`, `line_comment_inputs`, `_vat_dropped_view` (существуют).
- Производит:

```python
PriceBasis = Literal["area", "volume"]

# models.py
class WorkType:
    price_basis: str            # NOT NULL, server_default 'area', ck_work_types_price_basis

# crud/our_price.py
class _Head:
    price_basis: PriceBasis     # вид работ не указан — "area"
    @property
    def calc_class_id(self) -> int | None

# services/our_price.py
class LineState(str, Enum):
    not_by_area = "not_by_area"     # после no_price, перед no_area

def evaluate_offer(..., tender_class_id: int | None, ..., compare_systems: bool = True) -> OfferEvaluation

# services/section_compare.py
class SectionHistory:
    scope: Literal["class", "other_class", "any"]
# tender_class_id: int | None — у всех функций из «Потребляет», где он есть
```

- Ответ этапа и разбора: `tender.price_basis`.

**Утверждения**
- `upgrade` 0041 → 0042: `volume` получает ровно вид «Нулевой цикл», в том числе записанный как « нулевой ЦИКЛ »; остальные `area`; без
  такого вида миграция проходит. `downgrade` убирает колонку. Метаданные и схема совпадают; значение вне списка база отвергает.
- Вид `volume`, переименованный после миграции, считается так же. Тендер без вида работ — `area`.
- `None` вместо класса, договоры двух классов: ступени работы только 1 и 2, `other_class = false`; самая низкая и самая свежая берутся
  из обоих классов. С классом — прежний выбор.
- `section_history` при `None`: охват — все пригодные договоры, `scope = "any"`; при `min_objects = 2` и одном объекте истории нет.
- `zone_groups`, `link_groups`, `parts_reference`, `excluded_trace` и справочный поиск при `None` не отсеивают и не помечают договор другого
  класса.
- Тендер `area` с подключёнными в панели договорами вида `volume` учитывает класс; тендер `volume` с подключёнными договорами `area` — нет.
- `volume`: строка-система с пригодной историей на м² — `not_by_area`, без ступеней, групп, цели и текста цены. Без цены —
  `no_price`; в разборе моделью — `in_progress`; при неизвестной базе НДС — `unknown_vat_base`. Просмотр ступени отвечает `unknown_rung`.
- **Комплект внутри раздела**, работы 100 и комплект 20: раздел сравнён — сравнимо 120, «Не с чем сравнить» 0; раздел не сравнён, работы
  сравнимы построчно — 100 и 20. Сумма КП 120 в обоих случаях. Состав раздела, цена за единицу и отпечатки те же, что до задачи.
- Сумма комплекта вне сравнённого раздела — в «Не с чем сравнить»; сумма КП равна сравнимым, разным единицам, несравнимым и отдельно посчитанным дополнительным работам.
- `volume` без площади объекта: работы и разделы сравнены.
- Файл подрядчику при `volume` называет договор другого класса, когда самая низкая расценка у него.
- `area`: ответы этапа, разбора, панели и файл равны прежним, кроме `tender.price_basis`; проверено и у вида работ с видами разделов.

**Имена**
- Заводятся этой задачей: `PriceBasis`, `price_basis`, `calc_class_id`, `not_by_area`, `compare_systems`, `ck_work_types_price_basis`.
- Существуют, проверено `grep`-ом: функции из «Потребляет», `LineState`, `SectionHistory`, `_Head`, `WorkType`.

**Проверка**
- ДО: новых файлов нет, запускать нечего — 0. ПОСЛЕ: `cd backend && uv run pytest -n 0 tests/unit/test_any_class.py
  tests/integration/test_price_basis_schema.py tests/integration/test_price_basis_scene.py` — ≥ 36.
- Регрессии, одна команда ДО и ПОСЛЕ — 1 152: `cd backend && uv run pytest -n 0 tests/unit/test_analog_ladder.py
  tests/unit/test_our_price_systems.py tests/unit/test_section_compare.py tests/unit/test_kp_file_comment.py
  tests/unit/test_kp_file_rows.py tests/integration/test_section_scene.py tests/integration/test_section_kinds_api.py
  tests/integration/test_our_price_round_api.py tests/integration/test_our_price_offer_api.py tests/integration/test_work_types_api.py
  tests/integration/test_work_types_surfaces.py tests/integration/test_ref_analogs_panel.py tests/integration/test_kp_file_export.py`.
  По наборам, без правок ожиданий: unit `test_analog_ladder.py` 153, `test_our_price_systems.py` 38, `test_section_compare.py` 57,
  `test_kp_file_comment.py` 165, `test_kp_file_rows.py` 195; integration `test_section_scene.py` 33, `test_section_kinds_api.py` 91,
  `test_our_price_round_api.py` 84, `test_our_price_offer_api.py` 177, `test_work_types_api.py` 12, `test_work_types_surfaces.py` 22,
  `test_ref_analogs_panel.py` 18, `test_kp_file_export.py` 107. Допустимая правка — новый ключ в точном составе `tender`.

### Task 2: расчёт вывода

**Files**
- Create: `backend/services/volume_verdict.py`
- Test: `backend/tests/unit/test_volume_verdict.py`

**Interfaces**
- Потребляет: `OfferEvaluation`, `LineResult`, `LineState`, `SectionResult`, `lines_totals` (существуют).
- Производит:

```python
VOLUME_VERDICT_MIN_COVERAGE: Final[Decimal]      # 0.5

@dataclass(frozen=True)
class VolumeVerdict:
    status: Literal["ok", "low", "none"]
    amount: Decimal | None
    ours: Decimal | None
    difference: Decimal | None
    pct: Decimal | None                          # в процентах, не округлён
    coverage: Decimal | None                     # доля 0…1, не округлена
    single_contract: Decimal | None
    negative: Decimal

@dataclass(frozen=True)
class VolumePart:
    kind_id: int | None                          # None — «остальные работы»
    lines: int
    contracts: int | None
    amount: Decimal
    ours: Decimal
    difference: Decimal
    pct: Decimal | None
    coverage: Decimal

def volume_verdict(
    evaluation: OfferEvaluation,
    weights: Mapping[int, Decimal | None],
    sections: Sequence[SectionResult],
    *,
    additional: Sequence[Decimal] = (),          # нетто, каждая работа отдельно
    line_ids: Collection[int] | None = None,     # None — весь КП
) -> VolumeVerdict

def volume_parts(
    evaluation: OfferEvaluation,
    weights: Mapping[int, Decimal | None],
    sections: Sequence[SectionResult],
    *,
    additional: Sequence[Decimal] = (),
) -> tuple[VolumePart, ...]

def floor_pct(share: Decimal | None) -> str | None
```

**Утверждения**
- Раздел 100 при медиане на 25 % ниже его цены и строка 50 вровень с медианой: `ours` 125, `pct` 20, `amount` 150.
- Строка 10 × 100 с суммой 800 и медианой 90: `ours` 900, `pct` −11,1.
- Строки сравнённого раздела сами по себе единицами не становятся; несравнённый раздел единицей не становится, его строки — построчно.
- Без отрицательных сумм `amount` равен `comparable_amount` у КП и любого подмножества `line_ids`; раздел входит в подмножество, когда в
  нём все его строки. Сумма `amount` и `ours` частей равна итогу.
- Доля: 40 сравнимых, 80 без аналогов, −50 — 33,3 %, `low`; 80 сравнимых и −30 — 100 %. `works` включает строки в любом состоянии и
  положительные дополнительные работы; дополнительная работа без цены в истории долю уменьшает.
- Сравнимая строка −30 против −24 рядом с работой 80 против 80: `amount` 80, `pct` 0, доля 100 %, `negative` −30. При −100 против −80 —
  то же, `ok`.
- `works + negative` равно сумме набора по одному разбиению: сравнённые разделы целиком, строки **вне** них и дополнительные работы.
- Комплект 20 внутри сравнённого раздела 120: доля 100 %, части — один раздел на 120. Тот же раздел не сравнён: доля 83,3 %.
- Порог по неокруглённой доле: ровно 0,5 — `ok`; 0,4999 — `low`, `pct` пуст, остальное заполнено.
- `none`: нет единиц — доля 0; нет положительных сумм — доля пуста; только отрицательная сравнимая — доля пуста. Делений на ноль нет.
- Один договор: строка, у которой все аналоги без выбросов из одного договора, входит; два договора одного объекта — нет; выброс из
  второго договора строку не выручает. У раздела — по расценкам охвата.
- Части: порядок по модулю разницы, «остальные» при равенстве последние. У «остальных» доля среди работ вне сравнённых разделов; ниже
  половины `pct` пуст, `difference` есть. У раздела доля 1. Нет единиц-строк — записи «остальные» нет.
- `floor_pct`: 0,4999 — `49.9`, 0,5 — `50.0`, 0,9999 — `99.9`, 1 — `100.0`, 0 — `0.0`, `None` — `None`.

**Имена**
- Заводятся этой задачей: всё из «Производит».
- Существуют, проверено `grep`-ом: имена из «Потребляет».

**Проверка**
- ДО: файла нет — 0. ПОСЛЕ: `cd backend && uv run pytest -n 0 tests/unit/test_volume_verdict.py` — ≥ 31.
- Регрессии, ДО и ПОСЛЕ — 77 (12 + 9 + 56), без правок: `cd backend && uv run pytest -n 0 tests/unit/test_section_totals.py
  tests/unit/test_breakdown_totals.py tests/unit/test_analog_totals.py`.

### Task 3: вывод в ответах этапа и разбора

**Files**
- Create: `backend/crud/volume_verdict_view.py`
- Edit: `backend/crud/our_price.py`, `backend/crud/section_scene.py`
- Test: `backend/tests/integration/test_volume_verdict_api.py`

**Interfaces**
- Потребляет: `volume_verdict`, `volume_parts`, `floor_pct`, `PriceBasis` (задачи 1, 2); `load_additional_works`, `money_pair`, `pct_str`,
  `show_rate`, `category_roots`, `section_rows_view`, `_participant_view`, `_cell_of` (существуют).
- Производит:

```python
# crud/our_price.py
class _Scene:
    additional_works: Mapping[int, Sequence[tuple[int | None, Decimal]]]   # при "area" пусто

# crud/volume_verdict_view.py
def volume_verdict_view(verdict: VolumeVerdict, rate: Decimal | None) -> dict
def volume_parts_view(parts: Sequence[VolumePart], kinds: Sequence[KindSpec], rate: Decimal | None) -> list[dict]

# crud/section_scene.py
def section_rows_view(..., volume_of: Callable[[Sequence[int]], dict | None] | None = None) -> list[dict]
```

- Поля ответа — §5 спеки: `volume_verdict` у участника, ячеек, «Итого», статей разбора и `section_rows`; `volume_parts` у участника в
  разборе.

**Утверждения**
- `volume`: `volume_verdict` участника на этапе и в разборе равны, равны и ячейки с теми же статьями разбора.
- Комплект внутри сравнённого раздела: доля, корзины и сумма КП сходятся в обоих ответах.
- Дополнительная работа входит в долю КП и своего корня, без статьи — «Нераспределённого»; в строках второго уровня её нет. Работа со
  знаком минус — в `negative` того же корня.
- `class_median_pct`, `class_median_per_sqm`, `whole`, все `ours_class_*` — `null`, `history.per_sqm` — `[]`; `per_sqm` участника и ячеек
  есть. Без площади `per_sqm` пуст, вывод есть.
- Нет сметы или неизвестна база НДС — `volume_verdict` равен `null`, остальное как сейчас.
- КП 20 %, договор 0 %, единая ставка 22 %: `net` и `shown` каждой пары; `pct` и доли от ставки не зависят. С рядом ИПЦ меняются `ours` и
  `pct`, `amount` прежний.
- `status = "low"`: `pct` равен `null`, `coverage_pct` при доле 0,4999 — `"49.9"`. Статья `low` внутри КП `ok`.
- `volume_parts` называет разделы заголовком вида, «остальные работы» — `kind_id = null`, `contracts = null`.
- Вид работ `volume` без видов разделов: вывод считается по строкам, `section_rows` нет.
- Подтверждение объёма раздела меняет вывод следующего ответа: кэш сцены его не держит.
- Запросов к базе на этапе при двух и при четырёх участниках поровну; при `area` столько же, сколько до фичи, на этапе и в разборе. При
  `volume` разбор читает дополнительные работы один раз.
- `area`: ключей `volume_verdict` и `volume_parts` нет нигде, в том числе у вида работ с видами разделов.

**Имена**
- Заводятся этой задачей: всё из «Производит».
- Существуют, проверено `grep`-ом: имена из «Потребляет», `KindSpec`.

**Проверка**
- ДО: файла нет — 0. ПОСЛЕ: `cd backend && uv run pytest -n 0 tests/integration/test_volume_verdict_api.py` — ≥ 27.
- Регрессии, ДО и ПОСЛЕ — 472 (84 + 177 + 23 + 33 + 91 + 24 + 40), без правок: `cd backend && uv run pytest -n 0
  tests/integration/test_our_price_round_api.py tests/integration/test_our_price_offer_api.py
  tests/integration/test_our_price_single_rate.py tests/integration/test_our_price_inflation.py
  tests/integration/test_section_kinds_api.py tests/integration/test_stage_cache_api.py tests/integration/test_stage_cache_tracking.py`.

### Task 4: данные окна проверки

**Files**
- Edit: `backend/services/section_volume.py`, `backend/crud/section_scene.py`, `backend/routers/section_kinds.py`
- Test: `backend/tests/integration/test_section_window_data.py`, `backend/tests/unit/test_section_volume.py`

**Interfaces**
- Потребляет: `VolumeResult`, `volume_state`, `fingerprint`, `SectionDetail`, `kind_estimates_view`, `validate_single_rate`, `money_pair`
  (существуют).
- Производит:

```python
# services/section_volume.py
class VolumeResult:
    model_basis: tuple[int, ...] = ()
    check_basis: tuple[int, ...] = ()

# crud/section_scene.py
def kind_estimates_view(db, *, kind_id: int, tender_id: int, round_id: int, single_rate: Decimal | None = None) -> dict
```

- `GET /section-kinds/{kind_id}/estimates?tender_id&round_id&single_rate`: у сметы новые `net_total`, `model_basis`, `check_basis`,
  `model_unit_price`, `check_unit_price`.

**Утверждения**
- **Отпечатки прежние**: для тех же строк, ответа модели и вида отпечаток объёма и цены побайтно равен отпечатку до задачи; сохранённые
  подтверждения действуют.
- `check_mode = sum`: `check_basis` — все строки сверки, их объёмы в единице вида дают `check_volume`; у стены — с делением на толщину.
  `max` — одна строка с наибольшим объёмом, при равенстве первая по порядку сметы. Сверки нет — `[]`.
- `model_basis` даёт `model_volume` и остаётся, когда объём подтверждён администратором любым источником.
- `model_unit_price` и `check_unit_price` — `net_total`, делённый на свой объём; объёма нет — `null`. Без `single_rate` — в ставке своей сметы,
  с ним — в нём; неверная ставка — тот же отказ, что у разбора. База НДС неизвестна — деньги `null`.
- Поля одинаковы у вида работ `area` и `volume`, у КП и у договора истории. Прежние поля ответа не изменились.
- Сверка сменилась с 1 240 на 1 300: следующий ответ несёт 1 300, его строки и новый отпечаток; `source = check` с ним сохраняет 1 300, с
  прежним — 409 `coverage_changed`, запись не создана.
- Читает любой вошедший; запись под `member` — 403.
- В разборе участника новых полей раздела нет.

**Имена**
- Заводятся этой задачей: `model_basis`, `check_basis`, `model_unit_price`, `check_unit_price`.
- Существуют, проверено `grep`-ом: имена из «Потребляет», `coverage_changed`.

**Проверка**
- ДО: `cd backend && uv run pytest -n 0 tests/unit/test_section_volume.py` — 159.
- ПОСЛЕ: `cd backend && uv run pytest -n 0 tests/unit/test_section_volume.py tests/integration/test_section_window_data.py` — ≥ 180.
- Регрессии, ДО и ПОСЛЕ — 188 (91 + 33 + 64), без правок: `cd backend && uv run pytest -n 0 tests/integration/test_section_kinds_api.py
  tests/integration/test_section_scene.py tests/integration/test_section_volume_queue.py`.

### Task 5: экраны этапа и разбора

**Files**
- Create: `frontend/src/pages/tenders/our-price/VolumeVerdictCard.tsx`, `volumeVerdictModel.ts`
- Edit: `OurPriceOfferPage.tsx`, `OurPriceRoundPage.tsx`, `ParticipantCard.tsx`, `ArticlesMatrix.tsx`, `OfferArticlesTable.tsx`,
  `OfferComposition.tsx`, `SectionKindRow.tsx` (`HistoryCell`), `SectionDetails.tsx`, `LineStateText.tsx`, `breakdownModel.ts`, `ourPriceCopy.ts`,
  `types/domain.ts`, `test/fixtures.ts`
- Test: `VolumeVerdictCard.test.tsx`, `volumeVerdictModel.test.ts`, `ParticipantCard.test.tsx`, `ArticlesMatrix.test.tsx`,
  `OurPriceOfferPage.test.tsx`, `OurPriceRoundPage.test.tsx`, `OfferComposition.test.tsx`, `breakdownModel.test.ts`

**Interfaces**
- Потребляет: поля ответов задач 1 и 3; `VerdictCard`, `AllContractsTable`, `pick`, `pctSign`, `formatCompact`, `formatWholeSigned`, `TwoBar`
  (существуют).
- Производит:

```ts
// types/domain.ts
export type PriceBasis = "area" | "volume";
export interface VolumeVerdict {
  status: "ok" | "low" | "none";
  amount: MoneyPair | null; ours: MoneyPair | null; difference: MoneyPair | null; negative: MoneyPair;
  pct: string | null; coverage_pct: string | null; single_contract_pct: string | null;
}
export interface VolumePart { /* поля §5 спеки */ }
// OurPriceLineState: + "not_by_area"; SectionHistoryView.scope: + "any"

// volumeVerdictModel.ts
export type VolumeVerdictKind = "above" | "below" | "level" | "low" | "nothing" | "no_works";
export function volumeVerdictKind(verdict: VolumeVerdict): VolumeVerdictKind
export function hasCorrections(verdict: VolumeVerdict): boolean
```

**Утверждения**
- Шесть видов вывода — свой заголовок из `ourPriceCopy.ts`: «дороже», «дешевле», «на уровне», «сравнено мало», «не с чем сравнить», «нет работ
  для сравнения». «На уровне» — при `pct`, напечатанном как 0,0, со знаком и без, и без цвета.
- «Сравнено N %» печатает строку сервера: `"49.9"` — «49,9 %», `"50.0"` — «50 %», `"0.0"` — «0 %»; ненулевая сумма при `"0.0"` — «меньше
  0,1 %». При `coverage_pct = null` — «Доля сравнённого не считается».
- `low`: разница без цвета, подпись «Отклонения отдельных частей…»; часть без `pct` — «мало», её разница в рублях есть.
- `negative < 0`: карточка называет корректировки и полную сумму КП; в «Из чего состоит КП» нет полосы и процентов, есть строка «В том числе
  корректировки со знаком минус»; рубли частей прежние. Без отрицательных блок прежний.
- Матрица и таблица статей: в каждой ячейке отклонение или причина и «сравнено N %»; `coverage_pct = null` — прочерк. Колонки вилки
  класса и фона «выше / ниже» нет, переход в разбор работает.
- «Дешевле всех» — среди КП с напечатанной ₽/м²: КП с неположительной суммой показывает прочерк и метки не получает. Без площади
  карточка участника не гаснет.
- `volume`: шкалы, ранга и «Все договоры» нет; у истории раздела нет «другой класс», подпись — «Наши договоры, медиана».
- `not_by_area` — в группе «нет аналога» со своим текстом; группы вместе дают сумму «Не с чем сравнить».
- `area`: прежние карточка, шкала, таблицы и тексты; прежние тесты проходят без правок ожиданий.
- Переключатель НДС меняет все суммы вывода, проценты — нет.

**Имена**
- Заводятся этой задачей: всё из «Производит», `VolumeVerdictCard`.
- Существуют, проверено `grep`-ом: имена из «Потребляет», `GROUP_REASONS`, `LINE_STATE_LABEL`, `SECTION_SIDE_LABEL`, `SECTION_OTHER_CLASS`.

**Проверка**
Git Bash, папка `/c/Users/<имя>/Projects/GCA_MVP/frontend`. Сначала `P=src/pages/tenders/our-price`, затем:

```bash
# ДО — 310 (31 + 29 + 142 + 69 + 12 + 27)
npx vitest run $P/ParticipantCard.test.tsx $P/ArticlesMatrix.test.tsx $P/OurPriceOfferPage.test.tsx \
  $P/OurPriceRoundPage.test.tsx $P/OfferComposition.test.tsx $P/breakdownModel.test.ts
# ПОСЛЕ — ≥ 350: те же файлы и два новых
npx vitest run $P/ParticipantCard.test.tsx $P/ArticlesMatrix.test.tsx $P/OurPriceOfferPage.test.tsx \
  $P/OurPriceRoundPage.test.tsx $P/OfferComposition.test.tsx $P/breakdownModel.test.ts \
  $P/VolumeVerdictCard.test.tsx $P/volumeVerdictModel.test.ts
# регрессии без правок, ДО и ПОСЛЕ — 90 (15 + 11 + 48 + 16)
npx vitest run $P/VerdictCard.test.tsx $P/verdictModel.test.ts $P/SectionKindRow.test.tsx $P/SectionDetails.test.tsx
```

- `npx tsc -b --noEmit`, `npm run lint`; снимки с фикстурой рядом с макетом той же ширины, обе темы и ширина телефона.

### Task 6: кнопки проверки и окно подтверждения

**Files**
- Create: `frontend/src/pages/tenders/our-price/SectionConfirmDialog.tsx`, `confirmVolumeInput.ts`
- Edit: `SectionKindRow.tsx`, `SectionKindDialog.tsx`, `OfferArticlesTable.tsx`, `ourPriceCopy.ts`, `types/domain.ts`, `services/queries.ts`,
  `services/queryKeys.ts`, `services/api/domain.ts`, `test/handlers.ts`
- Test: `SectionConfirmDialog.test.tsx`, `confirmVolumeInput.test.ts`, `SectionKindRow.test.tsx`, `SectionKindDialog.test.tsx`

**Interfaces**
- Потребляет: ответ задачи 4; `useConfirmSection`, `useSectionKindEstimates`, `useAuth`, `Dialog`, `RadioGroup`, `RecalcOverlay` (существуют).
- Производит:

```ts
// confirmVolumeInput.ts — перенос из SectionKindDialog
export function manualVolume(text: string): Decimal | null

// SectionConfirmDialog.tsx
export interface SectionConfirmDialogProps {
  kindId: number; estimateId: number; subject: SectionConfirmSubject;
  tenderId: number; roundId: number; vat: VatView; singleRate: Decimal | null;
  hints: { peersMedianVolume: Decimal | null; contractsMedian: MoneyPair | null };
  onClose: () => void;
}

// services/queries.ts
export function useSectionKindEstimates(kindId: number, tenderId: number, roundId: number, singleRate?: Decimal | null)
```

**Утверждения**
- Кнопки — по условиям §6 спеки. «Проверить объём» нет при `model_failed` и при `price_state = none`; «Указать, где цена» нет при пустом
  `unpriced`. Предупреждение остаётся во всех случаях. Нет аналогов — кнопка есть.
- `member` видит «подтверждает администратор» вместо кнопок и не видит «Изменить».
- Окно объёма: модель, сверка, своё число; строки и цены за единицу — из ответа задачи 4. Источника без числа нет. Ничего не выбрано,
  «Подтвердить» заперта. «1 300,5» уходит как `1300.5`; пустое, 0 и текст не уходят.
- **Свежий ответ**: в кэше лежит 1 240, сервер отдаёт 1 300 — до ответа выбор заперт, затем видны 1 300 и новые строки; выбор сверки шлёт
  `source = check` и отпечаток этого ответа.
- Новый ответ с другим отпечатком при открытом окне — выбор снят, текст «состав раздела изменился». Ответ с тем же отпечатком выбор не
  трогает. 409 `coverage_changed` — окно перечитано, выбор снят, повторной записи нет.
- Окно цены, доступность вариантов: у своей строки `no_total` — заперты **оба**; у вынесенной строки без цены — заперт только «Внутри
  раздела», «Не в разделе» доступен и записывается; обычная строка без цены — доступны оба. Причина запрета подписана, примечания
  участника видны.
- «Изменить» — у объёма, подтверждённого администратором, у «внутри» и у «не в разделе»; нынешний выбор отмечен.
- После записи этап, разбор, панель и окно перечитаны, прежние цифры под `RecalcOverlay`, раздел сравнён без перезагрузки. Без аналогов —
  «объём подтверждён, аналогов пока нет». Закрытие без записи перечитывает разбор, если его числа отличались от показанных в окне.
- Работает и у вида работ `area` с видами разделов. Окно «Изменить описание» ведёт себя как прежде.
- Клавиатура: выбор стрелками, Esc закрывает, фокус возвращается на кнопку.

**Имена**
- Заводятся этой задачей: `SectionConfirmDialog`, `SectionConfirmDialogProps`, `confirmVolumeInput.ts`.
- Существуют, проверено `grep`-ом: имена из «Потребляет», `manualVolume`, `SectionConfirmSubject`, `VatView`.

**Проверка**
Git Bash, папка `/c/Users/<имя>/Projects/GCA_MVP/frontend`. Сначала `P=src/pages/tenders/our-price`, затем:

```bash
# ДО — 86 (48 + 38)
npx vitest run $P/SectionKindRow.test.tsx $P/SectionKindDialog.test.tsx
# ПОСЛЕ — ≥ 120: те же файлы и два новых
npx vitest run $P/SectionKindRow.test.tsx $P/SectionKindDialog.test.tsx \
  $P/SectionConfirmDialog.test.tsx $P/confirmVolumeInput.test.ts
```

- `npx tsc -b --noEmit`, `npm run lint`; снимки окна рядом с макетом, обе темы.
- Браузерный сценарий: разбор открыт, объём сверки сменён в копии базы, окно показывает новое число, запись сохраняет его; оба запрета
  окна цены видны на своих строках.

### Task 7: документы, стенд, приёмка

**Files**
- Create: `docs/devlog/ДАТА-zero-cycle-any-class.md`
- Edit: `docs/reference/schema.md`, `docs/reference/money-axes.md`, `docs/reference/screens.md`,
  `docs/superpowers/specs/2026-12-23-article-main-volume-design.md`, `docs/product-roadmap.md`, `docs/TECH_DEBT.md`

**Interfaces**
- Потребляет: всё выше. Нового не производит.

**Утверждения**
- Документы — по §7 спеки; у четырёх мест прежней спеки стоит ссылка на новое правило.
- *Стенд* — копия `gca_dev` (`gca_zero_cycle`) со своим портом бэкенда, с миграцией 0042. В `gca_dev` не пишется ничего.
- *Миграция на копии*: `volume` у одного вида работ из всех, 11 действующих подтверждений разделов остаются действующими.
- *Воспроизведение замера* новым кодом, только чтение: 19 КП, отклонение −22…+51 %, доля 43…99 %, ниже половины ровно один КП.
  Расхождение с замером объяснено в devlog до показа пользователю.
- *Генподряд на копии*: ответы этапа и разбора до и после фичи отличаются только `tender.price_basis`.
- *Время* сборки сцены и число запросов до и после — в devlog.
- *Показ*: `admin` и `member`, обе темы, ширина телефона, все состояния макета рядом со снимками; ховер и курсор.
- Сценарий целиком на копии: предупреждение → «Проверить объём» → подтверждение → раздел сравнён → «Изменить».

**Имена**
- Заводятся этой задачей: нет.
- Существуют: документы из «Edit».

**Проверка**
- `just check-agents-index` — 18 из 18 до и после; тестов задача не заводит. Приёмка на стенде по списку выше.

## Команды проверки

- По задаче: указаны в самой задаче.
- По фиче целиком: `just ci` в GitHub Actions после каждого пуша (`gh run list`), стенд — задача 7.

## Где проверено каждое требование §8 спеки

| Проверка спеки | Задача |
|---|---|
| 1 `area` прежний | 1, 3, 5, 7 |
| 2 миграция; 3 класс; 4 источник; 5 системы | 1 |
| 6 отклонение; 7 порог и корректировки; 8 `none`; 9 один договор | 2, на экране — 5 |
| 10 НДС и ИПЦ; 11 два экрана | 3 |
| 12 данные окна | 4 |
| 13 окно | 4, 6 |
| 14 экран | 5 |
| 15 замер; 16 приёмка | 7 |
