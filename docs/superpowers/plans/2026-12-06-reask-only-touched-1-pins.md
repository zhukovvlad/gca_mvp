# План 1 из 2: «Пересмотр семей» — закрепление и разбор ответа

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Спека:** [`docs/superpowers/specs/2026-12-04-reask-only-touched-design.md`](../specs/2026-12-04-reask-only-touched-design.md)
**Дизайн:** [`docs/superpowers/design/2026-12-04-reask-only-touched.md`](../design/2026-12-04-reask-only-touched.md), макет — `mockup.html` в папке дизайна
**Ветка:** `feat/reask-only-touched`, черновой PR #127

**Goal:** закреплённое назначение семьи и запреты; ответ ИИ разбирается при чтении (очередь, отбор
«ИИ сомневается» или только сводка), решения человека принимают ответ на прежний список семей;
автоназначение и автосмена пишутся в «Журнал ИИ» с отменой и «Вернуть автоматику».

**Architecture:** миграция `0036` добавляет закрепление, запреты, неизменяемые поля подсказки и виды
журнала, затем закрепляет исторические назначения. В `services/family_change.py` появляются
`answer_state`, новая сигнатура `rule_outcome` и `disposition`; очереди фильтруются по `disposition`.
Закрепление ставит `pin_for` там, где семья становится текущей. Журнал получает два вида с отменой.
Волн в этом плане нет: перезапрос остаётся прежним (баннер «список семей изменён» и кнопка единицы),
волны — план 2.

**Tech Stack:** FastAPI, SQLAlchemy 2.0, Alembic, PostgreSQL, pytest; React, TanStack Query,
shadcn/ui, MSW, Vitest.

**Разбиение на два плана** (решение пользователя 06.12.2026). План 1 — спека §2.1, §2.2, часть §2.4
(виды журнала, столбцы подсказки), §3, §4, §5, §7, часть §8, §9. План 2 — §2.3, остаток §2.4
(`wave_id`, `wave_generation`, волна попытки, источник `wave`), §6, остаток §8 и §3 (уход
`stale_units`, `config_stale` только по `config`).

## Global Constraints

- Решение человека сильнее автоматики (`AGENTS.md`, инвариант): правило публикации не меняет
  закреплённое назначение и не назначает запрещённую семью (спека §4.1, §5.4).
- Пороги не меняются: `SEMANTIC_AUTO_ACCEPT_THRESHOLD` / `SEMANTIC_SYSTEM_AUTO_ACCEPT_THRESHOLD`
  читаются как сейчас; `threshold is None` — «ниже порога» (спека §4.2).
- Тело запроса, четыре отпечатка задания и захват не меняются (спека §1).
- Замки — как у смены семьи: `acquire_family_locks`; новые операции блокировок по-своему не
  берут.
- Миграция не импортирует код приложения; старые миграции не правятся. Откат `0036` отказывает,
  если в журнале есть записи `family_assigned` / `family_changed` (спека §2.4).
- Репозиторий публичный: в тестах и фикстурах — вымышленные данные. Перечень скриптов
  (`0036_script_assignments.csv`) содержит только номера (`event_id, context_id, date, family_id`),
  без названий.
- Тестовая база: `TEST_DATABASE_URL="postgresql+psycopg://postgres@localhost:5459/gca_test"`,
  pytest с `-n 0`. Стенд `gca_dev` — только чтение до мержа; обработчик очереди не возобновлять.
- Фронтовые тесты — из `C:\…` с заглавной буквой диска.
- Исполнители — Sonnet 5.5 с рассуждением, модель указывается в каждом вызове. Исполнитель гоняет
  только наборы из «Проверки» своей задачи; полный бэкенд и `just ci` гоняет GitHub Actions.
- Проверки по риску (решения пользователя 28.10 и 10.11.2026). Отдельное ревью общим агентом Opus с
  узким брифом — у задач 1–4: миграция живых данных, правило ИИ, конкурентность, отмена. Задача 5 —
  приёмка оркестратором: тесты, `tsc`, `eslint`, снимок стенда рядом с макетом в обеих темах.
  Итоговое ревью — Codex.

## Review Focus

1. Контекст без семьи и ответ «нужна новая семья» — `no_family` в «Новой», не `confirm`
   (`None == None`) — задача 2.
2. Уверенный ответ запрещённой семьей у контекста **без** семьи — `no_family` в «Семье из списка» с
   пометкой запрета, не потерян внутренним соединением `_change_queue` — задача 2.
3. Ответ опубликован, применение не состоялось (сбой между транзакциями): `auto` не остаётся
   скрытым навсегда — проход по кругу применяет его — задача 2.
4. Значения B пришли после закрепления, запрета B или правки справочника: семья, вариант и значения
   A побайтно прежние, ложных событий нет — задача 3.
5. «Вернуть автоматику» у старой отмены не снимает закрепление и запрет той же семьи, поставленные
   позже другой отменой — задача 4.

## Структура файлов

- Задача 1 (схема и миграция): `backend/models.py`,
  `backend/alembic/versions/2026_12_06_0036-family_pins.py` (новый),
  `backend/alembic/data/0036_script_assignments.csv` (новый, копия из папки дизайна); тесты
  `backend/tests/integration/test_reask_schema.py`, `backend/tests/integration/test_reask_migration.py`.
- Задача 2 (состояние и разбор ответа): `backend/services/family_change.py`,
  `backend/services/semantic_worker.py`, `backend/crud/semantic_queue.py`,
  `backend/services/semantic_decisions.py`; тест `backend/tests/integration/test_reask_disposition.py`.
- Задача 3 (закрепление и запреты): `backend/services/family_pins.py` (новый),
  `backend/services/work_families.py`, `backend/services/work_variants.py`,
  `backend/services/auto_split.py`, `backend/routers/semantic.py`, `backend/crud/semantic.py`; тест
  `backend/tests/integration/test_reask_pins.py`.
- Задача 4 (журнал): `backend/services/family_change.py` (`_apply_outcome`), `backend/crud/ai_journal.py`,
  `backend/routers/semantic.py`; тест `backend/tests/integration/test_reask_journal.py`.
- Задача 5 (фронт): `frontend/src/types/domain.ts`, `frontend/src/services/queries.ts`,
  `frontend/src/test/fixtures.ts`, `frontend/src/test/handlers.ts`,
  `frontend/src/pages/families/{SuggestionGroups,SuggestionsTab,ContextCard,JournalTab,JournalCard}.tsx`,
  `frontend/src/pages/families/labels.ts`, `frontend/src/pages/families/DoubtCard.tsx` (новый).
- Финал (оркестратор): `AGENTS.md` (инвариант, ревизия), `docs/AGENTS-revisions.md`,
  `docs/reference/schema.md`, `docs/reference/screens.md`, `docs/TECH_DEBT.md` (№55 — частично,
  №78 — ссылка на план 2), devlog части 1.

## Решения плана, которых нет в спеке

- **Перезапрос в части 1 прежний.** `_stale_scan`, `stale_units`, `config_stale`, баннер
  «список семей изменён», `preview_unit_reask` / `confirm_unit_reask` и окно перезапроса после
  активации черновиков не меняются. `answer_state` в части 1 используют только решения, очереди и
  отбор. Уход `stale_units` и сужение `config_stale` — план 2 вместе с волнами.
- **Повтор недоприменённых ответов в части 1** — третья часть `sweep_semantic_queue`
  (`SEMANTIC_SWEEP_INTERVAL_S`, 300 с) функцией `reapply_unapplied(session_factory, *, settings)`.
  Проход сохраняет курсор значений в переменную и возвращает его после третьей части; третья часть —
  в своём `try`, каждый кандидат — в своей сессии. Предикат — спека §6.2,
  шаг 0. План 2 переносит вызов в тик волн, функция остаётся.
- **`payload.wave_id`** записей журнала в части 1 всегда `null`; ключ присутствует.
- **Модуль закреплений** — новый `services/family_pins.py`: `clear_pin` (задача 1, совместимость
  снятия семьи с миграцией), `banned_families` (задача 2, её читает правило), `pin_for`, `set_pin`,
  `pin_context`, `unpin_context`, `remove_ban` (задача 3). `family_change.py` и
  `work_families.py` уже велики; закрепление — отдельная ответственность.
- **Причина события закрепления** — `context_family_pinned` с `{pinned, reason, family_id,
  action_id}`; запреты — `context_family_ban_set` / `context_family_ban_removed` с
  `{family_id, action_id}`.
- **`family_history` карточки** — последние пять событий `context_family_assigned`,
  `context_family_pinned`, `context_family_ban_set`, `context_family_ban_removed` по убыванию `id`:
  `{event_type, created_at, actor_id, payload}`.
- **Список видов журнала.** `GET /journal` принимает `kind` списком (`kind=family_assigned&kind=
  family_changed`); одиночное значение работает как сейчас.
- **Номер миграции** — `0036`, файл датирован днём написания.

## Задачи

Числа тестов сняты 06.12.2026 на `9030bb4` сбором `--collect-only` с кодом 0. «Файла нет» — файл
создаётся задачей.

### Task 1: схема `0036` и закрепление исторических назначений

**Files**
- Create: `backend/alembic/versions/2026_12_06_0036-family_pins.py`,
  `backend/alembic/data/0036_script_assignments.csv`,
  `backend/tests/integration/test_reask_schema.py`, `backend/tests/integration/test_reask_migration.py`
- Create: `backend/services/family_pins.py` (только `clear_pin`)
- Edit: `backend/models.py` (`CatalogContext` `:2108`, `FamilySuggestion` `:2776`,
  `AUTO_ACTION_KINDS` `:3708`, новая модель `ContextFamilyBan`),
  `backend/services/work_families.py` (`assign_family`, снятие семьи `:920`–`:931`),
  `backend/services/work_variants.py` (`take_context_off_work`, `:1855`)

**Interfaces**
- Производит (модели):

```python
FAMILY_PIN_REASONS = ("manual", "family_created", "undo", "button", "migration")
AUTO_ACTION_KINDS = ("split", "value_added", "composite", "equated", "family_assigned", "family_changed")

class CatalogContext:  # новые столбцы
    family_pinned_at: datetime | None
    family_pinned_by: int | None
    family_pin_reason: str | None
    family_pin_action_id: int | None
    pending_pin_action_id: int | None

class ContextFamilyBan(Base):  # __tablename__ = "context_family_bans"
    context_id: int; family_id: int; created_at: datetime; created_by: int; action_id: int | None

class FamilySuggestion:  # новые столбцы
    answered_family_id: int | None
    context_family_id: int | None
```

- Ограничения: `CK_CONTEXT_FAMILY_PIN`, `CK_CONTEXT_PENDING_PIN` (спека §2.1);
  `ck_catalog_auto_actions_kind` пересоздаётся.
- `clear_pin(db, context: CatalogContext) -> None` в `services/family_pins.py` обнуляет четыре
  столбца закрепления. Задача 1 вызывает её в двух точках, где семья уходит
  (`work_family_id = None`). Иначе после миграции снятие семьи у закреплённого контекста нарушит
  `CK_CONTEXT_FAMILY_PIN`, и коммиты задач 1–2 не будут пригодны к запуску (Codex, ревью плана).
  Остальную логику закрепления ставит задача 3.

**Имена**
- Заводит: модуль `services/family_pins.py` с `clear_pin`, `FAMILY_PIN_REASONS`, `ContextFamilyBan`,
  `CK_CONTEXT_FAMILY_PIN`,
  `CK_CONTEXT_PENDING_PIN`, пять столбцов контекста, два столбца подсказки, файл перечня.
- Существуют (проверено `grep` 06.12.2026): `CatalogContext` — `models.py:2108`;
  `CK_CONTEXT_PENDING` — `models.py:1780`; `CK_CONTEXT_FAMILY_PROVENANCE` — `models.py:1597`;
  `FamilySuggestion` — `models.py:2776`; `AUTO_ACTION_KINDS`, `CK_AUTO_ACTION_KIND` —
  `models.py:3708`, `:3714`; `CatalogAutoAction` — `models.py:3816`; `_scratch_alembic` —
  `tests/integration/test_work_variants_schema.py`; образец миграции с данными —
  `alembic/versions/2026_12_03_0035-contract_amount_from_estimate.py`;
  `script-assignments.csv` — `docs/superpowers/design/2026-12-04-reask-only-touched/`.

Основание утверждений: спека §2.1, §2.2, §2.4, §9; критерий 12.

**Утверждения**
- `CK_CONTEXT_FAMILY_PIN` отвергает: закрепление без семьи; `reason = 'migration'` с автором;
  `reason = 'button'` без автора; `reason = 'undo'` без `family_pin_action_id`; `action_id` при
  `reason ≠ 'undo'`; причину вне пяти. Пропускает все пять причин в правильной форме и «все четыре
  `NULL`».
- `CK_CONTEXT_PENDING_PIN`: `pending_pin_action_id` при `pending_family_source = 'auto_suggestion'`
  — отказ; при `'manual'` — проходит.
- `context_family_bans`: повтор `(context_id, family_id)` — нарушение первичного ключа; удаление
  контекста удаляет запрет.
- Журнал принимает виды `family_assigned`, `family_changed`; вид вне шести — отказ.
- Миграция на пустой базе — пустой проход, `downgrade` → `upgrade` чистые; `downgrade` при записи
  `family_assigned` в журнале — ошибка с понятным текстом, схема не тронута.
- Данные (`_scratch_alembic`, сцены сырым SQL до подъёма), по одному контексту на строку:
  - текущее событие `manual` — закреплён, `reason = 'migration'`, автор `NULL`;
  - `suggestion` с решением `family_created` — закреплён;
  - `suggestion` с `accepted` и с `accepted_pending` — не закреплены;
  - `auto_suggestion` — не закреплён;
  - `suggestion` без связи с решением (событие не текущее — `to_family_id` ≠ `work_family_id`) —
    закреплён;
  - `manual`, совпадающее со строкой перечня по всем четырём полям, — не закреплён;
  - `manual` с совпадением только `event_id` (другая дата) — закреплён;
  - скриптовое назначение, поверх которого человек назначил вручную позже (текущее событие — не
    из перечня), — закреплён;
  - контекст без семьи и контекст с ожиданием человека: закрепления нет, ожидание на месте, запретов
    ноль.
- `answered_family_id` старых подсказок равен `family_id`, `context_family_id` — `NULL`.
- После подъёма миграции у контекста, закреплённого ею (`reason = 'migration'`), снятие семьи через
  `assign_family(family_id=None)` и через `take_context_off_work` проходит: семьи и закрепления нет,
  ограничение не нарушено.
- Перечень в `alembic/data/` побайтно равен `script-assignments.csv` папки дизайна (314 строк данных).

**Проверка**
- `cd backend && uv run pytest -n 0 tests/integration/test_reask_schema.py tests/integration/test_reask_migration.py tests/integration/test_semantic_queue_schema.py`.
  ДО: два новых — файлов нет; `test_semantic_queue_schema.py` — 95. ПОСЛЕ: новые — не меньше 14
  вместе, прочий — не меньше 95, все зелёные.
- `uv run alembic upgrade head` на тестовой базе; `uv run ruff check .`

- [ ] Тесты схемы и миграции (красные) → модели, миграция, перечень → зелёные → коммит.

### Task 2: состояние ответа, правило, разбор и очереди

**Files**
- Create: `backend/tests/integration/test_reask_disposition.py`
- Edit: `backend/services/family_pins.py` (заведён задачей 1; добавляется `banned_families`)
- Edit: `backend/services/family_change.py` (`rule_outcome` `:678`, `_apply_rules_locked` `:759`,
  `_load_candidates` `:898`, `lock_and_recheck_suggestion` `:240`),
  `backend/services/semantic_worker.py` (создание подсказки `:789`, `sweep_semantic_queue` `:1522`),
  `backend/crud/semantic_queue.py` (`_list_queue` `:416`, `_change_queue` `:519`, `_new_queue` `:644`,
  `SuggestionRow` `:95`, `NewRow` `:119`), `backend/services/semantic_decisions.py` (вызовы
  перепроверки)

**Interfaces**
- Потребляет: задачу 1 (`ContextFamilyBan`, `family_pinned_at`, `answered_family_id`,
  `context_family_id`).
- Производит:

```python
AnswerState = Literal["current", "family_list", "config", "input", "not_applicable"]
Disposition = Literal["confirm", "unfit", "objection", "no_family", "yielded", "doubt", "auto"]
HUMAN_DECISION_STATES: frozenset[AnswerState]  # {"current", "family_list", "config"}

class UnitHashes:  # считает candidates_hash и голову тела раз на единицу и вид, как RequestHasher
    def __init__(self, db: Session, *, settings: Settings) -> None
    def request_hash(self, material: ContextRequestMaterial) -> str
    def candidates_hash(self, material: ContextRequestMaterial) -> str
    def input_hash(self, material: ContextRequestMaterial) -> str

def answer_state(material: ContextRequestMaterial | None, suggestion: FamilySuggestion,
                 job: SemanticJob, hashes: UnitHashes) -> AnswerState
def banned_families(db: Session, context_ids: Collection[int]) -> dict[int, dict[int, datetime]]
    # services/family_pins.py (модуль заводит эта задача): {context_id: {family_id: created_at}}
def rule_outcome(*, family_id: int, confidence: Decimal, context, threshold: Decimal | None,
                 family_fits: bool, banned: bool) -> str
def disposition(*, family_id: int | None, confidence: Decimal, context, threshold: Decimal | None,
                family_fits: bool, banned: bool, human_pending: bool) -> Disposition
def lock_and_recheck_suggestion(db: Session, suggestion_id: int, *,
                                allow: frozenset[AnswerState]) -> FamilySuggestion | None
def reapply_unapplied(session_factory: Callable[[], Session], *, settings: Settings) -> int
    # число применённых; каждый кандидат — в своей сессии и транзакции, пороги —
    # thresholds_from(settings); отказ одного логируется и не мешает следующим
```

- Ответ очередей: `SuggestionRow` и `NewRow` получают `answer_state: AnswerState`,
  `pinned_at: str | None`, `banned_at: str | None`; запрос подсказок — только `disposition`
  своей очереди (спека §4.3).

**Имена**
- Заводит: `AnswerState`, `Disposition`, `HUMAN_DECISION_STATES`, `UnitHashes`, `answer_state`,
  `disposition`, `reapply_unapplied`, `banned_families`,
  параметр `allow`, параметр `banned`, поля строк очереди.
- Существуют (проверено `grep` 06.12.2026): `rule_outcome` — `services/family_change.py:678`;
  `RULE_CONFIRM` / `RULE_NONE` — `:669`, `:672`; `_apply_outcome` — `:706`; `_apply_rules_locked` —
  `:759`; `apply_publication_rules` — `:780`; `_load_candidates` — `:898`; `apply_auto_accept` —
  `:1021`; `lock_and_recheck_suggestion` — `:240`; `_is_current` — `:259`; `family_change_route` —
  `:399`; `_fitting_families` — `:618`; `Thresholds` — `:641`; `load_request_material`,
  `render_context_request`, `is_applicable` — `services/semantic_request.py:256`, `:458`, `:233`;
  `RequestHasher` — `services/semantic_request.py:508`;
  `_publication_verdict` — `services/semantic_worker.py:686`; `_apply_rules_in_new_session` —
  `services/semantic_worker.py:1400`; `thresholds_from` — `services/semantic_worker.py`; `_candidates_snapshot` —
  `services/semantic_worker.py:679`; `sweep_semantic_queue` — `services/semantic_worker.py:1522`;
  `_list_queue`, `_change_queue`, `_new_queue` — `crud/semantic_queue.py:416`, `:519`, `:644`;
  `confirm_suggestions`, `create_family_from_suggestion`, `reject_suggestion`,
  `assign_other_family` — `services/semantic_decisions.py:234`, `:327`, `:291`, `:306`.

Основание утверждений: спека §3, §4; критерии 3, 4, 5, 11, 15, 16, 23 и «Дополнительно»; Review
Focus 1–3.

**Утверждения**
- `answer_state`, порядок проверок спеки §3: неприменимый контекст — `not_applicable`; тот же
  `request_hash` — `current`; другой вход при прочем равном — `input`; другой список семей —
  `family_list`; другая модель при том же списке и входе — `config`; вход и список разошлись
  вместе — `input`.
- Перебор по сетке (контекст с семьёй и без; закреплён / нет; запрет / нет; ожидание человека /
  автоматика / нет; уверенность выше и ниже порога, порог `None`; семья годится / нет; ответ —
  своя семья, другая семья, «нужна новая»): `rule_outcome ∈ {ASSIGN, PENDING}` ⇔
  `disposition == "auto"`; `rule_outcome == CONFIRM` ⇔ `disposition == "confirm"`; остальное —
  `NONE`. Ответ без семьи `rule_outcome` не вызывает, его `disposition` — `no_family` или `doubt`.
- Review Focus 1: контекст без семьи, ответ «нужна новая» — `no_family`, строка в «Новой», не
  `confirm`.
- Review Focus 2: контекст без семьи, уверенный ответ запрещённой семьей — `no_family`, строка в
  «Семье из списка» с `banned_at`; в «Смене семьи» строки нет.
- Закреплённый контекст, уверенный ответ другой семьей — строка в «Смене семьи» с `pinned_at`;
  незакреплённый с ответом ниже порога — ни в одной очереди (`doubt`).
- Своя семья ниже порога — `confirm`: снимает автоожидание другой семьи, ожидание человека не
  трогает; ни в одной очереди.
- Неактивная семья у закреплённого и у запрещённого — `unfit`, ни в одной очереди.
- Правило публикации и `apply_auto_accept` не назначают запрещённую семью и не меняют закреплённое
  назначение; незакреплённое `suggestion` (прежнее «Принять») меняют при уверенном ответе.
- «Принять», «Создать семью из подсказки», «Отклонить» проходят при `family_list` и `config`;
  событие решения несёт `payload.answer_state`; при `input` — 409, как сейчас. «Другая семья…» по
  подсказке проходит при любом состоянии, кроме `not_applicable`.
- Три семьи подряд из подсказок одной единицы без нового запроса — все три решения проходят
  (критерий 4).
- Создание подсказки пишет `answered_family_id = family_id` и `context_family_id` = семья контекста,
  прочитанная захватом; слияние после этого `answered_family_id` не меняет.
- Review Focus 3 — через `sweep_semantic_queue`, а не прямым вызовом помощника. Два опубликованных
  ответа `current` + `auto` без решения; применение первого падает (подмена
  `apply_publication_rules` на исключение для его `id`). Второй применяется ровно один раз с порогами
  `settings`, переданными проходу (порог в событии — из них). Сверки схем и значений этого прохода
  отработали, возвращённый курсор — курсор значений. Повторный проход второй не трогает (запись
  решения одна). Ответ `auto`, переставший быть `current`, не применяется. Падение всей третьей части
  не меняет возвращаемый курсор.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/integration/test_reask_disposition.py tests/integration/test_work_variants_auto_accept.py tests/integration/test_semantic_queue_api.py tests/integration/test_semantic_queue_decisions.py tests/integration/test_semantic_queue_worker.py tests/integration/test_semantic_queue_sweep.py`.
  ДО: новый — файла нет; 88 + 197 + 112 + 75 + 22. ПОСЛЕ: новый — не меньше 25; прочие — не меньше
  прежнего (тесты, закреплявшие прежнее «человеческое назначение не трогается автоматикой» через
  `family_source`, переписываются на закрепление — список правок в отчёте задачи), все зелёные.
- `uv run ruff check .`

- [ ] Тесты (красные) → `answer_state`, `rule_outcome`, `disposition`, очереди, перепроверка,
  поля подсказки, повтор → зелёные → коммит.

### Task 3: закрепление, запреты, позднее ожидание

**Files**
- Create: `backend/tests/integration/test_reask_pins.py`
- Edit: `backend/services/family_pins.py` (заведён задачей 1)
- Edit: `backend/services/work_families.py` (`assign_family` `:805`, `merge_families` `:1225`),
  `backend/services/work_variants.py` (`apply_values` `:1468`, рядом с `_pending_target_valid`
  `:1535`; `_switch_pending_family` `:1412`), `backend/services/auto_split.py` (`_inherit_family`
  `:688`), `backend/services/family_change.py` (`clear_pending` `:370` чистит
  `pending_pin_action_id`; ветка `unchanged` в `request_family_change` `:513`),
  `backend/routers/semantic.py` (маршруты контекста `:1011`–`:1056`),
  `backend/crud/semantic.py` (`context_card` `:810`)

**Interfaces**
- Потребляет: задачу 1 (столбцы, `ContextFamilyBan`, `clear_pin`), задачу 2 (`answer_state`,
  `rule_outcome`, `banned_families`).
- Производит:

```python
PinReason = Literal["manual", "family_created", "undo", "button", "migration"]

def pin_for(source: FamilySource, decision: SuggestionDecision | None,
            pending_pin_action_id: int | None) -> tuple[PinReason, int | None] | None
def set_pin(db, context: CatalogContext, *, reason: PinReason, actor_id: int | None,
            action_id: int | None = None) -> None
def pin_context(db, *, context_id: int, actor_id: int) -> CatalogContext
def unpin_context(db, *, context_id: int, actor_id: int, settings: Settings) -> CatalogContext
def remove_ban(db, *, context_id: int, family_id: int, actor_id: int,
               only_action_id: int | None = None) -> bool
def _pending_auto_still_allowed(db, locked: _Locked) -> bool   # work_variants.py
```

- Маршруты: `POST /v1/semantic/contexts/{id}/pin`, `DELETE /v1/semantic/contexts/{id}/pin`,
  `DELETE /v1/semantic/contexts/{id}/family-bans/{family_id}` — admin, ответ — карточка контекста.
  Отказ `POST /pin` без семьи — 409 `pin_no_family`.
- Карточка (`context_card`): `family_pin: {pinned_at, pinned_by, reason} | null`,
  `family_bans: [{family_id, family_title, created_at, action_id}]`, `family_history` (см. «Решения
  плана»).

**Имена**
- Заводит: всё из блока выше, `_pending_auto_still_allowed`, коды
  `pin_no_family`, события `context_family_pinned`, `context_family_ban_set`,
  `context_family_ban_removed`, поля карточки.
- Существуют (проверено `grep` 06.12.2026): `assign_family` — `services/work_families.py:805`;
  `merge_families` — `:1225` (перенос `:1398`–`:1420`); `take_context_off_work` —
  `services/work_variants.py:1835`; `_switch_pending_family` — `services/work_variants.py:1412`;
  `_pending_target_valid` — `:1281`; `_close_job_unapplied`, `_reconcile_after_values`,
  `_unapplied_values` — `services/work_variants.py`; `_inherit_family` — `services/auto_split.py:688`;
  `clear_pending` — `services/family_change.py:370`; `acquire_family_locks` — `:164`;
  `record_event` — `services/semantic_events.py:362`; `FamilySource`, `SuggestionDecision` —
  `models.py`; `context_card` — `crud/semantic.py:810`; `context_card_route` —
  `routers/semantic.py:892`.

Основание утверждений: спека §5; критерии 2, 13, 14, 17; Review Focus 4.

**Утверждения**
- `pin_for` по таблице спеки §5.1: `manual` → `manual`; `suggestion` + `family_created` →
  `family_created`; `suggestion` + `accepted` / `accepted_pending` → нет; `auto_suggestion` → нет;
  `manual` при `pending_pin_action_id` → `undo` с этой ссылкой.
- Смена текущей семьи снимает прежнее закрепление и ставит по таблице; снятие семьи
  (`assign_family(None)`, `take_context_off_work`) снимает закрепление; автоделение копирует
  закрепление части; слияние сохраняет закрепление и переносит запреты на цель (повтор на цели —
  строка источника удалена).
- «Принять» не закрепляет; «Другая семья…», ручное назначение, «Создать семью из подсказки»,
  `POST /pin` — закрепляют (критерий 2).
- `POST /pin` у контекста с автоожиданием снимает ожидание (`cancelled`, автор); ожидание человека не
  трогает; повторный `POST /pin` — 200 без новых событий; без семьи — 409 `pin_no_family`.
- `DELETE /pin` при текущем точном уверенном ответе другой семьей сразу меняет семью (или ставит
  ожидание у контекста с вариантом) в той же транзакции.
- Ручное назначение запрещённой семьи снимает запрет и закрепляет; `DELETE /family-bans/{id}`
  снимает запрет, событие `context_family_ban_removed`; несуществующий запрет — 404.
- Ручной выбор **текущей** семьи (`request_family_change(source="manual")`, путь `unchanged`) под
  тем же замком закрепляет её (`manual`) и снимает запрет, без повторного назначения, события
  назначения и сброса варианта; после этого уверенная подсказка B семью не меняет. «Принять»
  подсказку той же семьи (`source="suggestion"`, тоже `unchanged`) не закрепляет (Codex, ревью плана).
- Review Focus 4, два разных порядка событий (сцены 13, 17). Во всех сценах строки
  `context_parameter_values` контекста побайтно прежние, `work_variant_id` прежний, событий
  `context_variant_assigned` и `context_family_assigned` нет; код отказа не утверждается, если путь
  его не фиксирует:
  - ожидание A→B уже снято (`POST /pin` закрепил A, или ручное назначение) → приходят значения B:
    результат не применён любым путём — вердиктом захвата или отпечатка либо проверкой ожидания;
  - ожидание A→B ещё живо, но назначение закреплено иным путём (миграция, слияние с закреплённым),
    на B поставлен запрет, или ответ ожидания перестал быть `current` после правки справочника →
    значения B: `_pending_auto_still_allowed` отказывает, ожидание снято (`cancelled`), задание
    значений закрыто `not_applicable`.
  Ожидание человека этой проверкой не снимается.
- Карточка отдаёт `family_pin`, `family_bans`, `family_history` (не больше пяти, по убыванию).

**Проверка**
- `cd backend && uv run pytest -n 0 tests/integration/test_reask_pins.py tests/integration/test_work_variants_family_change.py tests/integration/test_semantic_queue_assign.py tests/integration/test_semantic_queue_hooks_work_variants.py`.
  ДО: новый — файла нет; 132 + 26 + 34. ПОСЛЕ: новый — не меньше 22; прочие — не меньше прежнего, все
  зелёные.
- `uv run ruff check .`

- [ ] Тесты (красные) → модуль закреплений, точки назначения, маршруты, проверка в `apply_values`,
  карточка → зелёные → коммит.

### Task 4: «Журнал ИИ» — назначение и смена семьи

**Files**
- Create: `backend/tests/integration/test_reask_journal.py`
- Edit: `backend/services/family_change.py` (`_apply_outcome` `:706`), `backend/crud/ai_journal.py`
  (`_locked_ids` `:139`, `undo_action` `:440`, `restore_auto` `:529`, `list_journal` `:250`,
  `_details` `:301`), `backend/routers/semantic.py` (`/journal` `:2199`–`:2262`)

**Interfaces**
- Потребляет: задачу 2 (`disposition`, `answer_state`), задачу 3 (`set_pin`, `remove_ban`,
  `pending_pin_action_id`).
- Производит:

```python
FamilyLockReason = Literal["human", "later_ai", "state_changed"]

def family_action_lock(db, row: CatalogAutoAction) -> FamilyLockReason | None
def list_doubts(db, *, unit_id: int | None, family_id: int | None, q: str | None,
                limit: int, offset: int) -> dict   # {items, total}
```

- `GET /v1/semantic/journal?kind=…&kind=…` — список видов; `GET /v1/semantic/journal/doubts` —
  форма элемента спеки §7.3 (`wave_id` в части 1 — `null`).
- Payload записей — спека §7.1 (`wave_id: null`, `via_pending`).

**Имена**
- Заводит: `FamilyLockReason`, `family_action_lock`, `list_doubts`, маршрут `/journal/doubts`,
  ключ `locked_by` значений `human` / `later_ai` / `state_changed` у семейных видов.
- Существуют (проверено `grep` 06.12.2026): `record_action` — `services/ai_journal.py:13`;
  `_apply_outcome` — `services/family_change.py:706`; `_locked_ids`, `undo_action`, `_mark_undone`,
  `restore_auto`, `list_journal`, `_UNDOABLE`, `REFUSE_JOURNAL_UNDO_LOCKED` — `crud/ai_journal.py:139`,
  `:440`, `:478`, `:529`, `:250`, `:71`, `:64`; `JournalItem`, `JournalState` — `crud/ai_journal.py:74`,
  `:68`; `request_family_change` — `services/family_change.py:472`.

Основание утверждений: спека §7; критерии 1 (без волны), 9, 14, 21, 22; Review Focus 5.

**Утверждения**
- Правило публикации ∅→A пишет одну запись `family_assigned`, A→B сразу — `family_changed`
  (`via_pending: false`), A→B ожиданием — `family_changed` (`via_pending: true`) в момент постановки;
  переключение собственного ожидания новой записи не пишет. `RULE_CONFIRM` и `RULE_NONE` записей не
  пишут.
- Запертость (спека §7.2): после записи «Принять» по другой подсказке с ожиданием (`suggestion`,
  без `pending_by`) — `human`; закрепление — `human`; автосмена с другим `suggestion_id` —
  `later_ai`; переключение своего ожидания — не заперта; слияние, поглотившее семью записи, —
  `state_changed`. Отмена запертой — 409 `journal_undo_locked` с `locked_by`.
- Отмена `family_changed` без варианта — A текущая, закрепление `undo` со ссылкой на запись; с
  вариантом — ожидание человека A с `pending_pin_action_id`, после значений — закрепление `undo` с
  той же ссылкой; не переключённое ожидание B — снято, A закреплена.
- Отмена `family_assigned` — семья снята, запрет A с `action_id` записи. Дальше два состояния
  (критерий 14, сцена 23): пока семьи нет, уверенный ответ A — `no_family`, строка в «Семье из
  списка» с пометкой запрета, не назначение; после того как правило назначило B, уверенный ответ A —
  `objection` в «Смене семьи», B на месте.
- Review Focus 5: две отмены одной семьи на одном контексте; «Вернуть автоматику» у первой не снимает
  закрепление и запрет, поставленные второй; у второй — снимает своё; при отмене через ожидание
  снимает своё ожидание. Если снимать нечего — 200, `restored_at` поставлен.
- `GET /journal?kind=family_assigned&kind=family_changed` отдаёт оба вида; `counts` — по шести видам.
- `GET /journal/doubts` — только `disposition = doubt` в состояниях `current`, `family_list`,
  `config`, порядок `created_at DESC`; `total` равен числу элементов без пагинации; отбор по
  `unit_id`, `family_id`, `q`.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/integration/test_reask_journal.py tests/integration/test_simplify_journal.py`.
  ДО: новый — файла нет; 69. ПОСЛЕ: новый — не меньше 18; `test_simplify_journal.py` — не меньше 69,
  все зелёные.
- `uv run ruff check .`

- [ ] Тесты (красные) → записи, запертость, отмена, «Вернуть автоматику», список видов, отбор →
  зелёные → коммит.

### Task 5: экраны — очереди, карточка, журнал

**Files**
- Create: `frontend/src/pages/families/DoubtCard.tsx`
- Edit: `frontend/src/types/domain.ts` (`SuggestionRow` `:2796`, `NewRow` `:2836`, `ContextCardData`
  `:2527`, `JournalKind` `:4438`, `JournalItem` `:4453`), `frontend/src/services/queries.ts`
  (`useContextCard` `:2013`, `useJournal` `:2882`, новые хуки), `frontend/src/test/fixtures.ts`,
  `frontend/src/test/handlers.ts`, `frontend/src/pages/families/SuggestionGroups.tsx`,
  `SuggestionsTab.tsx`, `ContextCard.tsx`, `JournalTab.tsx`, `JournalCard.tsx`, `labels.ts`
  (`JOURNAL_KIND_LABEL` `:307`, `JOURNAL_KIND_FILTER_LABEL` `:315`),
  `frontend/src/services/api/domain.ts` (`semanticApi.listJournal` `:1198` и новые методы маршрутов
  задач 3–4); тесты — рядом, в существующих файлах `*.test.tsx` этих компонентов и в
  `frontend/src/services/queries.semanticQueue.test.tsx`.

**Interfaces**
- Потребляет: ответы задач 2–4.
- Производит: `type JournalKind = … | "family_assigned" | "family_changed"`;
  `type AnswerState`; хуки `usePinContext()`, `useUnpinContext()`, `useRemoveBan()`,
  `useJournalDoubts(params)`.

**Имена**
- Заводит: `DoubtCard`, `AnswerState`, четыре хука, подписи видов.
- Существуют (проверено `grep` 06.12.2026): компоненты — `pages/families/*.tsx` выше;
  `FAMILY_SOURCE_LABEL` — `labels.ts` (не меняется); `useJournalUndo`, `useJournalRestore` —
  `services/queries.ts:2919`, `:2930`.

Основание утверждений: спека §8 (без `WavesBlock`, `WaveSummarySheet`, «Ревизии единицы» и тоста
черновиков — план 2); макет.

**Утверждения**
- Строки очередей с `answer_state` `family_list` / `config` показывают пометку «Ответ дан на прежний
  список семей…» / «…на прежней конфигурации…»; в «Смене семьи» — «закреплено вами ДД.ММ» при
  `pinned_at`; в «Семье из списка» — «вы отменили ДД.ММ» при `banned_at`. Над очередью — строка
  пояснения из макета.
- Карточка контекста: состояние закрепления и «Закрепить» / «Открепить»; запреты с «Снять запрет»;
  «История семьи» (до пяти строк). После каждого действия карточка и очереди перечитываются.
- Журнал: виды «Семья» одной кнопкой отбора (запрос с двумя `kind`); карточка записи «было → стало»,
  уверенность, отмена с текстом последствия из макета; `locked_by` трёх видов с подписями; кнопка
  «ИИ сомневается N» переключает ленту на `DoubtCard`, действия — «Сменить на «X»», «Закрепить «A»»,
  «Создать семью…».
- Тексты — дословно из `mockup.html`.
- Запрос журнала на уровне HTTP (MSW): при отборе «Семья» `searchParams.getAll("kind")` равен
  `["family_assigned", "family_changed"]`; одиночный отбор прежних видов уходит одним `kind`, как
  раньше.
- Отмена и «Вернуть автоматику» семейных записей инвалидируют карточку контекста записи и очереди
  предложений (общий хук успеха журнала `queries.ts:2902` сейчас инвалидирует только схему семьи).

**Проверка**
- `cd C:\Users\zhukov_v\Projects\GCA_MVP\frontend && npx vitest run src/pages/families/SuggestionGroups.test.tsx src/pages/families/SuggestionsTab.queues.test.tsx src/pages/families/ContextCard.test.tsx src/pages/families/JournalTab.test.tsx src/services/queries.semanticQueue.test.tsx`.
  ДО: 235 + 26 (`npx vitest list` тех же файлов). ПОСЛЕ: не меньше 255 + 28, все зелёные.
- `npx tsc --noEmit`, `npx eslint src/pages/families src/services src/types`.
- Приёмка оркестратором: снимок стенда 5175 рядом с `mockup.html`, та же ширина, обе темы, ховер.

- [ ] Тесты (красные) → типы, хуки, компоненты → зелёные → коммит.

## Команды проверки

- По задаче: указаны в самой задаче.
- По части 1 целиком: GitHub Actions (`just ci`) на пуше ветки; стенд 5175 — экраны задачи 5.
- Стенд с работающей автоматикой — только после задач 2 и 3 вместе: после задачи 2 правило уже
  доверяет закреплению, а новые ручные назначения получают его только с задачи 3. Проверка ручного
  назначения — на двух наборах: данные, закреплённые миграцией, и назначения, сделанные штатным
  маршрутом после миграции (Codex, ревью правок плана).
- После части 1 — devlog части, вопрос пользователю о мерже части 1 отдельно.

## Ревью Codex

**План 1 (9138ba5), 06.12.** Принято всё:

1. Ручной выбор текущей семьи закрепляет её в ветке `unchanged` (задача 3).
2. Повтор `unapplied` проверяется через `sweep_semantic_queue`: курсор сохраняется, каждый кандидат —
   в своей сессии, пороги — из `settings` прохода (задача 2).
3. Отмена ∅→A разведена на два состояния: `no_family` до назначения B и `objection` после
   (задача 4).
4. Поздние значения — два порядка событий, код отказа не утверждается (задача 3).
5. Фронт: API-клиент, проверка `getAll("kind")`, инвалидация карточки и очередей (задача 5).

Порядок задач: `clear_pin` в точках снятия семьи перенесён в задачу 1 вместе с миграцией. Сцена
снятия семьи у контекста, закреплённого миграцией, — там же.

**Правки плана 1 (1b8a1ed), 06.12.** Codex: «план можно брать в работу». Два уточнения внесены:
в команду задачи 5 добавлен `queries.semanticQueue.test.tsx` (ДО 26); проверка стенда с
автоматикой — после задач 2 и 3 вместе, на мигрированных и новых ручных назначениях.
