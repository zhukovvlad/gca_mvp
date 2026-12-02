# План: «Класс — свойство объекта» (п. 12 карты)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Спека:** [`docs/superpowers/specs/2026-12-02-object-class-design.md`](../specs/2026-12-02-object-class-design.md)
**Дизайн:** [`docs/superpowers/design/2026-12-02-object-class.md`](../design/2026-12-02-object-class.md), макет — [`mockup.html`](../design/2026-12-02-object-class/mockup.html) (данные вымышленные)
**Ветка:** `feat/object-class`, черновой PR #119

**Goal:** класс хранится только у объекта: договоры и тендеры читают класс своего объекта, колонки
`contracts.rate_class_id` и `tenders.rate_class_id` удалены, все пути записи держат инвариант «у объекта
любого договора и тендера класс есть».

**Architecture:** сначала чтения переводятся на `objects.rate_class_id` при живых колонках (фабрики
держат класс договора и тендера равным классу объекта), затем команды получают замки объекта и
класса и новые отказы, затем миграция `0033` переносит классы, пересоздаёт представление и удаляет
колонки. Фронт: общий блок «Класс объекта» в формах договора и тендера, затем правка объекта, карточки
и справочник.

**Tech Stack:** FastAPI, SQLAlchemy 2.0, Alembic, PostgreSQL, pytest; React, TanStack Query, shadcn/ui на
base-ui, MSW, Vitest.

## Global Constraints

- Коды и тексты отказов — дословно спека §3.1 (таблица) и §3.7; тексты экрана — дословно §5. Фронт
  показывает текст отказа сервера как есть.
- Порядок замков везде «договор → объект → класс» (спека §3.1, таблица). `hold_rate_class` —
  `with_for_update(read=True, key_share=True)`; одно `key_share=True` — это `FOR NO KEY UPDATE`
  (`docs/pitfalls/db.md`).
- Ключи ответов не меняются: `rate_class_id`, `rate_class_title`, `rate_class: {id, title}` у договоров,
  тендеров, колонок сравнения и матрицы, «Против нашей цены» — теперь класс объекта. Исключение одно:
  `rate_class_title` уходит из строки договора карточки объекта (спека §3.6).
- Join на класс объекта — внутренний (спека §9). Каждое место, где фильтр берёт
  `ObjectModel.rate_class_id`, имеет join на `objects` в том же запросе.
- `ConfigDict(extra="forbid")` — только `ContractCreate`, `ContractUpdate`, `TenderCreate`,
  `TenderUpdate`.
- Старые миграции не правятся (`AGENTS.md` §9); текст представления — константой в `0033`.
- Репозиторий публичный: в тестах, фикстурах и снимках в гите — только вымышленные данные.
- Тестовая база: `TEST_DATABASE_URL="postgresql+psycopg://postgres@localhost:5459/gca_test"`; pytest — с
  `-n 0` (xdist на Windows падает). Стенд `gca_dev` — только чтение; обработчик очереди не возобновлять.
- Фронтовые тесты — из `C:\…` с заглавной буквой диска.
- Исполнители — Sonnet 5.5 с рассуждением; модель указывается в каждом вызове. Исполнитель гоняет только
  наборы из «Проверки» своей задачи и сверяет числа тестов до и после; полный бэкенд и `just ci`
  локально не запускаются — их гоняет GitHub Actions.
- Ускоренный режим проверок (решения пользователя 28.10 и 10.11.2026) — осознанное отступление от
  `docs/process/implementation.md`. Отдельное ревью — у задач 1, 2 и 3 (полнота перевода чтений,
  конкурентность, миграция живых данных): общий агент Opus с узким брифом — критические свойства
  задачи, по каждому риск, тест, результат; не `task-reviewer`. Задачи 4 и 5 — приёмка оркестратором:
  тесты, `tsc`, `eslint`, снимок против макета в финале. Снятия — только строки раздела «Снятия», их
  делает оркестратор лично. Итоговое ревью — Codex.

## Review Focus

1. Объект, созданный «по месту» в форме договора без класса, — форма сразу показывает выбор класса и
   «Создать договор» недоступна; созданный с классом — строка «Класс объекта: …» — задача 4.
2. Склонения предупреждения правки объекта: 1, 2, 5, 11, 21 тендер и договор («у 21 тендера», «у 11
   тендеров»); у объекта только тендеры — без «и 0 договоров» — задача 5.
3. Класс в форме объекта сменили и вернули прежний — предупреждения нет — задача 5.
4. Старый клиент: `PATCH` договора и `PATCH` тендера с `rate_class_id` — 422, данные не меняются — задача 2.
5. Миграция: бесклассовый объект только с тендерами (без договоров) одного класса получает класс;
   бесклассовый объект без договоров и тендеров остаётся без класса — задача 3.

## Структура файлов

- Задача 1 (чтения): `crud/our_price.py`, `crud/our_price_load.py`, `crud/comparison.py`,
  `crud/analytics.py`, `crud/reports.py`, `crud/dashboard.py`, `crud/object_card.py`,
  `crud/project_passport.py`, `crud/contracts.py` (ответы и фильтр), `crud/tenders.py` (ответы),
  `crud/references.py` (`_rate_class_dict`); `tests/factories.py`, `tests/comparison_fixtures.py`,
  `tests/golden/comparison_baseline.json`; тест `tests/integration/test_object_class_reads.py` (новый) и
  правка вызовов фабрик в существующих.
- Задача 2 (команды): `crud/references.py`, `crud/contracts.py`, `crud/tenders.py`,
  `crud/tender_awards.py`, `routers/contracts.py`, `routers/tenders.py`; тесты
  `tests/object_class_helpers.py`, `tests/integration/test_object_class_commands.py`,
  `tests/integration/test_object_class_race.py` (новые) и полезные нагрузки существующих.
- Задача 3 (схема): `alembic/versions/2026_12_02_0033-object_class.py` (новый), `models.py`,
  `crud/contracts.py`, `crud/tenders.py` (снятие временной записи), `tests/factories.py`; тесты
  `tests/integration/test_object_class_migration.py` (новый), `test_schema_constraints.py`,
  `test_object_first_schema.py`, `test_deviations_view.py`.
- Задача 4 (формы): `types/domain.ts`, `test/fixtures.ts`, `test/handlers.ts`,
  `components/domain/ObjectClassField.tsx` (новый), `components/contracts/ContractFormDialog.tsx`,
  `components/tenders/TenderFormDialog.tsx`.
- Задача 5 (объект, карточки, справочник): `components/objects/objectClassCopy.ts` (новый),
  `components/objects/ObjectFormDialog.tsx`, `services/queries.ts`, `pages/contracts/ContractCardPage.tsx`,
  `pages/tenders/TenderCardPage.tsx`, `pages/objects/ObjectCardPage.tsx`,
  `pages/objects/ObjectWorksSection.tsx`, `components/standards/RateClassesTab.tsx`.
- Финал (оркестратор): `AGENTS.md` (§4 и ревизия), `docs/AGENTS-revisions.md`,
  `docs/reference/schema.md`, `docs/reference/screens.md`, devlog, карта.

## Решения плана, которых нет в спеке

- **Колонки живут до задачи 3.** Задачи 1 и 2 оставляют `contracts.rate_class_id` и
  `tenders.rate_class_id` в схеме, но код их не читает; команды создания пишут туда класс объекта
  (временная строка с комментарием `# до 0033`, снимается задачей 3). Так каждая задача заканчивается
  зелёным набором.
- **Фабрики.** `ObjectFactory.rate_class = SubFactory(RateClassFactory)`. До задачи 3
  `ContractFactory.rate_class` и `TenderFactory.rate_class` — `LazyAttribute(lambda o: o.object.rate_class)`;
  задача 3 их удаляет. Вызовы `ContractFactory(rate_class=X)` / `TenderFactory(rate_class=X)`
  переписываются на `object__rate_class=X` либо общий `ObjectFactory(rate_class=X)`; объект без класса —
  `ObjectFactory(rate_class=None)`.
- **Где живут новые функции.** `lock_object`, `hold_rate_class`, `translating_class_fk` и константы кодов
  (`OBJECT_CLASS_REQUIRED`, `OBJECT_CLASS_CONFLICT`, `OBJECT_CLASS_IN_USE`, `RATE_CLASS_IN_USE`) — в
  `crud/references.py`; `crud/contracts.py` и `crud/tenders.py` импортируют оттуда (как `get_work_type`).
  Общее правило поля `object_rate_class_id` — одна функция `assign_object_class(db, obj, object_rate_class_id)`
  там же, её зовут создание договора и тендера.
- **Перевод ключа в 404.** `translating_integrity` отвечает только 409, а назначению нужен 404 «Класс
  объектов {id} не найден.» — поэтому отдельный менеджер `translating_class_fk(db, rate_class_id)`:
  `IntegrityError` с `objects_rate_class_id_fkey` → откат и `DomainError(404, …)`, чужой — пробрасывает.
  Удаление класса пользуется обычным `translating_integrity` с кортежем `(RATE_CLASS_IN_USE, текст)`.
- **Инвариант в тестах** (критерий 4) — `tests/object_class_helpers.py::orphan_class_rows(db) ->
  list[tuple[str, int]]`: пары `("contract"|"tender", id)` на объектах без класса. Зовут тесты команд
  задачи 2 после каждой команды.
- **Номера `ObjectModel` и `RateClass` в ответах** берутся тем же join-ом, что строит запрос; если у
  запроса уже есть join на объект (`_contracts_select`, `_load_columns`), второй не добавляется — алиас
  не заводится.
- **Фронт: общий блок** `ObjectClassField` для форм договора и тендера (три состояния спеки §4.1: класс
  есть, класса нет — выбор, объект не выбран — ничего). Склонения — чистая функция
  `objectClassChangeWarning(tenders: number, contracts: number): string | null` в `objectClassCopy.ts`.
- **Эталон сравнения** пересобирается штатно: `GCA_GOLDEN_WRITE=1 uv run pytest -n 0
  tests/integration/test_comparison_baseline.py`, затем прогон без переменной; коммит объясняет каждое
  изменённое поле эталона.
- **Бесклассовые объекты в тестах задачи 1.** Внутренний join прячет договор бесклассового объекта, поэтому
  в задаче 1 тесты, создающие договор или тендер на `ObjectFactory(rate_class=None)`, получают объекту
  класс — кроме тестов команд создания с отказом «у объекта нет класса»: их переписывает задача 2.

## Задачи

Числа тестов сняты 02.12.2026 на `32bb3d3` (main) сбором с кодом 0. Команды:

- бэкенд (Git Bash, из `backend/`):
  `uv run pytest --collect-only -q -n 0 <файлы> > "$TMP/collect.txt" 2>&1; code=$?; [ $code -eq 0 ] || { echo "сбор упал: $code"; exit 1; }; grep -c "::" "$TMP/collect.txt"`
- фронт (PowerShell, из `C:\…\frontend`):
  `$out = npx vitest list <путь>; $code = $LASTEXITCODE; if ($code -ne 0) { throw "vitest list: $code" }; ($out | Select-String -SimpleMatch ' > ').Count`

«Файла нет» — файл создаётся задачей, это не «собрано 0».

### Task 1: чтения класса — от объекта

**Files**
- Edit: `backend/crud/our_price.py` (`_load_head`), `backend/crud/our_price_load.py` (`load_history`),
  `backend/crud/comparison.py` (`_load_columns`, сужение `?all=1`), `backend/crud/analytics.py`
  (`_contract_requisites`, колонки матрицы, `column_scope_filters` и вызывающие, `_presence_standards_cte`),
  `backend/crud/reports.py` (`contract_row`, `scope_classes`, `_bank_header`), `backend/crud/dashboard.py`
  (`_contract_meta`, `base_counters`, удалить `ContractMoney.rate_class_id`), `backend/crud/object_card.py`
  (`_contracts`), `backend/crud/project_passport.py`, `backend/crud/contracts.py` (`_contract_row_dict`,
  `_contracts_select`, `apply_contract_filters`), `backend/crud/tenders.py` (список, карточка),
  `backend/crud/references.py` (`_rate_class_dict`), `backend/tests/factories.py`,
  `backend/tests/comparison_fixtures.py`, `backend/tests/golden/comparison_baseline.json`
- Test: `backend/tests/integration/test_object_class_reads.py` (новый); вызовы фабрик — в файлах из
  «Проверки»

**Interfaces**
- Потребляет: `ObjectModel.rate_class_id` (существует).
- Производит: сигнатуры не меняются. `apply_contract_filters(stmt, …)` и `column_scope_filters(…)`
  требуют от вызывающего join на `objects` — сказано в докстроке.

Основание утверждений: спека §3.6, §3.8, §8; критерии 8 (чтения), 9, 10 (`_presence_standards_cte`), 14.

**Утверждения**
- Сцена: объект класса A с договором и тендером; `UPDATE objects SET rate_class_id = B` прямой записью —
  после этого класс B в: строке и карточке договора, списке и карточке тендера, `_load_head` и
  `HistoryContract` сцены «Против нашей цены», колонке сравнения, колонке матрицы, строке отчёта, рейтинге
  главной, паспорте. Ни одна запись договора и тендера не менялась.
- Критерий 9: сцена «Против нашей цены» тендера построена (кэш тёплый), класс объекта сменён через
  `update_object` и `commit` — повторный запрос сцены отдаёт новый класс и «наши договоры класса» по нему.
- Критерий 10 (часть `_presence_standards_cte`): два класса, у каждого норматив работы на свой интервал
  дат; смена класса объекта меняет найденный норматив на дату сметы.
- Критерий 14: фильтры класса в списке договоров, сравнении (включая сужение `?all=1`), матрице и
  отчётах фильтруют по классу объекта; договор объекта класса A не попадает в выборку класса B. Счётчик
  «Классов» в отчёте «для банка» и на главной — число различных классов объектов (два договора одного
  объекта — один класс).
- `_rate_class_dict.contracts_count` — число договоров объектов этого класса.
- Строка договора в `GET /objects/{id}/card` без ключа `rate_class_title`.
- `comparison_fixtures.contracts_sharing_a_rate_class` строит договоры на разных объектах; эталон
  `comparison_baseline.json` меняется только в полях класса — иначе это дефект (спека §9).
- Тесты, защищавшие снимок («переклассификация объекта прошлое не меняет»; счётчик «Классов» главной по
  договорам), переворачиваются на новое правило, не удаляются.

**Проверка**
- В итерациях: `cd backend && uv run pytest -n 0 tests/integration/test_object_class_reads.py tests/integration/test_contract_filters.py tests/integration/test_comparison_facet.py tests/integration/test_comparison_baseline.py`.
  ДО: новый — файла нет; 5 + 10 + 3. ПОСЛЕ: `test_object_class_reads.py` — не меньше 12, прочие — не
  меньше прежнего, зелёные.
- Один раз в конце: `uv run pytest -n 0 tests/integration/test_comparison_api.py tests/integration/test_comparison_selection.py tests/integration/test_comparison_excel.py tests/integration/test_analytics_api.py tests/integration/test_reports_api.py tests/integration/test_dashboard_api.py tests/integration/test_contracts_api.py tests/integration/test_tenders_api.py tests/integration/test_object_card_api.py tests/integration/test_our_price_load.py tests/integration/test_our_price_offer_api.py tests/integration/test_our_price_round_api.py tests/integration/test_references_api.py tests/integration/test_deviations_view.py`
  — ДО 31 + 18 + 22 + 167 + 43 + 43 + 54 + 25 + 26 + 153 + 149 + 73 + 72 + 25 = 901; ПОСЛЕ — не
  меньше, зелёные. Затем остальные файлы с `rate_class` (список — `grep -rl rate_class tests --include="test_*.py"`,
  52 файла на `32bb3d3`), `uv run ruff check .`

- [ ] Тесты (красные) → фабрики и чтения → зелёные → эталон → коммит.

### Task 2: команды под инвариантом класса

**Files**
- Edit: `backend/crud/references.py`, `backend/crud/contracts.py`, `backend/crud/tenders.py`,
  `backend/crud/tender_awards.py`, `backend/routers/contracts.py`, `backend/routers/tenders.py`
- Test: `backend/tests/object_class_helpers.py`, `backend/tests/integration/test_object_class_commands.py`,
  `backend/tests/integration/test_object_class_race.py` (новые); полезные нагрузки `rate_class_id` →
  `object_rate_class_id` или удалить — `test_contracts_api.py`, `test_tenders_api.py`,
  `test_tender_award_api.py`, `test_tender_award_from_kp.py`, `test_references_api.py`

**Interfaces**
- Потребляет: фабрики задачи 1.
- Производит:

```python
# crud/references.py
OBJECT_CLASS_REQUIRED = "object_class_required"
OBJECT_CLASS_CONFLICT = "object_class_conflict"
OBJECT_CLASS_IN_USE = "object_class_in_use"
RATE_CLASS_IN_USE = "rate_class_in_use"
def lock_object(db: Session, object_id: int) -> ObjectModel
def hold_rate_class(db: Session, rate_class_id: int) -> RateClass
def assign_object_class(db: Session, obj: ObjectModel, object_rate_class_id: int | None) -> None
    # obj уже под lock_object; правила поля — спека §3.2; отказы object_class_required / object_class_conflict
@contextmanager
def translating_class_fk(db: Session, rate_class_id: int) -> Iterator[None]
# crud/contracts.py
def create_contract(db, *, ..., object_rate_class_id: int | None = None, work_type_id: int) -> dict
def update_contract(db, contract_id, *, ...) -> dict          # без rate_class_id
# crud/tenders.py
def create_tender(db, *, object_id, title, tender_number, notes, work_type_id: int, object_rate_class_id: int | None = None) -> dict
# tests/object_class_helpers.py
def orphan_class_rows(db: Session) -> list[tuple[str, int]]
```

- Текст переноса («Договор нельзя перенести на объект…») `update_contract` формирует сам;
  `assign_object_class` отдаёт только текст создания §3.1.
- Временная строка до задачи 3: `Contract(..., rate_class_id=obj.rate_class_id)` и
  `Tender(..., rate_class_id=obj.rate_class_id)` с комментарием `# до 0033`.

Основание утверждений: спека §3.1–§3.5, §3.7; критерии 4–8, 12, 13; Review Focus 4.

**Утверждения**
- Критерий 4: после каждой команды тестов этого файла `orphan_class_rows(db) == []`.
- Критерий 5: у бесклассового объекта создание договора с `object_rate_class_id` — объект получает класс;
  занятый номер договора (409) откатывает и класс объекта; без поля — 409 `object_class_required`;
  совпадающее поле у объекта с классом — 201; расходящееся — 409 `object_class_conflict`, данные не
  меняются; то же для тендера. `POST` договора и тендера с `rate_class_id` — 422.
- Review Focus 4: `PATCH` договора и `PATCH` тендера с `rate_class_id` — 422; договор и тендер не
  меняются.
- Критерий 7: перенос договора на бесклассовый объект — 409 `object_class_required` с текстом переноса,
  `object_id` прежний; на объект с классом — 200.
- Критерий 8: `PATCH /objects/{id}` с `rate_class_id: null` при одном тендере (без договоров) — 409
  `object_class_in_use`; при договоре — то же; без тендеров и договоров — 200; смена на другой класс —
  200.
- Критерий 12: удаление класса, заданного у объекта только с тендером, — 409 `rate_class_in_use`;
  заданного только у объекта без договоров и тендеров — 409; класса с нормативом — 409; свободного — 204.
- Критерий 13: «Завести договор» из КП без класса во входе — 201, договор показывает класс объекта.
- Создание объекта с несуществующим классом — 404 «Класс объектов {id} не найден.».
- Гонки (`test_object_class_race.py`, приём `test_work_type_race.py`: `_pause_after` по
  `after_cursor_execute`, два `threading.Event`, `_JOIN_TIMEOUT`), критерий 6:
  - две формы с разными `object_rate_class_id` у бесклассового объекта — первая 201, вторая 409
    `object_class_conflict`;
  - «стереть класс объекта» ∥ «создать договор» и ∥ «перенести договор» — не завершаются оба успехом;
    объект без класса с договором не возникает;
  - два `PATCH` одного договора на один объект — с `work_type_id` и без — в обеих очерёдностях без
    `40P01` и без 500;
  - назначение остановлено после `hold_rate_class` — удаление ждёт и отвечает `rate_class_in_use`,
    договор создан (а); удаление остановлено после `FOR UPDATE` и подсчёта — назначение отвечает 404,
    договора нет, класс объекту не записан (б); то же (а)–(б) для `update_object`;
  - (в) без гонки: подмена проверки удаления (без подсчёта) — нарушение ключа даёт `rate_class_in_use`;
    подмена `hold_rate_class` чтением без замка и удаление класса до записи — 404, договора нет;
  - назначения одного класса двум объектам: первая держит `hold_rate_class` и не коммитит, вторая
    проходит `hold_rate_class` под `SET LOCAL lock_timeout = '2s'` без ожидания.
- Прежние тесты меняются только полезными нагрузками и вызовами crud.

**Проверка**
- В итерациях: `cd backend && uv run pytest -n 0 tests/integration/test_object_class_commands.py tests/integration/test_object_class_race.py tests/integration/test_work_type_race.py`.
  ДО: два новых — файлов нет; `test_work_type_race.py` — 5. ПОСЛЕ: `test_object_class_commands.py` — не
  меньше 22, `test_object_class_race.py` — не меньше 10, `test_work_type_race.py` — 5.
- Один раз в конце: `uv run pytest -n 0 tests/integration/test_contracts_api.py tests/integration/test_tenders_api.py tests/integration/test_references_api.py tests/integration/test_tender_award_api.py tests/integration/test_tender_award_commands.py tests/integration/test_tender_award_contract_side.py tests/integration/test_tender_award_from_kp.py tests/integration/test_work_type_rules.py`
  — ДО 54 + 25 + 72 + 87 + 67 + 43 + 38 + 26 = 412 (после задачи 1 — сверить заново); ПОСЛЕ — не
  меньше, зелёные. `uv run ruff check .`

- [ ] Тесты (красные) → функции `crud/references.py` → команды → зелёные → коммит.

### Task 3: миграция `0033` и схема

**Files**
- Create: `backend/alembic/versions/2026_12_02_0033-object_class.py`,
  `backend/tests/integration/test_object_class_migration.py`
- Edit: `backend/models.py`, `backend/crud/contracts.py`, `backend/crud/tenders.py` (снять `# до 0033`),
  `backend/tests/factories.py` (убрать `rate_class` у `ContractFactory`, `TenderFactory`),
  `backend/tests/integration/test_schema_constraints.py`, `test_object_first_schema.py`,
  `test_deviations_view.py`

**Interfaces**
- Потребляет: всё задач 1–2.
- Производит: схема спеки §2. Имена ограничений сверены по `gca_orch_test` (0032):
  `contracts_rate_class_id_fkey`, `fk_tenders_rate_class_id`, `objects_rate_class_id_fkey`; индексы
  `ix_contracts_rate_class_id`, `ix_tenders_rate_class_id`.

Основание утверждений: спека §2; критерии 2, 3, 10 (представление), 11; Review Focus 5.

**Утверждения**
- Критерий 2 (`@pytest.mark.migration_roundtrip`, откат к `0032`, вставка, подъём к `0033`): объект с
  классом A и договором класса B — остаётся A, в журнале миграции строка `WARNING` с его id; бесклассовый
  объект с договорами и тендерами одного класса C — получает C; Review Focus 5 — бесклассовый объект
  только с тендерами класса D получает D, бесклассовый без договоров и тендеров — без класса;
  бесклассовый объект с договорами классов C и D — `upgrade` падает с `RuntimeError`, в тексте id и
  название объекта и оба класса; схема осталась на `0032`.
- Роундтрип `0033 → 0032 → 0033`: после отката у договоров и тендеров класс их объекта, `NOT NULL`,
  ключи и индексы с прежними именами; `alembic check` без расхождений.
- `objects_rate_class_id_fkey` — `confdeltype = 'r'`; удаление класса прямым `DELETE` при объекте с ним —
  `ForeignKeyViolation`.
- Критерий 3: колонки `v_position_deviation_inputs` и их порядок совпадают с `DECLARED_VIEW_COLUMNS`
  (`test_analytics_api.py::test_declared_view_columns_match_the_database` зелёный); `rate_class_id` строки —
  класс объекта.
- Критерий 10 (представление): смена класса объекта меняет `standard_*` строки представления на норматив
  нового класса на ту же дату.
- Критерий 11: после смены класса объекта «Договорились», свой комментарий и отправленный файл строки КП
  целы; выбранная цель и ручная ступень проходят `crud/kp_targets.py` / `crud/kp_family_rungs.py` как
  при любой смене истории (поведение — по коду этих модулей, тест фиксирует наблюдаемое).

**Проверка**
- В итерациях: `cd backend && uv run pytest -n 0 tests/integration/test_object_class_migration.py tests/integration/test_schema_constraints.py tests/integration/test_object_first_schema.py tests/integration/test_deviations_view.py`, затем `uv run alembic check` на тестовой базе.
  ДО: новый — файла нет; 130 + 16 + 25. ПОСЛЕ: `test_object_class_migration.py` — не меньше 6, прочие —
  не меньше прежнего (тесты на удалённые колонки заменяются тестами на новый ключ), зелёные.
- Один раз в конце: все 52 файла с `rate_class` плюс новые четыре файла задач 1–3 и
  `tests/integration/test_analytics_api.py`; `uv run ruff check .`; `grep -rn "Contract.rate_class\|Tender.rate_class\|contracts.rate_class_id\|tenders.rate_class_id" backend --include="*.py"`
  — пусто вне `alembic/versions`.

- [ ] Тест миграции (красный) → миграция и модели → зелёные → коммит.

### Task 4: формы договора и тендера

**Files**
- Create: `frontend/src/components/domain/ObjectClassField.tsx`
- Edit: `frontend/src/types/domain.ts` (`ContractInput`, `TenderInput`, `ContractFromAwardInput`,
  `ObjectCardContract`), `frontend/src/test/fixtures.ts`, `frontend/src/test/handlers.ts`,
  `frontend/src/components/contracts/ContractFormDialog.tsx`,
  `frontend/src/components/tenders/TenderFormDialog.tsx`
- Test: `ContractFormDialog.test.tsx`, `TenderFormDialog.test.tsx`

**Interfaces**
- Производит:

```ts
// types/domain.ts
ContractInput: без rate_class_id; object_rate_class_id?: number
TenderInput:   без rate_class_id; object_rate_class_id?: number
ObjectCardContract: без rate_class_title
// components/domain/ObjectClassField.tsx
export function ObjectClassField(props: {
  objectId: number | null
  value: number | null                 // выбранный класс для бесклассового объекта
  onChange: (id: number | null) => void
  subject: "договор" | "тендер"        // текст «иначе договор не создать» / «иначе тендер не создать»
}): JSX.Element | null
export function useObjectClassReady(objectId: number | null, value: number | null): boolean
```

Основание утверждений: спека §4.1, §4.2, §4.5, §5; критерий 15 (формы); Review Focus 1.

**Утверждения**
- Объект с классом: под объектом «Класс объекта: {title}» и «меняется в карточке объекта»; поля выбора
  класса нет; `POST` без `rate_class_id` и без `object_rate_class_id`.
- Объект без класса: выбор класса с пометкой «сохранится у объекта»; пока не выбран — «Создать договор»
  недоступна и под полем «У объекта класса нет. Выберите его, иначе договор не создать»; выбранный уходит
  `object_rate_class_id`. Для тендера — «…иначе тендер не создать».
- Review Focus 1: объект создан по месту без класса — сразу состояние «класса нет»; с классом — строка
  только для чтения.
- Правка договора: выбран объект без класса — «У объекта «{title}» не задан класс — договор на него не
  перенести», «Сохранить» недоступна; `PATCH` никогда не несёт класса.
- Из КП победителя: «Класс объекта: {title}» без «· класс объекта на дату создания договора».
- Отказ сервера `object_class_conflict` показывается текстом сервера, форма перечитывает объект (запрос
  объекта повторён).
- Форма нового класса — «Новый класс объектов. По нему сравниваются нормативы; класс задаётся объекту».

**Проверка**
- `cd frontend && npx vitest run src/components/contracts/ContractFormDialog.test.tsx src/components/tenders/TenderFormDialog.test.tsx`, `npx tsc -b`, `npx eslint src`.
- ДО: 57 + 10. ПОСЛЕ: `ContractFormDialog.test.tsx` — не меньше 62, `TenderFormDialog.test.tsx` — не
  меньше 13; прежние, не защищавшие поле класса, зелёные без правок.

- [ ] Тесты (красные) → `ObjectClassField` → формы → зелёные → коммит.

### Task 5: правка объекта, карточки, справочник

**Files**
- Create: `frontend/src/components/objects/objectClassCopy.ts` и `objectClassCopy.test.ts`
- Edit: `frontend/src/components/objects/ObjectFormDialog.tsx`, `frontend/src/services/queries.ts`
  (мутация объекта), `frontend/src/pages/contracts/ContractCardPage.tsx`,
  `frontend/src/pages/tenders/TenderCardPage.tsx`, `frontend/src/pages/objects/ObjectCardPage.tsx`,
  `frontend/src/pages/objects/ObjectWorksSection.tsx`, `frontend/src/components/standards/RateClassesTab.tsx`
- Test: `ObjectFormDialog.test.tsx`, `ContractCardPage.test.tsx`, `TenderCardPage.test.tsx`,
  `src/pages/objects`, `src/components/standards`, `services/queries.test.tsx`

**Interfaces**
- Потребляет: типы задачи 4.
- Производит: `objectClassChangeWarning(tenders: number, contracts: number): string | null` — `null`,
  если оба ноль.

Основание утверждений: спека §4.3, §4.4, §5; критерий 15; Review Focus 2, 3.

**Утверждения**
- `objectClassChangeWarning`: (1, 2) → «Класс сменится у 1 тендера и 2 договоров объекта — их сравнения
  пересчитаются по новому классу»; (2, 0) → «…у 2 тендеров объекта…»; (0, 1) → «…у 1 договора
  объекта…»; Review Focus 2 — 5, 11, 21 («у 21 тендера», «у 11 тендеров», «у 5 тендеров»); (0, 0) → `null`.
- Правка объекта с тендерами или договорами: смена класса — предупреждение (тон `warning`); Review Focus
  3 — смена и возврат прежнего класса — предупреждения нет; очистить класс нельзя, под полем «Убрать класс
  нельзя: у объекта есть тендеры и договоры. Класс можно только сменить».
- После правки со сменой класса — `queryClient.invalidateQueries()` без ключа (тест на шпион); без смены
  класса — прежняя инвалидация.
- Карточки договора и тендера: поле «Класс объекта» — ссылка на `/objects/{object_id}`, без бейджа.
- Карточка объекта: подписи «Договор хранит класс на момент своего создания» нет; строка договора без
  класса.
- «Классы объектов»: подсказка «Класс задаётся объекту»; отказ удаления — текст сервера
  `rate_class_in_use`; строки про «значение по умолчанию» нет.

**Проверка**
- `cd frontend && npx vitest run src/components/objects src/pages/contracts/ContractCardPage.test.tsx src/pages/tenders/TenderCardPage.test.tsx src/pages/objects src/components/standards src/services/queries.test.tsx`, `npx tsc -b`, `npx eslint src`.
- ДО: `ObjectFormDialog.test.tsx` — 22, `objectClassCopy.test.ts` — файла нет,
  `ContractCardPage.test.tsx` — 54 (55 после слияния PR #120), `TenderCardPage.test.tsx` — 41,
  `src/pages/objects` — 54, `src/components/standards` — 27, `queries.test.tsx` — 29. ПОСЛЕ:
  `objectClassCopy.test.ts` — не меньше 7, `ObjectFormDialog.test.tsx` — не меньше 26, прочие — не меньше
  прежнего, зелёные.

- [ ] Тесты (красные) → реализация → зелёные → коммит.

## Снятия (оркестратор, копия дерева)

Каждое снятие обязано уронить названный тест; прочие утверждения проверяются своими тестами.

| Снятие | Падает |
|---|---|
| `create_contract` берёт объект `db.get` вместо `lock_object` | задача 2, две формы с разными классами |
| `update_contract` берёт замок договора только при `work_type_id` | задача 2, пара `PATCH` с видом и без |
| `hold_rate_class` без `FOR KEY SHARE` (простое чтение) | задача 2, гонка (а) |
| `hold_rate_class` — `with_for_update(key_share=True)` без `read=True` | задача 2, два назначения одного класса |
| `delete_rate_class` без `FOR UPDATE` строки класса | задача 2, гонка (б) |
| `objects_rate_class_id_fkey` убран из перевода удаления | задача 2, (в) |
| `update_object` без проверки `object_class_in_use` | задача 2, критерий 8 |
| `apply_contract_filters` снова по `Contract.rate_class_id` (до задачи 3) | задача 1, критерий 14 |
| миграция без шага 2 (проверки расхождений) | задача 3, отказ на двух классах |

## Финал (оркестратор)

- Критерий 1: копия `gca_dev` (`pg_dump` в отдельную базу, стенд только читается) → `alembic upgrade
  0033`: при объекте Б без класса — отказ с его названием, схема на `0032`; классу объекта Б в копии
  задаётся класс → подъём проходит; объекты В и Г — «Жилые - бизнес»; объект А — «Офисы - Prime», строка
  `WARNING` называет расхождение; роундтрип `0032 ↔ 0033`; `alembic check` чист. Выкатка на стенд —
  только после того, как пользователь задаст класс объекту Б.
- Документация по спеке §6: `AGENTS.md` §4 и новая ревизия в шапке, `docs/AGENTS-revisions.md`,
  `docs/reference/schema.md`, `docs/reference/screens.md`. Страж — `cd backend && uv run python
  scripts/check_agents_index.py`, 18 из 18.
- Критерий 16 после выкатки: снимки (Playwright через системный Chrome, обе темы) — форма договора в
  двух состояниях, правка объекта с предупреждением, карточки договора, тендера, объекта — против макета;
  снимки вне гита.
- Devlog `docs/devlog/2026-12-02-object-class.md`; карта — п. 12 и Б4; долги — `docs/TECH_DEBT.md`.

## Команды проверки

- По задаче: в самой задаче.
- По фиче целиком: `just ci` в GitHub Actions; миграция на копии стенда и снимки — в финале.
