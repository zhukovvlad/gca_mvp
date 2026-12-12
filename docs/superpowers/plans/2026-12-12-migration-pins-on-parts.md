# План: закрепление миграцией на частях делений (долг 86)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Спека:** [`docs/superpowers/specs/2026-12-12-migration-pins-on-parts-design.md`](../specs/2026-12-12-migration-pins-on-parts-design.md), редакция 4 (гейт 2 одобрен 12.12.2026 на редакции 3)
**Дизайн:** [`docs/superpowers/design/2026-12-12-migration-pins-on-parts.md`](../design/2026-12-12-migration-pins-on-parts.md), редакция 4
**Ветка:** `fix/migration-pins-on-parts` от `main` (`25c010e`), черновой PR #136
**Гейт 3 одобрен пользователем 12.12.2026** после ревью Codex редакции 3 (замечаний нет).

**Редакция 3, 12.12.2026** — по ревью Codex редакции 2: локального `just ci` перед пушем нет — это
отступление от `AGENTS.md` §9.3 по решению пользователя 07.10.2026 (расширено 11.10 и 13.10.2026);
оно названо в Global Constraints, его замена — четыре workflow на финальном коммите; критерий 4 спеки
§6 приведён к тому же (спека, редакция 4).

**Редакция 2, 12.12.2026** — по ревью Codex редакции 1:

- `Selection.refused` несёт причину для **каждой** части действующей записи, кроме снимаемых, включая
  `not_migration`; сводка миграции считает отказы 2–6 только среди частей с закреплением `migration`
  (решение плана 5); в снятиях есть условие 1 (задача 1);
- ветки условия 5 — отдельными случаями чистой функции: каждый источник назначения, нет текущего
  события, нет ссылки на подсказку, ссылка на отсутствующую подсказку, решения кроме `accepted`/
  `accepted_pending`, перечень скриптов — точное совпадение и промах по каждому из четырёх полей
  (задача 1);
- проверка фичи целиком — не «`just ci` в Actions», а названные workflow на финальном коммите:
  `backend-tests`, `backend-slow` (сам запускается от `backend/alembic/**`), `docs-guard` и
  `frontend-tests` ручным запуском (финал, «Команды проверки»).

**Редакция 1, 12.12.2026.**

**Goal:** миграция `0040` снимает закрепление `migration` у частей делений, унаследовавших
незакрепляемое назначение (33 части на `gca_dev`), а разовый разбор печатает корни шага 1, которым
задание не ставится.

**Architecture:** `0040` — только данные: блокировки четырёх таблиц, чтение строк, отбор чистой
функцией, обнуление закреплений и события без автора. `services/split_backfill.py` копит корни шага 1
с причиной в отдельный список отчёта, `cli.py` его печатает; `_apply` не меняется.

**Tech Stack:** Alembic, SQLAlchemy 2.0, PostgreSQL 16, pytest, click.

## Global Constraints

- Код автоделения не меняется ни символом: `_part_decided_by_hand`, `_applicable_scope`,
  `split_locks`, `_inherit_family` (спека §1). Правило волн, «Открепить», журналы, схема, фронт — тоже.
- Миграция не импортирует код приложения; старые миграции не правятся; перечень скриптов — тот же
  файл `alembic/data/0036_script_assignments.csv`, совпадение по четырём полям (спека §2.2).
- Литералы — дословно: причина `'migration'`; решения `accepted`, `accepted_pending`; событие
  `context_family_pinned` с `payload` из четырёх ключей `pinned`, `reason`, `family_id`, `action_id`
  (спека §2.3); `LOCK TABLE catalog_contexts, catalog_auto_actions, semantic_events,
  family_suggestions IN EXCLUSIVE MODE NOWAIT` — первым действием `upgrade` (спека §2.3).
- `_apply` разбора `skipped` не читает: подсказки и задания с `--apply` те же, что до правки
  (спека §3).
- `gca_dev` — только чтение до выкатки; чужие задания очереди (M2, M3, `privacy_hold`) не трогаются;
  захват — `manual_relay`, `resume_worker` и «Возобновить» не трогаются. Репетиция — на копии.
- **Миграции и DDL — только с явной целью и проверкой цели до команды.** `backend/.env` указывает на
  `gca_dev`. Каждая команда alembic задаёт адрес явно и сначала проверяет имя базы:

  ```bash
  cd backend && export DATABASE_URL="postgresql+psycopg://postgres@localhost:5459/<база>" \
    && uv run python -c "import os, sqlalchemy as sa; n = sa.create_engine(os.environ['DATABASE_URL']).connect().execute(sa.text('select current_database()')).scalar(); assert n == '<база>', n; print('цель', n)" \
    && uv run alembic <команда>
  ```

  `<база>` — `gca_test` в задачах, свежая копия в репетиции; `gca_dev` — только при выкатке, по слову
  пользователя.
- Тестовая база: `TEST_DATABASE_URL="postgresql+psycopg://postgres@localhost:5459/gca_test"`, pytest с
  `-n 0`.
- Репозиторий публичный: в тестах — вымышленные наименования, без объектов, подрядчиков и цен.
- Исполнители — Sonnet 5.5 с рассуждением, модель указывается в каждом вызове. Исполнитель гоняет
  только наборы из «Проверки» своей задачи и ruff.
- **Без локального `just ci` перед пушем** — отступление от `AGENTS.md` §9.3 по решению пользователя
  07.10.2026 (фича 3а; расширено 11.10 на финальный пуш фичи и 13.10 на исполнителя): локальный
  `just ci` идёт 15–30 минут на общей машине. Перед каждым пушем — наборы «Проверки» задач, которых
  коснулся коммит, ruff по тронутым файлам и страж документации (`just check-agents-index`). Полный
  набор — четыре workflow на финальном коммите («Команды проверки»); красное чинится следующим
  коммитом. Отступление называется в devlog.
- Проверки по риску (решения пользователя 28.10 и 10.11.2026; отступление от
  `docs/process/implementation.md` осознанное): ревью общим агентом Opus с узким брифом, не больше 7
  снятий, — у задачи 1 (запись данных и конкурентность). Задача 2 — приёмка оркестратором: тесты,
  печать на копии. Итоговое ревью — Codex.

## Структура файлов

- Create: `backend/alembic/versions/2026_12_12_0040-migration_pins_on_parts.py`
- Create: `backend/tests/integration/test_migration_pins_on_parts.py`
- Edit: `backend/services/split_backfill.py`, `backend/cli.py`
- Edit (тесты): `backend/tests/integration/test_split_sections_backfill.py`
- Edit (финал): `docs/TECH_DEBT.md`, `docs/reference/schema.md`; Create: `docs/devlog/2026-12-12-migration-pins-on-parts.md`

## Решения плана, которых нет в спеке

1. **Две задачи и финал.** Миграция с тестами — задача 1, печать разбора с тестами и связкой §4.2 —
   задача 2; репетиция, документация и devlog — финал оркестратора. Задачи независимы, порядок любой;
   идут 1 → 2.
2. **Связка §4.2 — в задаче 2**, а не 1: она проверяет разбор на сессионной тестовой базе, закрепление
   сеется и снимается тем же `UPDATE`, что в спеке §2.3, без вызова миграции.
3. **Сцены миграции — одной базой и одним `upgrade`.** Тесты с `migration_roundtrip` стоят минуты
   каждый, поэтому сцены 1–11 спеки §4.1 сеются в одну scratch-базу в схеме `0039`, затем один
   `upgrade` и проверка каждой сцены (как `TestMigrationData` в `test_reask_migration.py`). Отдельные
   тесты с маркером — параллельный писатель и пустая база вверх-вниз с `downgrade` после сцены 1. Итого
   с маркером — 3 теста.
4. **Отбор — функция `select_parts` модуля миграции** над датаклассами строк; тест грузит модуль по
   пути (`_load` из `test_simplify_schema.py`) и гоняет её без базы, параметризованными случаями.
5. **Коды отказа** — `not_migration`, `own_event`, `family`, `family_at`, `source_pinned`,
   `archived` по условиям 1–6 спеки §2.2, первый ложный. `select_parts` возвращает код для каждой
   части действующей записи, которая не снимается, — включая `not_migration`. Строка `WARNING`
   миграции (спека §2.4) берёт части с закреплением `migration` (снятые плюс отказы с кодом не
   `not_migration`) и считает отказы по кодам 2–6; `not_migration` в сводку не входит.
6. **Порядок в `upgrade`:** блокировки → чтение → отбор → `UPDATE … RETURNING` → события по
   возвращённым строкам → строка `WARNING`.

## Задачи

### Task 1: миграция `0040` — отбор, снятие закреплений, события

**Files**
- Create: `backend/alembic/versions/2026_12_12_0040-migration_pins_on_parts.py`
- Test: `backend/tests/integration/test_migration_pins_on_parts.py`

**Interfaces**
- Потребляет: `alembic/data/0036_script_assignments.csv` (существует); `_scratch_alembic`
  (`tests/integration/test_work_variants_schema.py`, существует); `_load`
  (`tests/integration/test_simplify_schema.py`, существует); `LIST_ROWS`
  (`tests/integration/test_reask_migration.py`, существует).
- Производит:

```python
revision = "0040"
down_revision = "0039"

LOCK_TABLES: tuple[str, ...]  # четыре таблицы спеки §2.3, в этом порядке

@dataclass(frozen=True)
class Context:
    id: int
    work_family_id: int | None
    family_source: str | None
    family_at: datetime | None
    family_pin_reason: str | None
    archived: bool

@dataclass(frozen=True)
class Assignment:
    event_id: int
    day: str            # date(created_at), ISO
    to_family_id: int | None
    source: str | None
    suggestion_id: int | None

@dataclass(frozen=True)
class Rows:
    splits: tuple[tuple[int, tuple[int, ...]], ...]  # (context_id записи, части без первой группы)
    contexts: Mapping[int, Context]
    assignments: Mapping[int, tuple[Assignment, ...]]  # по контексту, по возрастанию event_id
    decisions: Mapping[int, str | None]                # suggestion_id -> decision

@dataclass(frozen=True)
class Selection:
    unpin: tuple[int, ...]           # по возрастанию
    refused: Mapping[int, str]       # каждая не снятая часть действующей записи -> код отказа

def select_parts(rows: Rows, scripts: set[tuple[int, int, str, int]]) -> Selection
def upgrade() -> None
def downgrade() -> None
```

**Утверждения**
- Сцена «Принять»: часть действующей записи, закрепление `migration`, своих событий нет, семья,
  происхождение и `family_at` как у корня, текущее событие корня — подсказка с решением `accepted` →
  после `upgrade` все четыре поля закрепления части пусты; у части ровно одно новое событие
  `context_family_pinned` с `actor_id IS NULL` и `payload = {"pinned": false, "reason": "migration",
  "family_id": <семья>, "action_id": null}`; у корня ни одно поле и ни одно событие не изменились.
- Снимается и при `accepted_pending`, при `auto_suggestion` у корня, при ручном назначении корня,
  совпавшем со строкой перечня по четырём полям; вложенное деление (R → P → Q, у P и Q своих событий
  нет) — сняты обе части.
- Остаётся закреплённой, без нового события, при ровно одном отличии от сцены «Принять»: у части своё
  событие назначения; другая семья; другое происхождение; корень назначен вручную не по перечню и
  откреплён; корень переназначен после деления (новое событие и новый `family_at`, семья та же);
  часть в архиве; закрепление `button`; запись отменена (`undone_at`); последнее событие корня ведёт
  на другую семью; во вложенном делении R назначен вручную — остаются обе.
- `select_parts` без базы: на каждый из шести кодов отказа есть случай, в котором ложно ровно одно
  условие и `refused[часть]` равен этому коду (для `not_migration` — закрепление `button`); пустой
  `family_at` у части — `family_at`; цикл в родителях не зацикливает обход и даёт ответ.
- `select_parts`, условие 5 — по случаю на ветку, остальные условия истинны. Снимается: текущее
  назначение источника `auto_suggestion`; `suggestion` с решением `accepted`; с `accepted_pending`;
  `manual`, совпавший с перечнем по всем четырём полям. `source_pinned`: `suggestion` с решением
  `family_created`; с `rejected`; с `other_family`; с пустым решением; `suggestion` без
  `suggestion_id` в событии; `suggestion_id`, которого нет среди решений; `manual` вне перечня;
  `manual`, отличающийся от строки перечня ровно одним полем — `event_id`, `context_id`, датой,
  семьёй (четыре случая); у источника нет событий назначения; последнее событие ведёт на другую
  семью; последнее событие с другим `source`.
- Параллельный писатель: второе соединение держит открытую транзакцию с `SELECT … FOR UPDATE` на
  строке корня сцены «Принять» → `upgrade` до `0040` падает ошибкой блокировки, у части закрепление
  прежнее, событий нет, `alembic_version` — `0039`; после отката второго соединения повторный
  `upgrade` снимает закрепление.
- Пустая база проходит `upgrade` до `0040` и `downgrade` до `0039`; `downgrade` после сцены «Принять»
  проходит, часть остаётся откреплённой.
- Модуль миграции не содержит `import models`, `from models`, `from services`, `from crud`,
  `import services`.

**Имена**
- Заводятся этой задачей: `LOCK_TABLES`, `Context`, `Assignment`, `Rows`, `Selection`,
  `select_parts`; модуль `2026_12_12_0040-migration_pins_on_parts.py`; тестовый модуль
  `test_migration_pins_on_parts.py`.
- Существуют, проверено `grep`-ом: `_scratch_alembic`, `_load`, `LIST_ROWS`,
  `CK_CONTEXT_FAMILY_PIN`, `CK_CONTEXT_FAMILY_PROVENANCE`.

**Проверка**
- `cd backend && TEST_DATABASE_URL=… uv run pytest -n 0 tests/integration/test_migration_pins_on_parts.py`
  — зелёная. ДО: файла нет, 0 тестов. ПОСЛЕ: не меньше 5 тестовых функций, из них 3 с маркером
  `migration_roundtrip`; параметризованные случаи `select_parts` — не меньше 26 (шесть кодов отказа,
  пустой `family_at`, цикл, 18 веток условия 5).
- `cd backend && uv run ruff check alembic/versions tests/integration/test_migration_pins_on_parts.py`.

**Ревью (Opus, не больше 7 снятий, прогон только нового файла).** По одному снятию: условия 1–6 спеки
§2.2 в `select_parts` (для условия 5 — сверка перечня только по `event_id`: краснеют промахи по
другим полям); блокировка таблиц (тест параллельного писателя краснеет). Обход источника выше родителя
стережёт вложенная сцена — без отдельного снятия.

### Task 2: печать разбора — корни шага 1 без задания

**Files**
- Edit: `backend/services/split_backfill.py`, `backend/cli.py`
- Test: `backend/tests/integration/test_split_sections_backfill.py`

**Interfaces**
- Потребляет: `NOT_APPLICABLE`, `JOB_EXISTS`, `SplitSectionsReport`, `_Plan`, `_plan`, `_apply`,
  `split_sections` (существуют); `_parts_scene`, `_glue_scene`, `_run`, `_invoke_cli`
  (`test_split_sections_backfill.py`, существуют).
- Производит:

```python
@dataclass(frozen=True)
class SplitSectionsSkipped:
    root_id: int
    title: str
    family_title: str
    reason: str  # NOT_APPLICABLE | JOB_EXISTS

@dataclass(frozen=True)
class SplitSectionsReport:
    roots: tuple[SplitSectionsRoot, ...]
    queued: int
    hint_only: tuple[SplitSectionsHint, ...] = ()
    skipped: tuple[SplitSectionsSkipped, ...] = ()

# _Plan получает поле skipped: list[SplitSectionsSkipped]
```

Печать `catalog-split-sections`: после корней шага `parts` — `step parts skipped=<N>`, затем по
строке `  root=<id> title=<…> family=<…> job=no reason=<причина>`.

**Утверждения**
- Часть родословной «к делению», корень с пометкой «автоделение не трогает» → корень в `skipped` с
  `not_applicable` ровно один раз, в `roots` и `hint_only` его нет.
- Корень шага 1, у которого задание нынешнего ключа выполнено → в `skipped` с `job_exists`.
- Связка (спека §4.2): у части родословной закрепление `migration`, у корня закрепления нет, семья
  та же → корня нет в `roots`, он в `skipped` с `not_applicable`; после обнуления четырёх полей
  закрепления части тем же `UPDATE`, что спека §2.3, — корень в `roots` с группами плана, `skipped`
  пуст.
- `apply=True` при данных первого утверждения: подсказки контекстов и задания очереди — те же, что
  при отчёте без поля `skipped` (сравнение с записями до правки: задания корню нет, подсказок не
  прибавилось).
- Смешанная сцена: корень отклонён шагом 1 (в `skipped`) и сам — склейка шага 2 (в `hint_only`); с
  `apply=True` у корня подсказка `'path_suspect'`, задания корню нет.
- `cli` без `--apply` печатает `step parts skipped=1` и строку корня с `reason=not_applicable`;
  прежние строки печати не изменились.

**Имена**
- Заводятся этой задачей: `SplitSectionsSkipped`, поле `SplitSectionsReport.skipped`, поле
  `_Plan.skipped`.
- Существуют, проверено `grep`-ом: `NOT_APPLICABLE`, `JOB_EXISTS`, `SplitSectionsReport`, `_Plan`,
  `_plan`, `_apply`, `split_sections`, `_parts_scene`, `_glue_scene`, `_run`, `_invoke_cli`.

**Проверка**
- `cd backend && TEST_DATABASE_URL=… uv run pytest -n 0 tests/integration/test_split_sections_backfill.py`
  — зелёная. ДО: 24 теста. ПОСЛЕ: не меньше 30.
- `cd backend && uv run ruff check services/split_backfill.py cli.py tests/integration/test_split_sections_backfill.py`.

**Приёмка оркестратором:** тесты, печать `catalog-split-sections --unit M3` и `--unit M2` без `--apply`
на копии `gca_dev_d86` — до снятия закреплений `skipped` м³ 2, м² 8 (спека §3).

## Финал (оркестратор)

1. **Репетиция на свежей копии `gca_dev`** (спека §6, критерий 3): `alembic upgrade head` → `0040`,
   строка `WARNING` — снято 33, отказов нет; номера снятых частей — список `rehearse.py` дизайна;
   `catalog-split-sections` без `--apply`: м³ 2 корня / 9 групп, `skipped=0`; м² 22 / 46, `skipped=0`;
   `downgrade` до `0039` и снова вверх — второй `upgrade` снимает 0. На копии — проверка, что
   при живом писателе миграция падает без записи (открытая транзакция с `FOR UPDATE` в `psql`).
2. **Документация** (спека §5): `TECH_DEBT.md` №86 — пункт зачёркнут со ссылкой на devlog;
   `docs/reference/schema.md` — абзац «Миграция» у закрепления дополнен `0040`; devlog.
3. Проверки на финальном коммите — см. «Команды проверки»; затем PR из черновика — по слову
   пользователя.

## Команды проверки

- По задаче: указаны в самой задаче.
- По фиче целиком — эквивалент `just ci` (ruff, pytest, eslint, tsc, vitest) на финальном коммите,
  зелёные все четыре workflow:
  - `backend-tests` — ruff и pytest без `migration_roundtrip` и `review_tooling` (сам, от `backend/**`);
  - `backend-slow` — `migration_roundtrip` и `review_tooling`, сюда входят три теста задачи 1 (сам, от
    `backend/alembic/**`; иначе `gh workflow run backend-slow.yml --ref fix/migration-pins-on-parts`);
  - `docs-guard` — страж документации (сам, от `docs/**`);
  - `frontend-tests` — eslint, tsc, vitest: фронт фича не трогает, поэтому сам не запустится —
    ручной запуск `gh workflow run frontend-tests.yml --ref fix/migration-pins-on-parts`.
  Номера прогонов и их итог — в devlog.
- Репетиция на копии (финал, п. 1).
