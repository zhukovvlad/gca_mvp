# План: строка в разных разделах — делить, а не склеивать (долг 85)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Спека:** [`docs/superpowers/specs/2026-12-11-split-by-sections-design.md`](../specs/2026-12-11-split-by-sections-design.md), редакция 5, гейт 2 одобрен 11.12.2026
**Дизайн:** [`docs/superpowers/design/2026-12-11-split-by-sections.md`](../design/2026-12-11-split-by-sections.md), редакция 5
**Ветка:** `fix/split-by-sections` от `main` (`ad8de0b`), черновой PR #134
**Гейт 3 одобрен пользователем 11.12.2026** после ревью Codex редакции 3 (открытых замечаний нет).

**Редакция 3** — по ревью Codex редакции 2: задание «Поправить» делит только членов самого контекста
записи, другие действующие деления этого контекста не трогает (решение плана 14).
**Редакция 2** — по ревью Codex редакции 1: воркер читает план один раз и подписывает ответы хэшем
отправленного запроса; единый порядок замков «каталог → корзина → записи журнала» у ручной отмены и
переделения; уровень плана передаётся в выбор правила; «Поправить» сохраняет прежнюю область;
«уже разделено так же» закрывается до приватности и резерва. Разбор — в разделе «Ревью Codex» в
конце.

**Goal:** склейку частей из разных разделов модель отдаёт конфликтом, уже лежащие склейки помечаются
«к делению», автоделение считает уровень от ближайшего раздела и переделивает позицию целиком — от
исходной позиции, одной транзакцией, без повторной оплаты того же входа.

**Architecture:** миграция `0039` расширяет подсказку, журнал и заводит отметку «сверка не
подтвердила». Чистые функции подозрения — в новом `services/split_suspect.py`, родословная и ключ —
в новом `services/split_lineage.py`; `services/auto_split.py` переходит с контекста на родословную:
план, ключ, применимость и запись строятся от корня. Края очереди (захват, «Отправить»), разовый
разбор и «Журнал ИИ» — отдельными задачами.

**Tech Stack:** FastAPI, SQLAlchemy 2.0, Alembic, PostgreSQL, pytest; React, TanStack Query,
shadcn/ui, MSW, Vitest.

## Global Constraints

- Модель не зовётся ни в одной задаче: ответы в тестах — подставным `ask`, захват на стенде —
  `manual_relay`; `resume_worker` и «Возобновить» не трогаются.
- `gca_dev` — только чтение до выкатки; чужие задания очереди (M2, M3, `privacy_hold`) не трогаются.
  Замеры — на копии `gca_dev_d85`, тесты — на `gca_test`.
- Решение человека сильнее автоматики: пометка «автоделение не трогает» на **любом** контексте
  родословной запрещает переделение; отмена человеком (`undo_split`) и ручное деление не меняются
  (спека §1, §5.2).
- Сверка заданий значений и её «нужда» (`values_need_of`) не меняются; смена текста промпта новых
  вопросов не ставит (спека §2, критерий 2).
- «Поправить» считает уровень от корня, как сейчас (`basis="root"`), — спека §1, §4.
- Числа спеки — дословно: `VALUES_PROMPT_VERSION = 3`, `MAX_PATHS = 10`, ключ
  `{"v": 2, "trigger": …, "groups": sorted(…)}` (спека §6).
- Литералы — дословно: подсказки `'path_conflict'`, `'path_suspect'`; вид журнала `'merge_back'`;
  маркер `undo_decision.by = "auto_resplit"`; причины `same_partition`, `conflict_persists`,
  `value_unresolved`, `suspect_not_confirmed`, `no_rule`; поле `level_basis` со значениями
  `"nearest"`/`"root"`.
- CHECK отмены — текст спеки §11 побайтно, сравнение маркера — `IS NOT DISTINCT FROM`.
- Миграция не импортирует код приложения; литералы CHECK продублированы в миграции; старые миграции
  не правятся; `0039` обратима с отказом при записях, которые прежняя схема не выражает.
- **Миграции и DDL — только с явной целью и проверкой цели до DDL.** Alembic берёт адрес из
  `DATABASE_URL`, `backend/.env` указывает на `gca_dev`. Каждая команда миграции задаёт адрес явно и
  сначала проверяет имя базы:

  ```bash
  cd backend && export DATABASE_URL="postgresql+psycopg://postgres@localhost:5459/<база>" \
    && uv run python -c "import os, sqlalchemy as sa; n = sa.create_engine(os.environ['DATABASE_URL']).connect().execute(sa.text('select current_database()')).scalar(); assert n == '<база>', n; print('цель', n)" \
    && uv run alembic <команда>
  ```

  `<база>` — `gca_test` в задачах, `gca_dev_d85` в репетиции; `gca_dev` — только при выкатке, по слову
  пользователя.
- Тестовая база: `TEST_DATABASE_URL="postgresql+psycopg://postgres@localhost:5459/gca_test"`, pytest с
  `-n 0`.
- Репозиторий публичный: в тестах — вымышленные наименования и разделы (общие слова: «Стены»,
  «Колонны», «Лобби», «1 Этап»), без объектов, подрядчиков и цен заказчика.
- Фронтовые тесты — из `C:\…` с заглавной буквой диска.
- Исполнители — Sonnet 5.5 с рассуждением, модель указывается в каждом вызове. Исполнитель гоняет
  только наборы из «Проверки» своей задачи; полный бэкенд и `just ci` гоняет GitHub Actions.
- Проверки по риску (решения пользователя 28.10 и 10.11.2026): ревью общим агентом Opus с узким
  брифом, не больше 7 снятий на задачу, — у задач 1, 4, 5, 6 (миграция журнала; транзакция
  переделения; исходы ответов; захват и «Отправить»). Задачи 2 и 3 — ревью по изменённому без
  снятий сверх двух. Задача 7 — приёмка оркестратором: тесты, `tsc`, `eslint`, снимок стенда в обеих
  темах рядом с подписями спеки §10. Итоговое ревью — Codex.

## Review Focus

1. Человек правит часть (переносит строку, ставит пометку, отменяет вложенное деление) между
   ответами модели и записью: применимость перечитывается под замками, ничего не пишется, прежнее
   деление цело — задача 4 (сцена гонки с барьером после чтения ответов; снятие перечитывания →
   тест падает).
2. Задания автоделения, поставленные до выкатки (ключ — прежний отпечаток, предмет — часть, а не
   корень): при захвате снимаются `input_changed`, и корню в той же транзакции ставится задание
   нынешнего ключа — работа не теряется — задача 6.
3. Склейка «любое из» (`combine = any`) с частями из разных разделов ловится так же, как «все»
   (решение пользователя по Д6, п. 3) — задача 3.
4. Запись родословной заперта (у части ручной член, архивная часть или событие человека после
   деления): переделение всей родословной неприменимо, задание не ставится, а поставленное раньше
   ничего не пишет — задача 4.
5. Ручная отмена записи деления и запись переделения той же родословной идут одновременно: обе
   транзакции завершаются без взаимной блокировки, выигрывает одна, вторая получает отказ или
   неприменимость — задача 4 (конкурентный тест; снятие нового порядка замков у ручной отмены →
   тест падает).

## Замеры для плана

Сняты 11.12.2026 на `main` (`ad8de0b`), `pytest --collect-only`:

| Набор | Тестов |
|---|---|
| `tests/unit/test_simplify_split_plan.py` | 26 |
| `tests/unit/test_work_variants_request.py` | 122 |
| `tests/integration/test_simplify_auto_split.py` | 132 |
| `tests/integration/test_simplify_journal.py` | 69 |
| `tests/integration/test_simplify_schema.py` | 167 |
| `tests/integration/test_simplify_apply.py` | 69 |
| `tests/integration/test_simplify_backfill.py` | 60 |
| `tests/integration/test_work_variants_reconcile.py` | 141 |
| `tests/integration/test_semantic_queue_decisions.py` | 112 |
| `frontend/src/pages/families/JournalTab.test.tsx` | 51 (`it(`) |

Числа выкатки и разового разбора — в спеке §9 и дизайне Д5 (замер на `gca_dev_d85`); план их не
повторяет.

## Структура файлов

- Задача 1 (схема): `backend/alembic/versions/2026_12_11_0039-split_by_sections.py` (новый),
  `backend/models.py`; тесты `backend/tests/integration/test_split_sections_schema.py` (новый),
  `backend/tests/integration/test_simplify_schema.py` (паритет видов).
- Задача 2 (чистые функции): `backend/services/auto_split.py` (`SplitPlan`, `plan_groups`,
  `choose_rule`), `backend/services/split_suspect.py` (новый: `named_parts`, `is_suspect`); тесты
  `backend/tests/unit/test_simplify_split_plan.py`, `backend/tests/unit/test_split_suspect.py` (новый).
- Задача 3 (промпт и подсказка): `backend/services/variant_request.py`,
  `backend/services/split_suspect.py` (`suspect_due`, `dismissal_hash`),
  `backend/services/work_variants.py` (`apply_values`, `clear_variant`),
  `backend/services/auto_split.py` (`prepare_auto_split`, `schedule_auto_split` — допуск подсказки),
  `backend/services/simplify_backfill.py` и `backend/cli.py` (докстроки); тесты
  `backend/tests/unit/test_work_variants_request.py`,
  `backend/tests/integration/test_split_suspect_hint.py` (новый).
- Задача 4 (родословная, ключ, переделение): `backend/services/split_lineage.py` (новый),
  `backend/services/auto_split.py`, `backend/services/semantic_worker.py` (одно чтение плана, «без модели»),
  `backend/crud/ai_journal.py` (`undo_action`, `resplit_action` — порядок замков); тесты
  `backend/tests/integration/test_split_lineage.py` (новый), правка
  `backend/tests/integration/test_simplify_auto_split.py` (отпечаток уходит).
- Задача 5 (исходы ответов): `backend/services/auto_split.py`; тест
  `backend/tests/integration/test_split_lineage_outcomes.py` (новый).
- Задача 6 (края очереди, разовый разбор): `backend/services/semantic_worker.py`,
  `backend/services/semantic_decisions.py`, `backend/services/split_backfill.py` (новый),
  `backend/cli.py`; тесты `backend/tests/integration/test_split_queue_edges.py` (новый),
  `backend/tests/integration/test_split_sections_backfill.py` (новый).
- Задача 7 (журнал): `backend/crud/ai_journal.py`, `backend/services/ai_journal.py` (докстрока
  видов), `frontend/src/types/domain.ts`, `frontend/src/pages/families/labels.ts`,
  `frontend/src/pages/families/JournalCard.tsx`, `frontend/src/test/fixtures.ts`,
  `frontend/src/test/handlers.ts`; тесты `backend/tests/integration/test_simplify_journal.py`,
  `frontend/src/pages/families/JournalTab.test.tsx`.
- Финал (оркестратор): раздел «Финальные документы».

## Решения плана, которых нет в спеке

На утверждение гейта 3.

1. **Семь задач, граница — по слою риска.** Схема отдельно; чистые функции (план, подозрение) — без
   базы; подсказка в `apply_values` — отдельно от автоделения; переделение (родословная, ключ, запись)
   отдельно от исходов ответов (проба, слияние в корень, защита подозрения): у первой риск —
   транзакция и замки, у второй — правила исходов. Края очереди и разовый разбор — одна задача: обе
   ставят задания корню по нынешнему ключу.
2. **Модуль `services/split_lineage.py`** — родословная и ключ, без импорта `services/auto_split.py`
   (тот импортирует его): `Lineage`, `lineage_of`, `part_ids`, `auto_split_key`. `_part_ids` в
   `auto_split.py` становится повторным именем `part_ids`; вызовы в `crud/ai_journal.py` остаются.
3. **Ответы по `request_hash` отправленного запроса, план читается один раз.** Сегодня воркер
   (`_run_auto_split_claim`) и `run_auto_split_job` читают план дважды и связывают ответ с группой по
   набору id членов. Теперь `_run_auto_split_claim` передаёт свой `_Prepared` (тот, чей ключ сверен
   с захватом) в `run_auto_split_job`, а `ask` получает сам `RenderedRequest` группы и отвечает на
   него; ответ кладётся под `request_hash` этого запроса. Повторного чтения плана до записи нет;
   `auto_split_context` строит план под замками сам и берёт ответы по хэшам (спека §5.4).
   Ретранслятор `tasks/catalog-relay/` подменяет клиента модели, а не `ask`, — не меняется
   (`run_auto_split_job` вызывается только из `semantic_worker.py:1917`, проверено `grep`).
4. **Отпечаток состояния удаляется**: `auto_split_fingerprint` и `current_fingerprint` уходят вместе
   с тестами, которые проверяли его состав; тесты «устаревший ответ ничего не пишет» в
   `test_simplify_auto_split.py` переписываются на смену ключа (путь в первых десяти) и на смену
   применимости.
5. **Порядок записи отмен.** Новая запись `split` (или `merge_back`) пишется раньше, чем прежние
   записи получают `undone_at`: одним `UPDATE` ставятся `undone_at`, `undone_by = NULL` и
   `payload.undo_decision = {"by": "auto_resplit", "action_id": <новая>}` — CHECK журнала видит
   маркер в той же строке. `replaces` новой записи — id отменяемых, известны заранее.
6. **Все контексты родословной — одной корзины** (`split_context` делит внутри корзины,
   `merge_contexts` отказывает при разных корзинах — `services/context_operations.py:528`): замок
   строки каталога и корзины покрывает родословную, отдельных замков контекстов сверх
   `_acquire_domain_locks` корня не нужно.
13. **Единый порядок замков: строка каталога → корзина → домен → записи журнала.** Сегодня
    `undo_action` и `resplit_action` берут запись журнала (`_locked_row`, `FOR NO KEY UPDATE`) раньше,
    чем `undo_split` берёт каталог и корзину; переделение берёт каталог и корзину, затем обновляет
    прежние записи — встречный порядок. Для записей `split` обе точки входа сначала читают
    `context_id` записи без замка, берут строку каталога и корзину (`lock_split_scope`), затем
    `_locked_row` и перепроверяют `undone_at`. Переделение после замков домена берёт записи своей
    родословной `FOR NO KEY UPDATE` по возрастанию `id` и перечитывает их `undone_at` до любой записи.
    «Вернуть автоматику» каталог не берёт (ставит задание без замков домена) — цикла с ней нет.
14. **«Поправить» сохраняет прежнюю область** (спека §1). Задание с явным уровнем ставится на
    `context_id` поправляемой записи, а не на корень, и его родословная — **только сам этот
    контекст** (`Lineage.single(context_id)`: без записей): после отмены поправляемой записи человеком
    делятся ровно его нынешние члены, как сегодня у `plan_for_context`. Другие действующие деления
    того же контекста (у C запись B отделила D, затем запись E отделила F; поправляют B) не
    отменяются и не входят в план: F и её члены остаются, правило E — среди «более ранних» правил
    корзины в `choose_rule`. Записи выше и соседние части не трогаются; доступные уровни диалога
    (`resplit_has_groups` по частям записи) совпадают с членами, которые задание делит. Задания без
    уровня — на корень, родословная вверх и вниз.
7. **Правило (2) подсказки выключается параметром** `apply_values(..., split_suspect: bool = True)`;
   `_apply_group_values` и `undo_split` передают `False` (спека §3.2). Параметр отдельный от
   `queue_auto_split`, хотя сегодня их выключают одни и те же вызовы, — у них разный смысл.
8. **Защита до вызова — на захвате, веткой «без модели».** `render_job_request` для `auto_split`
   отдаёт `without_model=True`, если `prepare_auto_split` нашёл совпадение разбиения; захват тогда
   идёт синтетическим (`synthesized`), как у заданий значений без вопросов: без проверки приватности,
   без резерва и попытки. `complete_without_model` для `auto_split` вызывает
   `close_same_partition`: под замками записи перепроверяет совпадение и закрывает задание `done`,
   исход `not_split / same_partition`; совпадения уже нет — `input_changed` и задание нынешнего
   ключа.
9. **Захват при несовпадении ключа ставит новое задание без замков домена**: цикл захвата держит
   строки заданий, и взятие строки каталога после них нарушило бы порядок замков. Вставка
   идемпотентна по уникальному индексу, а новое задание проверяется своим захватом. То же — в
   «Отправить» (§8 спеки).
10. **`enqueue_auto_split(revive=...)`** различает два оживления: всегда возвращает в `pending`
    отменённое задание того же ключа с причиной из `_REVIVABLE_CANCEL_REASONS` (спека §6), а
    выполненное — только при `revive=True` («Поправить», «Вернуть автоматику»).
11. **Журнал отдаёт кто отменил**: `JournalItem.undone` получает поля `by` (`"user"` либо
    `"auto_resplit"`) и `action_id` (новая запись или `null`); у `split` в `details` —
    `level_basis`; у `merge_back` — `details` с `replaces`, `value_ids`, числом строк. «Вернуть
    автоматику» на записи, отменённой автоматикой, — `409 journal_undo_not_applicable`.
12. **Печать разового разбора — с наименованием и семьёй** (спека §9), в отличие от
    `catalog-simplify-backfill` (только латиница): запуск в Windows — с `PYTHONIOENCODING=utf-8`,
    тест — через `CliRunner`.

## Задачи

### Task 1: схема `0039` — подсказка подозрения, отметка, `merge_back`, отмена автоматикой

**Files**
- Create: `backend/alembic/versions/2026_12_11_0039-split_by_sections.py`,
  `backend/tests/integration/test_split_sections_schema.py`
- Edit: `backend/models.py` (`VARIANT_SPLIT_HINTS` `:1718`, `CatalogContext`, `AUTO_ACTION_KINDS`
  `:3827`, `CK_AUTO_ACTION_UNDONE_PAIR` `:3838`), `backend/tests/integration/test_simplify_schema.py`

**Interfaces**
- Потребляет: ревизия `0038` (существует).
- Производит:

```python
VARIANT_SPLIT_HINTS = _sql_str_list(("path_conflict", "path_suspect"))
UNDO_BY_AUTO_RESPLIT: Final = "auto_resplit"
AUTO_ACTION_KINDS = (..., "merge_back")          # прежние шесть + новый
CK_AUTO_ACTION_UNDONE_PAIR: str                  # текст спеки §11
class CatalogContext:
    split_suspect_dismissed: Mapped[str | None]  # text NULL
```

Основание утверждений: спека §3.3, §3.4, §11; критерий 18.

**Утверждения**
- `upgrade` на базе `0038` проходит; после него `variant_split_hint = 'path_suspect'` пишется,
  `'other'` отклоняется CHECK; столбец `split_suspect_dismissed` есть и пуст у всех строк.
- Запись журнала `merge_back` пишется; вид вне перечня отклоняется.
- Отмена без автора отклоняется CHECK **отдельно** в каждом случае: `payload = '{}'`, `by` — JSON
  `null`, `by = "user"`, `payload` без `undo_decision`; с `by = "auto_resplit"` — принимается.
- Отмена с автором и без маркера принимается; автор без `undone_at` отклоняется; строка без отмены
  принимается.
- Паритет: литералы видов и подсказок миграции равны `AUTO_ACTION_KINDS` и `VARIANT_SPLIT_HINTS`
  ORM; текст CHECK отмены миграции равен `CK_AUTO_ACTION_UNDONE_PAIR`.
- `downgrade` на базе с подсказкой `'path_suspect'` проходит: подсказка становится `NULL`, столбца
  нет, CHECK — прежние.
- `downgrade` на базе с записью `merge_back` — отказ с числом таких записей; с записью, отменённой
  автоматикой (`undone_at` при `undone_by IS NULL`), — отказ; схема после отказа — `0039`.

**Имена**
- Заводятся этой задачей: `UNDO_BY_AUTO_RESPLIT`, `split_suspect_dismissed`, ревизия `0039`.
- Существуют, проверено `grep` 11.12.2026: `VARIANT_SPLIT_HINTS` — `models.py:1718`;
  `AUTO_ACTION_KINDS` — `:3827`; `CK_AUTO_ACTION_UNDONE_PAIR` — `:3838`;
  `ck_catalog_auto_actions_undone_pair` — `:3981`; `ck_catalog_contexts_variant_split_hint` —
  `:2281`.

**Проверка**
- `cd backend && TEST_DATABASE_URL=… uv run pytest -n 0 tests/integration/test_split_sections_schema.py tests/integration/test_simplify_schema.py`.
  ДО: новый — файла нет; `test_simplify_schema.py` — 167. ПОСЛЕ: новый — не меньше 9;
  `test_simplify_schema.py` — не меньше 167, все зелёные.
- Миграция вверх-вниз-вверх на `gca_test` командой Global Constraints; `uv run ruff check .`

### Task 2: план от ближайшего раздела и проверка подозрения — чистые функции

**Files**
- Create: `backend/services/split_suspect.py`, `backend/tests/unit/test_split_suspect.py`
- Edit: `backend/services/auto_split.py` (`SplitPlan` `:144`, `plan_groups` `:163`, `choose_rule`
  `:209`, `_choose_rules` `:1031`, вызовы `plan_groups` в `plan_for_context`, `prepare_auto_split`,
  `resplit_has_groups`),
  `backend/tests/unit/test_simplify_split_plan.py`

**Interfaces**
- Потребляет: `normalize_job_title_with_lemmatization` (существует), `ChapterContext`,
  `PREDICATE_CHAPTER_LEVEL_EQUALS`, `evaluate_predicate` (существуют).
- Производит:

```python
SplitBasis = Literal["nearest", "root"]

@dataclass(frozen=True)
class SplitPlan:
    level: int
    groups: tuple[SplitGroup, ...]
    basis: SplitBasis

def plan_groups(paths: Mapping[int, Sequence[str]], *, level: int | None = None,
                basis: SplitBasis = "nearest") -> SplitPlan | None
def choose_rule(group, others, chains, earlier_rules, *, basis: SplitBasis, level: int) -> RulePredicate | None
    # level — SplitPlan.level; _choose_rules передаёт plan.basis и plan.level

# services/split_suspect.py
def named_parts(path: str, parts: Sequence[str]) -> frozenset[str]
def is_suspect(paths: Sequence[str], parts: Sequence[str]) -> bool
```

- `prepare_auto_split` без уровня — `basis="nearest"`; с уровнем («Поправить») и
  `resplit_has_groups` — `basis="root"`.

Основание утверждений: спека §3.1, §4; критерии 3, 5, 6.

**Утверждения**
- Критерий 5: «1 Этап ЖК / Стены», «1 Этап ЖК / Колонны», «2 Этап БЦ / Стены», «2 Этап БЦ /
  Колонны» → `basis="nearest"`, уровень 0, две группы «Стены» и «Колонны» по два члена; при
  `basis="root"` — уровень 0, группы по этапам (прежнее поведение).
- Цепочки разной глубины «Пол / Финишная отделка» и «Пол / Стены / Финишная отделка» →
  от ближайшего уровень 1 (разделы «Пол» и «Стены»), группы по одному члену.
- Критерий 6: у обеих групп прошлого случая `choose_rule(..., basis="nearest")` даёт
  `chapter_level_equals {value, level: 1}` при обоих порядках членов в плане; правило не срабатывает
  на члене другой группы.
- Заголовок группы повторяется в цепочке члена на двух уровнях от ближайшего («Стены / Отделка /
  Стены»): правило несёт `level` плана, а не первое вхождение заголовка, и на члене другой группы не
  срабатывает.
- Уровень 0 от ближайшего → `nearest_chapter_equals`; при `basis="root"` выбор прежний
  (`nearest_chapter_equals` / `chapter_chain_contains`).
- Прежние тесты `plan_groups` с явным уровнем идут с `basis="root"` и не меняют ожиданий.
- Критерий 3, `is_suspect`: «Лобби / Стены» и «Лобби / Потолок» с частями «стены», «потолок» —
  истина; «Пол / Финишная отделка» и «Стены / Финишная отделка» с частями «пол», «стены» — истина;
  оба пути под разделом «АПТ и внутренний противопожарный водопровод» с частями «АПТ», «внутренний
  противопожарный водопровод» — ложь; «Стены и потолки / …» против «Стены / …» с частями «стены»,
  «потолки» — ложь (наборы пересекаются); пути без называющих заголовков — ложь; непересекающиеся
  наборы при `plan_groups(...) is None` — ложь.
- `named_parts` берёт **первый от ближайшего** заголовок, называющий хоть одну часть: под «Стены /
  Стены и потолки» с частями «стены», «потолки» — `{"стены", "потолки"}`; без совпадений — пустое
  множество; сравнение — по нормализованному тексту.

**Имена**
- Заводятся этой задачей: `SplitBasis`, `SplitPlan.basis`, `named_parts`, `is_suspect`.
- Существуют, проверено `grep` 11.12.2026: `plan_groups` — `services/auto_split.py:163`;
  `choose_rule` — `:209`; `_choose_rules` — `:1031`; `PREDICATE_CHAPTER_LEVEL_EQUALS` — `services/context_routing.py:91`;
  `ChapterContext` — `:114`.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/unit/test_simplify_split_plan.py tests/unit/test_split_suspect.py`.
  ДО: 26 + файла нет. ПОСЛЕ: не меньше 30 + не меньше 8.
- `TEST_DATABASE_URL=… uv run pytest -n 0 tests/integration/test_simplify_auto_split.py` — 132,
  зелёные (ожидания вида правила поправлены ревьюером там, где цепочки делят общий префикс).
- `uv run ruff check .`

### Task 3: промпт v3 и подсказка подозрения при записи значений

**Files**
- Create: `backend/tests/integration/test_split_suspect_hint.py`
- Edit: `backend/services/variant_request.py` (`VALUES_PROMPT` `:106`, `VALUES_PROMPT_VERSION`
  `:68`), `backend/services/split_suspect.py`, `backend/services/work_variants.py` (`apply_values`
  `:1503`, шаг (5) `:1760`; `clear_variant` `:397`), `backend/services/auto_split.py`
  (`prepare_auto_split` `:415`, `schedule_auto_split` `:605`), `backend/services/simplify_backfill.py`
  и `backend/cli.py` (`catalog_simplify_backfill` `:279` — докстроки),
  `backend/tests/unit/test_work_variants_request.py`

**Interfaces**
- Потребляет: задача 1 (`'path_suspect'`, `split_suspect_dismissed`), задача 2 (`is_suspect`).
- Производит:

```python
def dismissal_hash(paths_hash: str, value_ids: Sequence[int]) -> str
def suspect_due(db: Session, context_id: int) -> frozenset[int]   # ordinal главных параметров
def apply_values(..., split_suspect: bool = True) -> ApplyValuesOutcome
```

- Подсказка шага (5): `'path_conflict'`, если есть главный с `source = path_conflict`; иначе
  `'path_suspect'`, если `split_suspect` и `suspect_due` не пуст; иначе `NULL` (спека §3.2).
- `prepare_auto_split` и `schedule_auto_split` принимают обе подсказки; `clear_variant` сбрасывает
  `split_suspect_dismissed` вместе с `variant_split_hint`.

Основание утверждений: спека §2, §3.2–§3.4; критерии 1, 2, 4, 15; Review Focus 3.

**Утверждения**
- Критерий 1: `VALUES_PROMPT_VERSION == 3`; в `VALUES_PROMPT` есть правило `conflict` для разных
  наборов значений, правило `several` «каждый путь — один и тот же набор» и оба примера спеки §2
  (подстроки); `VALUES_RESPONSE_FORMAT` не изменился.
- Критерий 2: сверка всех контекстов при смене текста промпта создаёт заданий значений ровно столько
  же, сколько без смены; ждущее задание значений старого отпечатка — `cancelled / input_changed`,
  удержанное — `stale_hold`, новое того же контекста — `pending`.
- Критерий 4: ответ `several` из путей «Лобби / Стены», «Лобби / Потолок» → значение составное,
  подсказка `'path_suspect'`, задание `auto_split` контекста `pending`; последующий ответ на
  неглавный параметр подсказку не снимает.
- Отметка: `split_suspect_dismissed = dismissal_hash(нынешний paths_hash, id значений)` → подсказки
  нет, задания нет; путь добавлен (другой `paths_hash`) → подсказка `'path_suspect'` снова.
- Review Focus 3: составное значение с `combine = any` и частями из разных разделов → подсказка
  `'path_suspect'`, как у `all`.
- Критерий 15 (сц. 4): пути «…/ АПТ и ВПВ. Защищаемые помещения», «…/ АПТ и ВПВ. Насосная
  станция» с частями, не названными буквально, — подсказки нет, задания нет.
- Вызов с `split_suspect=False` при той же склейке подсказку подозрения не ставит; `path_conflict`
  ставит, как прежде.
- `clear_variant` обнуляет `split_suspect_dismissed`.
- Докстроки `catalog_simplify_backfill` и `backfill_path_conflicts` предупреждают: после смены версии
  промпта шаг 2 считает контексты «к делению» неотвеченными.

**Имена**
- Заводятся этой задачей: `dismissal_hash`, `suspect_due`, параметр `split_suspect`.
- Существуют, проверено `grep` 11.12.2026: `apply_values` — `services/work_variants.py:1503`;
  `clear_variant` — `:397`; `schedule_auto_split` — `services/auto_split.py:605`;
  `load_values_material` — `services/variant_request.py:356`; `paths_hash_of` — `:210`;
  `FamilyValuePart` — `models.py:3841`; `backfill_path_conflicts` — `services/simplify_backfill.py:450`.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/unit/test_work_variants_request.py` — ДО 122, ПОСЛЕ не
  меньше 124.
- `TEST_DATABASE_URL=… uv run pytest -n 0 tests/integration/test_split_suspect_hint.py tests/integration/test_simplify_apply.py tests/integration/test_work_variants_reconcile.py`.
  ДО: файла нет + 69 + 141. ПОСЛЕ: не меньше 9 + 69 + 141, все зелёные.
- `uv run ruff check .`

### Task 4: родословная, ключ — вход модели, переделение одной транзакцией

**Files**
- Create: `backend/services/split_lineage.py`, `backend/tests/integration/test_split_lineage.py`
- Edit: `backend/services/auto_split.py` (`_Prepared` `:386`, `_aggregate` `:394`,
  `prepare_auto_split` `:415`, `enqueue_auto_split` `:525`, `split_job_to_queue` `:581`,
  `schedule_auto_split` `:605`, `AutoSplitOutcome` `:624`, `auto_split_context` `:796`,
  `run_auto_split_job` `:1063`, `undo_split` `:1298`; удаляются `auto_split_fingerprint` `:310`,
  `current_fingerprint` `:373`), `backend/services/semantic_worker.py` (`render_job_request` —
  ветка `auto_split` `:424`; `complete_without_model` `:1210`; `_run_auto_split_claim` `:1839`),
  `backend/crud/ai_journal.py` (`undo_action` `:770`, `resplit_action` `:827` — порядок замков),
  `backend/tests/integration/test_simplify_auto_split.py`

**Interfaces**
- Потребляет: задачи 1–3 (`UNDO_BY_AUTO_RESPLIT`, `SplitPlan.basis`, `choose_rule(..., basis=)`,
  обе подсказки).
- Производит:

```python
# services/split_lineage.py
@dataclass(frozen=True)
class Lineage:
    root_id: int
    context_ids: tuple[int, ...]   # по возрастанию, корень включён
    action_ids: tuple[int, ...]    # не отменённые записи split, по возрастанию

def part_ids(payload: Mapping) -> list[int]
def lineage_of(db: Session, context_id: int) -> Lineage

# Lineage.single(context_id) -> Lineage — один контекст без записей (задание «Поправить», решение плана 14)
def auto_split_key(trigger: Literal["conflict", "suspect"], group_request_hashes: Sequence[str]) -> str

# services/auto_split.py
@dataclass(frozen=True)
class _Prepared:
    lineage: Lineage
    plan: SplitPlan
    requests: tuple[RenderedRequest, ...]
    parameters: tuple[SchemaParameterIn, ...]
    rendered: RenderedRequest      # request_hash = ключ
    unit_id: int | None
    trigger: Literal["conflict", "suspect"]
    same_partition: bool

def prepare_auto_split(db, context_id: int, *, level: int | None, settings) -> _Prepared | None
    # без уровня context_id переводится в корень; с уровнем — Lineage.single(context_id);
    # None — родословная неприменима (§5.2)
AskGroupValues = Callable[[RenderedRequest], Mapping[int, ValueAnswer]]
def run_auto_split_job(db, *, claim, prepared: _Prepared | None, ask: AskGroupValues,
                       settings=None, finish=None) -> AutoSplitOutcome
def close_same_partition(db, guard: JobGuard, *, settings) -> AutoSplitOutcome
def lock_split_scope(db, action_id: int) -> None   # строка каталога и корзина записи split
def enqueue_auto_split(db, *, context_id: int, settings, level: int | None = None,
                       revive: bool = False) -> int | None
def auto_split_context(db, *, root_id: int, answers: Mapping[str, Mapping[int, ValueAnswer]],
                       level: int | None, guard: JobGuard, settings=None) -> AutoSplitOutcome
```

- Задание без уровня ставится на корень (`semantic_jobs.context_id = root_id`), с уровнем — на
  контекст записи; `AutoSplitOutcome.reason` получает `same_partition`.
- `render_job_request` для `auto_split`: `JobRender(rendered, without_model=prepared.same_partition)`;
  `complete_without_model` для `auto_split` → `close_same_partition` (решение плана 8).
- Порядок замков — решение плана 13.
- Запись (спека §5.5 шаги 1, 3, 7, 8 и сборка ответов по §5.4): под замками — применимость,
  родословная, план и ключ заново; ключ другой → `input_changed` и задание нового ключа; правила
  будущих частей до любой записи; затем части записей родословной сливаются по убыванию `id`
  записи, правила записей удаляются, корень делится по плану, пишется `split` с `level_basis` и
  `replaces`, прежние записи отмечаются по решению плана 5.
- Исходы ответов шагов 2, 4, 5, 6 и §7 — задача 5; до неё одна итоговая группа у родословной из
  одного контекста ведёт себя как сейчас (`resolved` / `conflict_persists`), у родословной больше
  одного контекста — `not_split / conflict_persists` без записи.

Основание утверждений: спека §5.1–§5.5, §6; критерии 7, 8, 9, 9а, 9в, 10, 12; Review Focus 1, 4, 5.

**Утверждения**
- Критерий 7: деление A корня R дало часть C, деление B поделило C на C и D → `lineage_of` от R, C
  и D даёт `root_id = R`, контексты {R, C, D} и записи {A, B}; запись B, отменённая человеком, в
  родословную не входит, её части — тоже.
- Часть «к делению» после ответа значений ставит задание корню, не себе.
- Критерий 8 (сц. 3): родословная из записей A и B, план от ближайшего даёт две группы по разделам →
  исход `split`; A и B отменены: `undone_by IS NULL`, `undo_decision = {"by": "auto_resplit",
  "action_id": <новая>}`; новая запись `split` — `level_basis = "nearest"`, `replaces = [A, B]`;
  строки разложены по разделам; правила A и B удалены, их бывшие члены — в новых правилах.
- Критерий 9: нет правила для группы → ничего не изменилось (части, правила, значения, записи журнала
  побайтно те же), исход `not_split / no_rule`; исключение внутри записи → то же, транзакция откачена.
- Критерий 9а: человек отменил B с пометкой на C → `enqueue_auto_split` от R, C или D даёт `None`;
  задание, поставленное до пометки, при записи закрывается `not_applicable`, ничего не пишет.
- Review Focus 4: у части D ручной член → родословная неприменима: задание не ставится, поставленное
  ничего не пишет.
- Review Focus 1 (барьер после чтения): ответы получены, затем другая сессия ставит пометку на часть
  и коммитит до записи → ничего не записано. Снятие перечитывания применимости под замками → тест
  падает.
- Критерий 9в: после ответов импорт добавил строку под путь, уже бывший в группе, → ключ тот же,
  запись по новому плану, строка в своей части, `ask` вызван по разу на группу; строка под новым
  редким путём вне первых `MAX_PATHS` путей группы → ключ тот же, ответ применён и к ней; новый путь,
  вошедший в первые десять, → `input_changed`, задание нового ключа `pending`; ключ, вернувшийся к
  прежнему, оживляет отменённое задание (`pending`, `retry_generation + 1`), а не молчит.
- Критерий 10: план совпал с нынешними частями родословной, а тело задания совпадает со словарём
  приватности → `claim_next` закрывает его синтетическим захватом: задание `done`, исход `not_split /
  same_partition`, в `privacy_hold` не уходит, попытки и резерва нет, клиент модели не вызван.
- Ответ подписан отправленным запросом (реальный путь воркера `_run_auto_split_claim` с подставным
  клиентом): барьер после вызовов модели, тела двух групп поменялись местами при прежнем ключе → ответ
  каждого тела записан в ту группу, чей запрос его получил; второго чтения плана до записи нет
  (`prepare_auto_split` вызван воркером один раз до записи). Снятие подписи хэшем (ответы по порядку
  групп) → тест падает.
- Критерий 12 (сц. 9): после записи разбиения задание корню с тем же входом модели не ставится
  (`enqueue_auto_split` → `None`, выполненное не оживлено); после смены текста промпта или ревизии
  схемы — ставится.
- `revive=True` оживляет выполненное задание того же ключа; без него выполненное не оживляется, а
  отменённое с причиной из `_REVIVABLE_CANCEL_REASONS` оживляется.
- «Поправить» на вложенной записи B (решение плана 14): B отменена человеком, как сейчас; задание —
  на контекст C записи B с `split_level`, `basis = "root"`; при записи делится только C, запись A, её
  правила и часть R не изменились; новая запись — `level_basis = "root"`, `replaces` пуст.
- Два действующих деления одного контекста: у C запись B отделила D, затем запись E отделила F;
  «Поправить B» → в плане задания только члены C после слияния D; запись E действует (`undone_at IS
  NULL`), F, её члены и правило E не изменились, новая запись `replaces` пуст.
- Review Focus 5: человек вызывает отмену записи A, пока переделение держит строку каталога и ещё не
  обновило записи → обе транзакции завершаются без `DeadlockDetected`: переделение записано, человек
  получает `409 journal_already_undone`; встречная очередность (человек взял каталог первым) →
  отмена записана, переделение ничего не пишет (пометка «автоделение не трогает»). Снятие нового
  порядка у `undo_action` → тест падает.
- Ключ — функция только тел групп и причины: перестановка групп ключ не меняет, смена `trigger` —
  меняет.

**Имена**
- Заводятся этой задачей: `Lineage`, `lineage_of`, `part_ids`, `auto_split_key`,
  `_Prepared.lineage`, `_Prepared.trigger`, `_Prepared.same_partition`, причина `same_partition`,
  `close_same_partition`, `lock_split_scope`, новая форма `AskGroupValues`.
- Существуют, проверено `grep` 11.12.2026: `prepare_auto_split` — `services/auto_split.py:415`;
  `enqueue_auto_split` — `:525`; `auto_split_context` — `:796`; `run_auto_split_job` — `:1063`;
  `split_locks` — `:1140`; `_part_ids` — `:1136`; `_aggregate` — `:394`; `merge_contexts` —
  `services/context_operations.py:485`; `split_context` — `:272`; `_REVIVABLE_CANCEL_REASONS` —
  `services/semantic_reconcile.py:125`; `resplit_action` — `crud/ai_journal.py:827`; `undo_action` —
  `:770`; `_locked_row` — `:605`; `render_job_request` (ветка `auto_split`) —
  `services/semantic_worker.py:424`; `complete_without_model` — `:1210`; `_run_auto_split_claim` —
  `:1839`.

**Проверка**
- `cd backend && TEST_DATABASE_URL=… uv run pytest -n 0 tests/integration/test_split_lineage.py tests/integration/test_simplify_auto_split.py tests/integration/test_simplify_journal.py tests/integration/test_semantic_queue_hooks_auto_split.py`.
  ДО: файла нет + 132 + 69 + 1. ПОСЛЕ: новый — не меньше 20; прочие — число после правки тестов
  отпечатка (отчёт задачи называет удалённые и заменённые), все зелёные.
- `uv run ruff check .`

### Task 5: исходы ответов — проба, слияние в корень, защита подозрения

**Files**
- Create: `backend/tests/integration/test_split_lineage_outcomes.py`
- Edit: `backend/services/auto_split.py` (`auto_split_context`, `_apply_group_values` `:759`)

**Interfaces**
- Потребляет: задача 4 (`Lineage`, `auto_split_context`, порядок записи отмен), задача 3
  (`is_suspect` по путям контекста, `dismissal_hash`), `resolve_new_value`, `resolve_several`
  (существуют).
- Производит:

```python
ProbeKind = Literal["definite", "off_list", "none", "conflict"]

def _probe_answers(db: Session, *, schema_id: int, context_id: int,
                   answers: Mapping[str, Mapping[int, ValueAnswer]],
                   main: Sequence[int]) -> dict[str, dict[int, ProbeKind]]
    # точка сохранения откатывается всегда (спека §5.5 шаг 2)
def _protected_values(db: Session, lineage: Lineage, schema_id: int) -> dict[int, frozenset[int]]
    # context_id -> ordinal главных с защищённым составным значением (§7)
```

- Исходы: `merge_back` (одна итоговая группа, все главные определённые, родословная больше одного
  контекста) — исход `resolved`, `action_id` записи `merge_back`; причины `not_split`:
  `conflict_persists`, `same_partition` (после ответов), `value_unresolved`,
  `suspect_not_confirmed`.

Основание утверждений: спека §5.5 шаги 2, 4, 5, 6; §7; критерии 9б, 11, 13, 19.

**Утверждения**
- Критерий 9б: родословная из двух частей, три группы ответили `conflict` → ничего не записано,
  `conflict_persists`; ответили одним определённым значением → части слиты в корень, корню значение,
  запись `merge_back` (`replaces`, `value_ids`, `members`), отменённые записи ссылаются на неё
  (`undo_decision.action_id`), исход `resolved`; одним `new` вне списка закрытого параметра → ничего
  не записано, новых значений в списке нет; две группы с разными значениями, одна `off_list` →
  ничего не записано, `value_unresolved`.
- Критерий 11 (сц. 6): итоговые наборы членов после слияния групп совпали с нынешними частями →
  ничего не записано, `same_partition`; повторная постановка с тем же входом задания не создаёт.
- Критерий 13 (сц. 10), причина `"suspect"`: два `none`; два `conflict`; `value` + `none` → значения
  прежние, подсказка `'path_suspect'` снята, `split_suspect_dismissed` записан, в журнале новых
  записей нет, исход `suspect_not_confirmed`; подтверждено (группы ответили разными определёнными
  значениями) → обычная запись `split`.
- Группа ответила `several` с частью вне списка закрытого параметра → не подтверждено, как `none`.
- Причина `"conflict"`, группа `none`, защищённых значений нет → поведение задачи 4 (без новой
  причины).
- Смешанная родословная: часть с `path_conflict` и часть с защищённым составным, группа второй части
  ответила `none` → ничего не записано, составное значение цело, отметок `split_suspect_dismissed`
  нет (причина запуска `"conflict"`).
- Критерий 19: успешное переделение, где ответ группы разрешается слиянием с дублем → в журнале ровно
  одна новая запись `equated`, её `context_id` — итоговая часть; после `value_unresolved` новых
  записей `equated`, `composite`, `value_added` нет и список значений параметра не изменился.
- Снятие отката точки сохранения пробы → тест критерия 19 падает (две записи `equated`).

**Имена**
- Заводятся этой задачей: `ProbeKind`, `_probe_answers`, `_protected_values`, причины
  `value_unresolved`, `suspect_not_confirmed`.
- Существуют, проверено `grep` 11.12.2026: `resolve_new_value` — `services/value_filters.py:362`;
  `resolve_several` — `:400`; `_item_key` — `services/auto_split.py:658`; `_set_hints` — `:1006`;
  `record_action` — `services/ai_journal.py:13`.

**Проверка**
- `cd backend && TEST_DATABASE_URL=… uv run pytest -n 0 tests/integration/test_split_lineage_outcomes.py tests/integration/test_split_lineage.py tests/integration/test_simplify_auto_split.py`.
  ДО: файла нет + отчёт задачи 4. ПОСЛЕ: новый — не меньше 13; прочие — не меньше прежнего, все
  зелёные.
- `uv run ruff check .`

### Task 6: края очереди и разовый разбор

**Files**
- Create: `backend/services/split_backfill.py`, `backend/tests/integration/test_split_queue_edges.py`,
  `backend/tests/integration/test_split_sections_backfill.py`
- Edit: `backend/services/semantic_worker.py` (сравнение `:503`), `backend/services/semantic_decisions.py`
  (`release_privacy_hold` `:514`, `_hold_verdict` `:460`), `backend/cli.py`

**Interfaces**
- Потребляет: задачи 3–5 (`suspect_due`, `lineage_of`, `enqueue_auto_split`, `prepare_auto_split`).
- Производит:

```python
@dataclass(frozen=True)
class SplitSectionsRoot:
    root_id: int
    title: str
    family_title: str
    step: Literal["parts", "glued"]
    groups: tuple[tuple[str, str], ...]   # (заголовок группы, вид правила)

@dataclass(frozen=True)
class SplitSectionsReport:
    roots: tuple[SplitSectionsRoot, ...]
    queued: int                            # 0 без apply

def split_sections(db: Session, *, unit_code: str, apply: bool, settings: Settings) -> SplitSectionsReport
```

- CLI: `catalog-split-sections --unit <код> [--apply]`, `_guard` перед записью.
- Захват: задание `auto_split` с несовпавшим ключом — `cancelled / input_changed` и в той же
  транзакции `enqueue_auto_split` корню (решение плана 9).
- «Отправить»: `auto_split` в `privacy_hold`, нынешний рендер не даёт его `request_hash` →
  `cancelled / stale_hold`, задание корню нынешним ключом, `DecisionConflict(job_changed,
  keep=True)`; удержания других видов — прежний отказ.

Основание утверждений: спека §6 («Захват при несовпадении ключа»), §8, §9; критерии 14, 16;
Review Focus 2.

**Утверждения**
- Критерий 14: удержанное автоделение с ключом, собранным промптом версии 2, → «Отправить»: старое
  `cancelled / stale_hold`, новое `pending` с нынешним ключом; роутер отвечает `409 job_changed`, и
  запись закоммичена (новое задание видно другой сессии).
- Review Focus 2: ждущее задание старого вида (предмет — часть, ключ — прежний отпечаток) → захват
  снимает его `input_changed`, корню поставлено задание нынешнего ключа; захват следующего задания в
  том же цикле не сорван.
- Удержание `context_values` с изменившимся входом → прежний отказ `job_changed` без новой
  постановки.
- Критерий 16: без `--apply` печать называет те же корни, группы и правила, что ставит `--apply`;
  после печати заданий не прибавилось; шаг 2 не создаёт заданий `context_values`; повторный
  `--apply` после неподтверждённой сверки (`split_suspect_dismissed` записан) подсказку не ставит и
  заданий не добавляет.
- Шаг 1 ставит задание корню части «к делению» прежнего деления, а не самой части; два корня одной
  единицы — два задания; контекст другой единицы не затронут.

**Имена**
- Заводятся этой задачей: `SplitSectionsRoot`, `SplitSectionsReport`, `split_sections`, команда
  `catalog-split-sections`.
- Существуют, проверено `grep` 11.12.2026: `release_privacy_hold` — `services/semantic_decisions.py:514`;
  `_hold_verdict` — `:460`; `CODE_JOB_CHANGED` — `:127`; `_run_auto_split_claim` —
  `services/semantic_worker.py:1839`; `_guard` — `cli.py:33`.

**Проверка**
- `cd backend && TEST_DATABASE_URL=… uv run pytest -n 0 tests/integration/test_split_queue_edges.py tests/integration/test_split_sections_backfill.py tests/integration/test_semantic_queue_decisions.py`.
  ДО: файлов нет + 112. ПОСЛЕ: не меньше 5 + не меньше 6 + 112, все зелёные.
- `uv run ruff check .`

### Task 7: «Журнал ИИ» — отмена автоматикой, слияние в корень, уровень от ближайшего

**Files**
- Edit: `backend/crud/ai_journal.py` (`JournalItem` `:100`, `_item` `:359`, `get_journal_item`
  `:573`, `restore_auto`), `backend/services/ai_journal.py` (докстрока видов),
  `backend/tests/integration/test_simplify_journal.py`, `frontend/src/types/domain.ts` (`JournalKind`
  `:4636`, `JournalItem`), `frontend/src/pages/families/labels.ts` (`JOURNAL_KIND_LABEL` `:309`,
  `JOURNAL_KIND_TINT`), `frontend/src/pages/families/JournalCard.tsx` (`levelLabel` `:256`, подпись
  отмены `:390`), `frontend/src/test/fixtures.ts`, `frontend/src/test/handlers.ts`,
  `frontend/src/pages/families/JournalTab.test.tsx`

**Interfaces**
- Потребляет: задачи 4–5 (записи `split` с `level_basis`, `replaces`; `merge_back`; маркер отмены).
- Производит (форма ответа API):

```python
class JournalUndone(TypedDict):
    at: str
    by_email: str | None
    by: Literal["user", "auto_resplit"]
    action_id: int | None          # новая запись split или merge_back
# details записи split: {"level", "level_basis", "parts"}
# details записи merge_back: {"replaces": list[int], "value_ids": list[int], "members_count": int}
```

```ts
export type JournalKind = ... | "merge_back";
undone: { at: string; by_email: string | null; by: "user" | "auto_resplit"; action_id: number | null } | null;
```

Основание утверждений: спека §10; критерий 17; решение плана 11.

**Утверждения**
- API: запись `split`, отменённая автоматикой, → `undone.by = "auto_resplit"`, `undone.action_id` —
  новая запись, `undo.available = false`; отменённая человеком → `by = "user"`, `action_id = null`.
- API: «Вернуть автоматику» на записи, отменённой автоматикой, → `409 journal_undo_not_applicable`;
  «Поправить» на ней → `409 journal_already_undone` (как у любой отменённой).
- API: запись `merge_back` в ленте и в счётчиках видов; `details` — `replaces`, `value_ids`,
  `members_count`; отмены нет.
- API: `details.level_basis` у новой записи — `"nearest"`, у записи без поля — `"root"`.
- Фронт: отменённая автоматикой запись деления — подпись «отменено автоматикой: поделено заново»
  со ссылкой на новую запись либо «отменено автоматикой: разделы ответили одинаково, части слиты» со
  ссылкой на `merge_back`; клик по ссылке открывает ту запись (параметр выбора записи в адресе);
  кнопок «Отменить», «Поправить», «Вернуть автоматику» нет.
- Фронт: запись `merge_back` — «Части слиты обратно: разделы ответили одинаково», позиция,
  значение, число строк, заменённые деления; действий нет.
- Фронт: `level_basis = "nearest"` → «N-й от ближайшего раздела»; диалог «Поправить» предлагает
  уровни от корня и ни один не помечает «(сейчас)».

**Имена**
- Заводятся этой задачей: `JournalUndone`, поля `by`, `action_id`, `level_basis`, `members_count`,
  вид `"merge_back"` во фронте.
- Существуют, проверено `grep` 11.12.2026: `JournalItem` — `crud/ai_journal.py:100`; `_item` —
  `:359`; `get_journal_item` — `:573`; `restore_auto` — `:868`;
  `JOURNAL_KIND_LABEL` — `frontend/src/pages/families/labels.ts:309`; `levelLabel` —
  `JournalCard.tsx:256`; `ENTRY_PARAM` — `JournalTab.tsx:48`.

**Проверка**
- `cd backend && TEST_DATABASE_URL=… uv run pytest -n 0 tests/integration/test_simplify_journal.py` —
  ДО: отчёт задачи 4; ПОСЛЕ: не меньше прежнего + 5, зелёные.
- Из `C:\Users\zhukov_v\Projects\GCA_MVP\frontend`: `npx vitest run src/pages/families/JournalTab.test.tsx` —
  ДО 51; ПОСЛЕ не меньше 55; `npx tsc --noEmit`; `npx eslint src/pages/families`.
- Снимок стенда: «Журнал ИИ» с записью, отменённой автоматикой, и записью `merge_back` — светлая и
  тёмная темы, рядом с подписями спеки §10.

## Команды проверки

- По задаче: указаны в самой задаче.
- По фиче целиком: `just ci` в GitHub Actions; репетиция миграции `0039` вверх-вниз-вверх на
  `gca_dev_d85` командой Global Constraints; разовый разбор м³ без `--apply` на `gca_dev_d85` —
  3 корня, 12 групп (спека §9).

## Финальные документы

Оркестратор, тем же PR, после задачи 7:

- `docs/reference/schema.md` — подсказка `'path_suspect'`, `split_suspect_dismissed`, вид
  `merge_back`, CHECK отмены, `payload` записи `split` (`level_basis`, `replaces`) и `merge_back`;
- `docs/reference/screens.md` — подписи «Журнала ИИ» (спека §10);
- `docs/TECH_DEBT.md` — №85: «ЗАКРЫТО 2026-12 фичей „делить по разделам“» над записью;
- `docs/devlog/2026-12-11-split-by-sections.md` — сделанное, замеры репетиции, отступления от плана.

## Ревью Codex

**Редакция 1 (14:10, 11.12.2026)** — пять замечаний, все приняты после сверки с кодом:

- [P1] Ответ должен быть подписан запросом, который отправил воркер: `_run_auto_split_claim` и
  `run_auto_split_job` читают план дважды (`semantic_worker.py:1860`, `auto_split.py:1081`) —
  решение плана 3, тест в задаче 4.
- [P1] Порядок замков ручной отмены (`_locked_row` раньше каталога, `crud/ai_journal.py:782`) встречен
  порядку переделения — решение плана 13, Review Focus 5, тест в задаче 4.
- [P2] `chapter_level_equals` нужен уровень плана: `choose_rule` получает `level`, `_choose_rules` —
  в задаче 2.
- [P2] «Поправить» расширялся до всей родословной вопреки спеке §1 — решение плана 14.
- [P2] «Уже разделено так же» срабатывало после приватности и резерва — веткой «без модели»
  (`semantic_worker.py:510`), решение плана 8, критерий 10 через `claim_next`.

**Редакция 2 (14:19, 11.12.2026)** — одно замечание, принято:

- [P2] «Поправить» обходом вниз захватывал другое действующее деление того же контекста (E → F) —
  задание с уровнем делит только членов самого контекста, решение плана 14, приёмочный случай в
  задаче 4.
