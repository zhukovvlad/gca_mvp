# План 2 из 2: «Пересмотр семей» — волны

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Спека:** [`docs/superpowers/specs/2026-12-04-reask-only-touched-design.md`](../specs/2026-12-04-reask-only-touched-design.md)
**Дизайн:** [`docs/superpowers/design/2026-12-04-reask-only-touched.md`](../design/2026-12-04-reask-only-touched.md), макет — `mockup.html` в папке дизайна
**План 1:** [`2026-12-06-reask-only-touched-1-pins.md`](2026-12-06-reask-only-touched-1-pins.md), devlog части 1 —
[`docs/devlog/2026-12-07-reask-part1-pins.md`](../../devlog/2026-12-07-reask-part1-pins.md)
**Ветка:** `feat/reask-waves` от `main` (`bac0df8`, часть 1 смержена PR #127)

**Goal:** правка семей единицы сама, после паузы, запускает волну подсказок по охвату Д5.3; ответы
применяются правилом части 1, волна видна в шапке очереди и в сводке, откатывается целиком; кнопка
«Перезапросить единицу» становится «Ревизией единицы», баннер «список семей изменён» уходит.

**Architecture:** миграция `0037` заводит `family_waves` и ссылки задания и попытки на волну. Новый
модуль `services/family_waves.py`: отметка единицы в транзакции правки, план по охвату, запуск со
сверкой только подсказок и исходами по заданию текущего отпечатка, тик (повтор недоприменённых,
запуск, завершение), сводка и откат. `SemanticRunner` получает третью периодическую ветку. Статус
очереди вместо `stale_units` отдаёт `waves`; `config_stale` сужается до состояния `config`. Фронт —
блок «Пересмотр семей», сводка волны, «Ревизия единицы…».

**Tech Stack:** FastAPI, SQLAlchemy 2.0, Alembic, PostgreSQL, pytest; React, TanStack Query,
shadcn/ui, MSW, Vitest.

**Состав плана** (абзац «Разбиение на два плана» плана 1): спека §2.3; остаток §2.4 (`wave_id`,
`wave_generation`, волна попытки, источник `wave`); §6 целиком; остаток §8 (блок волн, сводка,
«Ревизия единицы…», тост черновиков); остаток §3 (уход `stale_units`, `config_stale` только по
`config`). Сверх спеки: тест гонки «присоединение `running` ↔ запись ответа» (просьба Codex из ревью
спеки) и два пункта долга №81 — повтор недоприменённых в тике с отсечкой и запреты при автоделении.

## Global Constraints

- Решение человека сильнее автоматики (`AGENTS.md`, инвариант): ответы волны и ревизии идут через
  `rule_outcome` / `disposition` части 1 и не меняют закреплённое назначение и не назначают
  запрещённую семью (спека §4, §6.6).
- Тело запроса, четыре отпечатка, захват (`claim_next` отменяет `input_changed` при расхождении
  `request_hash`) не меняются (спека §1). Волна планирует только подсказки семьи
  (`kinds={family_suggestion}`); значения и схемы сверяют операции, как сейчас (§6.2).
- Волна владеет поколением задания: задание её, пока `retry_generation = wave_generation`; «Повторить»,
  «Вернуть в разбор» и оживление сверкой `wave_id` не сбрасывают (§2.4).
- Расход и ответы волны считаются по попыткам с её `wave_id`; законченная попытка волну не меняет,
  кроме открытой попытки присоединённого `running` (§2.4).
- `SEMANTIC_WAVE_QUIET_S = 300`, `SEMANTIC_WAVE_TICK_S = 30`, обе `>= 0`; `0` у тика — волны сами не
  запускаются, отметки копятся. В тестах обе `0` (§6.2).
- Замки: волна — `FOR NO KEY UPDATE SKIP LOCKED` (реализация: `KEY SHARE` вставки попытки, спека §6.2); задания — по возрастанию `id`; контексты — через
  `acquire_family_locks`. Арбитр `ON CONFLICT` по выражению с `COALESCE` — `literal_column`, не
  параметр (`docs/insights/batch-larger-than-five.md`).
- Миграция не импортирует код приложения; старые миграции не правятся; `0037` обратима.
- Репозиторий публичный: в тестах и фикстурах — вымышленные данные.
- Тестовая база: `TEST_DATABASE_URL="postgresql+psycopg://postgres@localhost:5459/gca_test"`,
  pytest с `-n 0`. `gca_dev` — только чтение до мержа; обработчик очереди не возобновлять
  (`claim_paused = t`, `manual_relay`).
- Фронтовые тесты — из `C:\…` с заглавной буквой диска.
- Исполнители — Sonnet 5.5 с рассуждением, модель указывается в каждом вызове. Исполнитель гоняет
  только наборы из «Проверки» своей задачи; полный бэкенд и `just ci` гоняет GitHub Actions.
- Проверки по риску (решения пользователя 28.10 и 10.11.2026). Отдельное ревью общим агентом Opus с
  узким брифом, не больше 7 снятий на задачу, — у задач 2–5: конкурентность запуска, тик и
  применение, откат, удаление прежнего перезапроса. Задача 1 — ревью только миграции и отметки
  (живые данные не трогаются, но правки справочника идут через неё). Задача 6 — приёмка
  оркестратором: тесты, `tsc`, `eslint`, снимок стенда рядом с макетом в обеих темах. Итоговое
  ревью — Codex.

## Review Focus

1. Ответ записан, пока волна присоединяет его `running`-задание: ответ, расход и запись журнала
   относятся ровно к одной волне, исход плана с этим согласован — задача 2 (тест гонки в обе
   стороны, проверка снятием замка).
2. Правка семьи в момент, когда тик переводит ждущую волну единицы в `running`: отметка не теряется
   и заводит новую ждущую волну, ошибки уникальности нет; старшая транзакция, отметившая позже, не
   сдвигает `due_at` назад — задача 1.
3. Недоприменённый ответ (публикация прошла, применение нет) не теряется при отсечках повтора:
   предфильтр SQL не отбрасывает ни одного ответа, которому правило дало бы `assign` / `pending` —
   задача 3 (перебор по сетке входов части 1).
4. Откат волны, пока «Повторить» переводит её задание из `error` в `pending`: ответ нового
   поколения не попадает в волну и не перезаписывает закрепления и запреты отката — задача 4
   (транзакции чередуются, снимается правило поколения).
5. После выкатки у пяти единиц (`M`, `M2`, `M3`, `PCS`, `SET` — 8 397 контекстов на `gca_dev`) нет
   точного ответа, а баннер, который их показывал, уходит: состояние остаётся видно списком единиц в
   окне «Ревизия единицы…» и само не запускает платную волну — задачи 5 и 6 (решение плана
   «Переход»).
6. Контекст плана, который в момент запуска держит другая транзакция (вставку задания пропустил
   `_free_parents`), а держатель откатился без сверки: волна его не теряет — задачи 2 и 3.

## Замеры для плана

Сняты 07.12.2026 запросами только на чтение к `gca_dev` (миграция `0036`, `claim_paused = t`);
скрипты — в скретчпаде сессии, в репозиторий не идут.

- Опубликованных ответов без решения с семьёй — 1 425: это то, что `reapply_unapplied` перечитывает
  с рендером каждый проход. Предфильтр SQL задачи 3 (другая семья, уверенность не ниже порога своего
  вида, не закреплено при семье, нет ожидания человека) оставляет 0: все 435 ответов с уверенностью
  от 0,80 — работы ниже порога работ 0,95.
- Охват первой волны по единицам (применимые контексты; без семьи / незакреплённые / закреплённые):
  `M2` 3 333 (832 / 2 465 / 36), `PCS` 2 329 (241 / 2 061 / 27), `SET` 1 806 (143 / 1 630 / 33),
  `M3` 664 (18 / 635 / 11), `M` 359 (74 / 285 / 0), `TON` 97, `MON` 38. Закреплённые первой волной
  берутся все: у старых ответов `context_family_id IS NULL` (спека §6.3). Значит, первая волна
  единицы планирует всю единицу.
- Без ответа на текущий запрос уже сейчас (то, что сегодня показывает баннер): `M2` 3 317, `PCS`
  2 278, `SET` 1 787, `M3` 663, `M` 352; `TON` и `MON` — 0. `config_stale` — нет.

## Структура файлов

- Задача 1 (схема, отметка, настройки): `backend/alembic/versions/2026_12_07_0037-family_waves.py`
  (новый), `backend/services/family_waves.py` (новый), `backend/models.py`, `backend/alembic/env.py`,
  `backend/config.py`, `backend/.env.example`, `backend/tests/conftest.py`,
  `backend/services/work_families.py`; тесты `backend/tests/integration/test_waves_schema.py`,
  `backend/tests/integration/test_waves_mark.py`.
- Задача 2 (запуск): `backend/services/family_waves.py`, `backend/services/semantic_reconcile.py`,
  `backend/services/semantic_worker.py` (`claim_next`); тесты
  `backend/tests/integration/test_waves_launch.py`, `backend/tests/integration/test_waves_race.py`.
- Задача 3 (тик): `backend/services/family_waves.py`, `backend/services/family_change.py`,
  `backend/services/semantic_worker.py`, `backend/services/semantic_runner.py`; тест
  `backend/tests/integration/test_waves_tick.py`.
- Задача 4 (состояние, сводка, откат): `backend/services/family_waves.py`,
  `backend/crud/semantic_queue.py`, `backend/crud/ai_journal.py`, `backend/routers/semantic.py`; тесты
  `backend/tests/integration/test_waves_summary.py`, `backend/tests/integration/test_waves_rollback.py`.
- Задача 5 (ревизия, уход прежнего перезапроса, автоделение): `backend/services/semantic_decisions.py`,
  `backend/services/semantic_reconcile.py` (`estimate_enqueue`), `backend/crud/semantic_queue.py`,
  `backend/services/discovery_drafts.py`, `backend/routers/semantic.py`,
  `backend/services/auto_split.py`, `backend/services/family_pins.py`, `backend/crud/ai_journal.py`;
  тест `backend/tests/integration/test_waves_revision.py`.
- Задача 6 (фронт): `frontend/src/types/domain.ts`, `frontend/src/services/api/domain.ts`,
  `frontend/src/services/queries.ts`, `frontend/src/test/fixtures.ts`, `frontend/src/test/handlers.ts`,
  `frontend/src/pages/families/{SuggestionsHeader,SuggestionsTab,JournalTab,JournalCard,entryParams}.tsx|ts`,
  `frontend/src/pages/families/WavesBlock.tsx` (новый), `frontend/src/pages/families/WaveSummarySheet.tsx`
  (новый), `frontend/src/pages/families/discovery/{DiscoveryBlock,DiscoveryDrafts}.tsx`.
- Финал (оркестратор): см. раздел «Финальные документы».

## Что удаляется, что остаётся

Прежний перезапрос по списку семей уходит целиком; механизмы, которые спека §1 оставляет, остаются.

| Что | Судьба | Задача |
|---|---|---|
| Баннер «<единица>: список семей изменён…» (`testId="banner-stale-unit"`) и кнопка «Перезапросить <единица>…» в `SuggestionsHeader.tsx` | удаляется | 6 |
| `QueueStatus.stale_units`, `HeavyStatusParts.stale_units`, `StaleUnitInfo` (бэкенд и `types/domain.ts`) | удаляются; вместо них `waves: list[WaveInfo]` (шапка) и `revision_units: list[RevisionUnitInfo]` (только окно «Ревизия единицы…», баннера нет) | 4 (`waves`), 5 (замена), 6 |
| `_stale_scan` (`crud/semantic_queue.py:1236`) | заменяется `_coverage_scan`: по единицам — число применимых контекстов без покрывающего задания с текущим `request_hash` (что спросит ревизия), и `config_stale` только по состоянию `config`. Деления «устарел список семей» больше нет | 5 |
| `config_stale`, баннер «Конфигурация изменена…», `preview_config_reask` / `confirm_config_reask`, маршруты `/reask-all*` | остаются (§1); меняется только счёт `config_stale` | 5 |
| `preview_unit_reask` / `confirm_unit_reask`, маршруты `POST /unit-reask/preview`, `POST /unit-reask` | остаются под теми же именами и путями, но становятся «Ревизией единицы»: только подсказки, подтверждение заводит волну `kind=revision` | 5 |
| Источник `unit_reask` удержанных пачек | остаётся (ревизия идёт без потолка, пачек не создаёт, но значение — в CHECK и истории) | — |
| `ActivationOutcome.reask_unit_id`, поле `reask_unit_id` ответа `POST /discovery/{job_id}/activate`, открытие окна перезапроса после активации (`DiscoveryBlock.tsx:180`) | удаляются; после активации — тост «Единица пересмотрится сама после паузы» | 5 (бэкенд), 6 (фронт) |
| Вызов `reapply_unapplied` в `sweep_semantic_queue` | уходит в тик волн; функция остаётся | 3 |
| `_covers_context` | остаётся без изменений (его зовёт `_config_stale_scan`) | — |
| `PreviewDialog` с `kind: "unit"` | остаётся; открывается кнопкой «Ревизия единицы…» в `SuggestionsTab.tsx`, заголовок — «Ревизия единицы …» | 6 |

## Решения плана, которых нет в спеке

Каждое, что меняет контракт спеки, правится в спеке той же веткой (коммит плана); пометка «→ спека
§N».

- **Отметка — пятью операциями справочника.** `mark_unit_edited` вызывают `activate_family`,
  `update_family`, `archive_family`, `merge_families`, `set_unit`. `create_family_from_suggestion` и
  `activate_discovery` отмечают единицу через `activate_family`, который они зовут; отдельного вызова
  нет (одно событие активации — одна запись в `edit_event_ids`). → спека §6.1, примечание к таблице.
- **`event_id` отметки** — id события, которое операция пишет той же транзакцией:
  `family_activated`, `family_updated`, `family_archived`, `family_merged`, `family_updated`
  (смена единицы). `set_unit` пишет один `event_id` в волны обеих единиц.
- **Отметка — одним `INSERT … ON CONFLICT (COALESCE(unit_id, -1)) WHERE status = 'waiting' DO UPDATE`**
  (арбитр — `literal_column("-1")` и `index_where`). Время — `now()` транзакции; `last_edit_at` и
  `due_at` обновляются через `GREATEST(старое, новое)`: старшая транзакция, отметившая позже, их назад
  не сдвигает (Codex). Если тик держит ждущую волну и переводит её в `running`, отметка ждёт его
  коммита и, не найдя конфликта, заводит новую ждущую волну (Review Focus 2).
- **Волна не удаляется, пока на неё ссылаются** (Codex, P2). `semantic_jobs.wave_id` и
  `semantic_job_attempts.wave_id` — `ON DELETE RESTRICT`, а не `SET NULL` спеки: иначе удаление
  обнуляло бы `wave_id` при живом `wave_generation` вопреки CHECK пары, а история расхода волны
  терялась бы. Приложение волн не удаляет. → спека §2.4.
- **`pinned_count`** — восьмой исход плана в `family_waves`: сколько закреплённых задетых контекстов
  вошло в план (макет сводки: «плюс 4 закреплённых, которых касалась правка»). Входит в
  `CK_FAMILY_WAVE_PLAN` вместе с остальными. → спека §2.3, §6.5.
- **Исходы плана считаются по заданию, взятому под замок, — в общем порядке сверки** (Codex, P1).
  Отдельного предварительного замка нет: два набора, каждый отсортированный, дают цикл (старое
  отменённое A с меньшим `id` оживляет обычная сверка, новое B `pending` держит запуск). Вместо этого
  сверка получает `lock_current_suggestions=True`: живые (`pending`, `running`, `privacy_hold`) задания
  подсказок текущего отпечатка входят в тот же единственный `_lock_jobs` `_execute_plan`, что отмены и
  оживления. Классификация после сверки читает задания текущего отпечатка с `populate_existing`.
  Запись ответа (`record_result`) и захват берут ту же строку задания, поэтому ответ, записанный до
  замка, даёт пропуск `answered`, а после — присоединение с переносом открытой попытки (Review
  Focus 1). Перенос — `UPDATE semantic_job_attempts SET wave_id = :wave WHERE job_id = :job AND
  claim_token = :token AND retry_generation = :generation AND finished_at IS NULL` по значениям
  задания под замком: «попытка текущего захвата».
- **Сверка сообщает, что поставила.** `ReconcileReport` получает `suggestion_enqueued_ids`
  (созданные и оживлённые задания подсказок этого вызова) и `suggestion_request_hashes`
  (`context_id → request_hash` применимых контекстов). Так исход `asked` отличается от `attached` без
  второго рендера.
- **Отложенные контексты** (Codex, P1). Контекст плана, у которого после сверки нет задания текущего
  отпечатка (вставку пропустил `_free_parents`: контекст держит другая транзакция, и она не обязана его
  сверить), записывается в `family_waves.deferred_context_ids bigint[] NOT NULL DEFAULT '{}'`. Волна
  с непустым списком не завершается; шаг завершения тика сначала доисполняет список под замком волны
  тем же `launch_wave` по этим контекстам: найденное задание — `attached`, созданное — `asked`,
  неприменимый или архивный контекст из списка уходит без исхода, снова занятый — остаётся. Исходы
  прибавляются к сохранённым. → спека §2.3, §6.2 шаги 3 и 5.
- **Тик — `tick_waves(session_factory, *, settings, now)`**, а не `tick_waves(db)`: шаг 0 по плану 1
  ведёт каждый кандидат в своей сессии, запуск и завершение — каждую волну в своей транзакции. → спека
  §6.2.
- **Отсечка повтора (долг №81).** Шаг 0 берёт ответы, опубликованные раньше `now − SEMANTIC_WAVE_TICK_S`
  (нижняя граница спеки §6.2; верхней нет — старый недоприменённый ответ иначе остался бы скрытым), и
  до рендера отсекает в SQL то, чему правило заведомо не даст `assign` / `pending`: семья ответа
  совпадает с текущей, уверенность ниже порога своего вида или порога нет, назначение закреплено при
  семье, ожидание человека. Запрет и пригодность семьи проверяются как сейчас, в Python. Замер: 1 425
  → 0 на `gca_dev`.
- **Волна в статусе — в дорогих частях.** `waves` считается в `heavy_status_parts` (кэш статуса,
  `SEMANTIC_STATUS_CACHE_TTL_S`), кэш сбрасывается при отметке, запуске, завершении, «Начать сейчас»,
  ревизии и откате (`status_cache.invalidate()`). Обратный отсчёт фронт считает от `due_at` сам;
  свежие числа — в сводке (`GET /waves/{id}` без кэша). → спека §6.4.
- **Разбивка сводки** — каждый ответ волны (предложение, чья попытка несёт `wave_id`) считается один
  раз:
  - решён правилом с записью журнала — по записи: `assigned`, `changed` (без ожидания), `pending`
    (`family_changed` с `via_pending`, ожидание ещё не переключено); отменённые записи не считаются;
  - решён правилом без записи (`auto_accepted` при `RULE_CONFIRM`) — `confirmed`;
  - решён человеком — не входит ни в одну строку исходов, только в `checked`;
  - опубликован без решения: состояние не `current` — `stale`; иначе по `disposition`
    (`auto` — `unapplied`, `no_family` / `objection` — `queued`, остальные — одноимённо).
  → спека §6.5, уточнение.
- **Журнал по волне.** `GET /v1/semantic/journal` принимает `wave_id` (отбор по `payload.wave_id`);
  элемент журнала получает `wave: {wave_id, unit_code} | null` для подписи «· волна м» из макета. →
  спека §7.2, строка API.
- **Ревизия** — `confirm_unit_reask` заводит волну `kind=revision`, `status = running`,
  `due_at = started_at = now()`; источник сверки — прежний `unit_reask`; план — все применимые
  контексты единицы без охвата. Предпросмотр и подтверждение считают только подсказки
  (`kinds={family_suggestion}` в `estimate_enqueue` и `_preview_and_pairs`).
- **Подтверждение ревизии сверяет исполненное с подтверждённым** (Codex, P1). Между проверкой
  `preview_hash` и сверкой запуска может закоммититься правка справочника. После `launch_wave`
  отпечатки поставленных заданий (`suggestion_enqueued_ids` → `(context_id, request_hash)`) обязаны
  входить в набор отпечатков предпросмотра; иначе `DecisionConflict(preview_changed)` до коммита —
  `_deciding` откатывает волну и задания. Подмножество допускается только для работы, появившейся
  после успешной проверки хэша: задание, которое другая операция поставила между проверкой и
  сверкой запуска, ревизия присоединяет (`attached`), и платить пользователь будет не больше
  подтверждённого. Задание, поставленное до проверки, меняет сам хэш (предпросмотр считает платную
  постановку) — это обычный 409 `preview_changed`. Резерв отдельно не сверяется: тело и тарифы
  задаёт тот же отпечаток.
- **Ревизия не откладывает контексты** (Codex, повторное ревью, P1). Доисполнение отложенного
  контекста в тике считает отпечаток заново, и после правки справочника поставило бы платное
  задание, которого человек не подтверждал. Поэтому подтверждение ревизии, у которой после
  `launch_wave` непустой `deferred_context_ids`, отвечает тем же 409 `preview_changed` до коммита:
  волна и задания откатываются, фронт просит новый предпросмотр (держатель контекста к тому
  времени обычно закоммитился). У волны `kind=revision` список поэтому всегда пуст, и шаг
  доисполнения тика ставит задания только волнам `auto`, которые подтверждения не требуют.
  Одобренные отпечатки не хранятся. → спека §6.6.
- **Список единиц для ревизии** (Codex, P2, Review Focus 5). Статус в дорогих частях отдаёт
  `revision_units: [{unit_id, unit_code, unanswered}]` — единицы, где у применимых контекстов нет
  покрывающего задания с текущим `request_hash` (ровно то, что спросит ревизия). Баннера нет: список
  показывает окно «Ревизия единицы…», кнопка несёт число таких единиц. Предпросмотр по выбранной
  единице денег не тратит. → спека §3, §6.6, §8.
- **Переход.** Миграция и выкатка волн не заводят для уже устаревших единиц ни одной волны: волну
  создаёт только правка справочника. Пять единиц без точного ответа (замер выше) переспрашиваются
  «Ревизией единицы…» по решению человека, как и было решено для `M2`. Видно их списком
  `revision_units` в окне ревизии (решение «Список единиц для ревизии»); ответы этих контекстов —
  в очередях с пометкой «прежний список семей» (часть 1). → спека §12, риск.
- **Запреты при автоделении (долг №81).** `_inherit_family` копирует части не только закрепление,
  но и запреты исходного контекста — тем же `action_id`, `created_by` и `created_at`, с событием
  `context_family_ban_set` у части; вложенное деление копирует так же, владелец прежний. Часть —
  подмножество содержимого исходного контекста, и возражение человека против семьи к ней относится.
  «Вернуть автоматику» той записи снимает все запреты с её `action_id`: `_restore_family` вместо
  `_delete_ban` по контексту записи зовёт новый `remove_bans_of_action(db, action_id, *, actor_id)`
  (`services/family_pins.py`), который берёт контексты этих запретов одним `acquire_family_locks` по
  возрастанию `id` и удаляет каждый с событием. Запрет той же семьи, которым после `set_ban` владеет
  другая запись, не трогается (Codex, P2). → спека §5.1 и §5.4.
- **Деление и снятие запретов сериализуются замком исходного контекста** (Codex, повторное ревью,
  P2). `_inherit_family` вызывается в `auto_split_context` под `FOR UPDATE` исходного контекста
  (`_acquire_domain_locks`) и читает его запреты там же, внутри функции, а не до замков. Тогда
  деление, ждавшее замка, после коммита снятия видит запрет уже удалённым и ничего не копирует.
  Обратный порядок: снятие прочитало набор, деление закоммитило новую часть до того, как снятие
  взяло замки. Поэтому `remove_bans_of_action` после захвата перечитывает контексты с этим
  `action_id`; новые — части деления, уже закоммиченного, — берёт следующим вызовом
  `acquire_family_locks` и перечитывает снова, пока набор не перестанет расти. Набор конечен:
  деление контекста, уже взятого под замок, ждёт снятия, а значит, новых частей от него не будет.
  Удаляет снятие только после того, как набор устоялся.
- **Запись журнала — `FOR NO KEY UPDATE`** (Codex, третье ревью, P1). `_locked_row`
  (`crud/ai_journal.py:567`) берёт запись `FOR UPDATE`, затем отмена и «Вернуть автоматику» ждут
  контекст. Деление, которое держит этот контекст, пишет части `family_pin_action_id = X` (уже в
  части 1) и запрет с `action_id = X` (план 2). Проверка внешнего ключа берёт `KEY SHARE` на
  записи X, а это несовместимо с `FOR UPDATE`, и получается цикл. `_locked_row` переходит на
  `FOR NO KEY UPDATE` (`with_for_update(key_share=True)`) для всех трёх входов: отмены, повторного
  деления и «Вернуть автоматику». Ни один из них не меняет `id` записи и не удаляет её. Такой замок
  по-прежнему сериализует конкурирующие отмены и возвраты, а с проверкой внешнего ключа
  совместим. Это исправляет и цикл части 1 (копирование закрепления).
- **Откат** берёт контексты всех своих записей одним `acquire_family_locks` по возрастанию `id`,
  затем задания волны `FOR UPDATE` по возрастанию `id`, затем пересчитывает набор и хэш; отмены — в
  порядке убывания `id` записи. Кэш статуса сбрасывается.
- **`policy_version`** — константа `WAVE_POLICY_VERSION = 1` в `services/family_waves.py`.
- **Номер миграции** — `0037`, файл датирован днём написания.

## Задачи

Числа тестов сняты 07.12.2026 на `bac0df8` сбором `--collect-only` (бэкенд) и `npx vitest list`
(фронт) с кодом 0. «Файла нет» — файл создаётся задачей.

### Task 1: схема `0037`, отметка единицы, настройки

**Files**
- Create: `backend/alembic/versions/2026_12_07_0037-family_waves.py`, `backend/services/family_waves.py`,
  `backend/tests/integration/test_waves_schema.py`, `backend/tests/integration/test_waves_mark.py`
- Edit: `backend/models.py` (новая модель `FamilyWave`; `SemanticJob` `:2657` — `wave_id`,
  `wave_generation`; `SemanticJobAttempt` `:2788` — `wave_id`; `ReconcileBatchSource` `:2496` —
  `wave`), `backend/alembic/env.py` (`RAW_SQL_INDEXES` `:61`), `backend/config.py` (рядом с
  `SEMANTIC_SWEEP_INTERVAL_S` `:88`), `backend/.env.example` (`:45`–`:53`), `backend/tests/conftest.py`
  (`os.environ.setdefault` обеих настроек в `"0"`), `backend/tests/unit/test_semantic_queue_settings.py`
  (список `:34`), `backend/services/work_families.py` (`update_family` `:339`, `activate_family` `:511`,
  `set_unit` `:989`, `archive_family` `:1088`, `merge_families` `:1238`)

**Interfaces**
- Производит:

```python
# models.py
FAMILY_WAVE_STATUSES = ("waiting", "running", "done", "cancelled")
FAMILY_WAVE_KINDS = ("auto", "revision")

class FamilyWave(Base):  # __tablename__ = "family_waves"
    id: int; unit_id: int | None; status: str; kind: str
    created_at: datetime; last_edit_at: datetime; due_at: datetime
    started_at: datetime | None; finished_at: datetime | None
    edit_event_ids: list[int]; policy_version: int
    planned_count: int | None; asked_count: int | None; attached_count: int | None
    pinned_count: int | None; skipped_answered: int | None; skipped_error: int | None
    skipped_declined: int | None; deferred_context_ids: list[int]

class SemanticJob:         # новые: wave_id: int | None; wave_generation: int | None
class SemanticJobAttempt:  # новый: wave_id: int | None
class ReconcileBatchSource:  # + wave = "wave"

# services/family_waves.py
WAVE_POLICY_VERSION = 1
def mark_unit_edited(db: Session, unit_id: int | None, event_id: int, *, settings: Settings) -> int
    # id ждущей волны единицы; due_at = now() + SEMANTIC_WAVE_QUIET_S
```

- Ограничения (спека §2.3 с `pinned_count`): `CK_FAMILY_WAVE_STATUS`, `CK_FAMILY_WAVE_KIND`,
  `CK_FAMILY_WAVE_TIMES`, `CK_FAMILY_WAVE_PLAN` (семь исходов заданы ⇔ `started_at` задан, и
  `planned_count = asked_count + attached_count`), частичный уникальный
  `uq_family_waves_unit_waiting` на `COALESCE(unit_id, -1) WHERE status = 'waiting'` (сырой SQL,
  `RAW_SQL_INDEXES`); `semantic_jobs.wave_id` и `semantic_job_attempts.wave_id` — FK `ON DELETE
  RESTRICT` с индексами; CHECK `ck_semantic_jobs_wave_generation`: `wave_generation` задан ⇔ `wave_id`
  задан; CHECK источника пачек пересоздаётся с `wave`; `deferred_context_ids bigint[] NOT NULL
  DEFAULT '{}'` (заполняет задача 2).
- Настройки: `SEMANTIC_WAVE_QUIET_S: int = Field(300, ge=0)`, `SEMANTIC_WAVE_TICK_S: int =
  Field(30, ge=0)`.

**Имена**
- Заводит: всё из блока выше, файл миграции, `CK_FAMILY_WAVE_*`, `uq_family_waves_unit_waiting`.
- Существуют (проверено `grep` 07.12.2026): `record_event` — `services/semantic_events.py:369`;
  события `family_updated` / `family_activated` / `family_archived` / `family_merged` пишутся в
  `services/work_families.py:497`, `:613`, `:1140`, `:1456`, смена единицы — `:1076`;
  `activate_discovery` — `services/discovery_drafts.py:377` (зовёт `activate_family` `:506`);
  `create_family_from_suggestion` — `services/semantic_decisions.py:359`; `_scratch_alembic` —
  `tests/integration/test_work_variants_schema.py`; образец миграции — `alembic/versions/2026_12_06_0036-family_pins.py`;
  арбитр с `literal_column` — `_job_conflict_arbiter`, `services/semantic_reconcile.py:1711`.

Основание утверждений: спека §2.3, §2.4, §6.1, §6.2 (настройки); критерий 7 (перенос `due_at`);
Review Focus 2.

**Утверждения**
- Схема: каждый CHECK отвергает свой запрещённый случай и пропускает разрешённые (статус и вид вне
  множества; `started_at` при `waiting`; без `started_at` при `running`; `finished_at` при `running`;
  исходы при `waiting`; шесть из семи исходов; `planned ≠ asked + attached`). Вторая ждущая волна
  единицы — нарушение уникальности, в том числе у `unit_id IS NULL`; ждущая рядом с `running` той же
  единицы — проходит. `wave_generation` без `wave_id` — отказ. Удаление волны, на которую ссылается
  задание или оплаченная попытка, — отказ внешнего ключа, ссылки на месте; волна без ссылок
  удаляется. Пачка с источником `wave` принимается.
- Миграция: `upgrade` на пустой базе, `downgrade` → `upgrade` чистые; после `downgrade` таблицы и
  столбцов нет, CHECK источника — прежний.
- Отметка по таблице спеки §6.1 и решению плана: `activate_family` — всегда; `update_family` активной
  семьи с другим `title` или `definition` — да, только с категорией — нет, черновика — нет;
  `archive_family` активной — да, черновика — нет; `merge_families` — единица цели; `set_unit`
  активной — обе единицы, один `event_id` в обеих волнах, черновика — нет;
  `create_family_from_suggestion` и `activate_discovery` (две семьи) — одна ждущая волна единицы, в
  `edit_event_ids` — события активации по порядку.
- Повторная отметка той же единицы: волна та же, `last_edit_at` и `due_at` сдвинуты на
  `now() + SEMANTIC_WAVE_QUIET_S` (настройка задана в тесте не нулём), событие дописано в конец.
- Старшая транзакция (начата раньше, `now()` меньше) отмечает единицу после коммита более свежей
  отметки: `last_edit_at` и `due_at` не уменьшились, событие дописано.
- Десять отметок подряд в одной сессии для `unit_id = None` и для единицы `X` (подготовленный план
  psycopg после пятого вызова) — по одной ждущей волне на каждую, десять событий.
- Две параллельные транзакции отмечают одну единицу (потоки, второй ждёт на замке —
  `pg_stat_activity.wait_event_type = 'Lock'`): одна ждущая волна, оба события.
- Review Focus 2: параллельная транзакция держит ждущую волну единицы `FOR UPDATE` и переводит её в
  `running` (сырой `UPDATE` с исходами); отметка в это время ждёт, после коммита создаёт новую
  ждущую волну со своим событием; у `running` событий не прибавилось; исключения нет.
- Отметка при `SEMANTIC_WAVE_TICK_S = 0` тоже пишет волну (копится).

**Проверка**
- `cd backend && uv run pytest -n 0 tests/integration/test_waves_schema.py tests/integration/test_waves_mark.py tests/integration/test_work_families.py tests/integration/test_semantic_queue_schema.py tests/integration/test_catalog_discovery_activate.py tests/unit/test_semantic_queue_settings.py`.
  ДО: два новых — файлов нет; 138 + 95 + 61; `test_semantic_queue_settings.py` — снять `--collect-only`
  до правки. ПОСЛЕ: новые — не меньше 22 вместе, прочие — не меньше прежнего, все зелёные.
- `uv run alembic upgrade head` на тестовой базе; `uv run ruff check .`

- [ ] Тесты схемы и отметки (красные) → модели, миграция, настройки, `mark_unit_edited`, пять точек
  отметки → зелёные → коммит.

### Task 2: запуск волны — план, исходы, присоединение, гонка с записью ответа

**Files**
- Create: `backend/tests/integration/test_waves_launch.py`, `backend/tests/integration/test_waves_race.py`
- Edit: `backend/services/family_waves.py`, `backend/services/semantic_reconcile.py`
  (`ReconcileReport` `:183`, `_Plan` `:358`, `_plan_suggestions` `:510`, `_plan_all` `:1415`,
  `_execute_plan` `:1913` с `_lock_jobs` `:1925`, `_insert_job_rows` `:1728`, `_create_jobs` `:1826`,
  `reconcile_semantic_jobs` `:2014`), `backend/services/semantic_worker.py`
  (`claim_next` `:458`, создание попытки `:555`–`:565`)

**Interfaces**
- Потребляет: задачу 1 (`FamilyWave`, `wave_id`, `wave_generation`, `mark_unit_edited`).
- Производит:

```python
# semantic_reconcile.py
ALL_RECONCILE_KINDS: frozenset[SemanticJobKind]  # family_suggestion, context_values, family_schema
def reconcile_semantic_jobs(db, context_ids, *, cap, source, import_job_id=None,
                            values_barrier=False,
                            kinds: frozenset[SemanticJobKind] = ALL_RECONCILE_KINDS,
                            lock_current_suggestions: bool = False) -> ReconcileReport
    # lock_current_suggestions: живые задания подсказок текущего отпечатка входят
    # в тот же единственный _lock_jobs, что отмены и оживления
@dataclass(frozen=True)
class ReconcileReport:  # + два поля с умолчаниями в конце
    suggestion_enqueued_ids: frozenset[int] = frozenset()
    suggestion_request_hashes: Mapping[int, str] = field(default_factory=dict)

# family_waves.py
@dataclass(frozen=True)
class WavePlan:
    context_ids: tuple[int, ...]       # по возрастанию
    pinned_ids: frozenset[int]         # закреплённые задетые из context_ids

@dataclass(frozen=True)
class LaunchOutcome:
    asked: int; attached: int; pinned: int
    skipped_answered: int; skipped_error: int; skipped_declined: int

def pinned_touched(material: ContextRequestMaterial, last: FamilySuggestion | None,
                   current_family_id: int) -> bool       # §6.3, по снимку кандидатов
def plan_wave(db: Session, wave: FamilyWave) -> WavePlan  # kind=revision — без охвата
def launch_wave(db: Session, wave: FamilyWave, plan: WavePlan, *, source: str) -> LaunchOutcome
    # волна уже под FOR UPDATE у вызывающего; пишет исходы, started_at, статус running|done
def start_due_waves(session_factory: Callable[[], Session], *, settings: Settings,
                    now: datetime) -> int   # число запущенных; каждая волна — своя транзакция
```

- `claim_next`: попытка получает `wave_id = job.wave_id`, если `job.retry_generation ==
  job.wave_generation`, иначе `NULL` (§2.4).
- `launch_wave` по шагам: (1) `reconcile_semantic_jobs(plan.context_ids, cap=NO_CAP, source=source,
  kinds=frozenset({family_suggestion}), lock_current_suggestions=True)` — замки на все задания,
  которые запуск или сверка тронут, берутся одним запросом по возрастанию `id`; (2) задания текущего
  отпечатка (`suggestion_request_hashes`) с `populate_existing`, исход по таблице §6.2 шаг 3; `asked`
  / `attached` получают `wave_id` и `wave_generation = retry_generation`; у `attached` в `running` —
  перенос попытки текущего захвата (решение плана, по `claim_token` и `retry_generation`); контекст
  без задания текущего отпечатка — в `deferred_context_ids`; (3) исходы прибавляются к сохранённым,
  при первом запуске — `started_at = now()`, `policy_version`, статус `running`; при `planned = 0` и
  пустом `deferred_context_ids` — сразу `done` с `finished_at`.
- «Последний ответ» контекста для `pinned_touched` — предложение с наибольшим `id`, чьё задание не
  `cancelled`. Текущий список — `material.candidates`; сравнение записей — по `id`, `title`,
  `unit_code`, `definition` со снимком `candidates_snapshot`.

**Имена**
- Заводит: всё из блока выше.
- Существуют (проверено `grep` 07.12.2026): `NO_CAP` — `services/semantic_reconcile.py:111`;
  `_plan_suggestions` — `:510`; `_split_jobs` — `:1404`; `_free_parents` — `:1766`; `_revive_jobs` —
  `:1616`; `prepare_contexts` — `:204`; `load_request_material`, `is_applicable`,
  `ContextRequestMaterial`, `CandidateFamily` — `services/semantic_request.py:256`, `:233`, `:152`,
  `:141`; `record_result` — `services/semantic_worker.py:713` (замок задания `_lock_job` `:585`);
  `_next_pending_job` (`FOR UPDATE SKIP LOCKED`) — `:291`; `recover_semantic_jobs` —
  `services/semantic_runner.py:33`; `retry_job` — `services/semantic_decisions.py:668`;
  `revive_answered_suggestion_job` — `services/semantic_reconcile.py:1670`.

Основание утверждений: спека §2.4, §6.2 шаги 1–4, §6.3; критерии 3, 6, 15, 24, 25, 27, «Дополнительно»
(закреплённый незадетый, `unit_id NULL`); Review Focus 1.

**Утверждения**
- План (§6.3): без семьи и незакреплённые — в плане; закреплённый со снимком, совпадающим с текущим
  списком, — нет; закреплённый задет по каждому условию — `context_family_id` другой или `NULL`, её
  нет в списке или запись отличается, `answered_family_id` нет в списке или запись отличается,
  «нужна новая семья» и в списке появился новый `id`, ответа нет. Неприменимые и архивные — нет.
  `kind=revision` берёт все применимые, закреплённые незадетые тоже.
- Критерий 24: правка семьи закреплённого контекста начата (транзакция открыта), захват
  отрендерил старый список, правка закоммичена, ответ записан → следующая волна контекст берёт. То же
  для предложенной семьи, для слияния и для «нужна новая семья» после активации.
- Критерий 27 — четыре случая спеки (слияние A→B при неизменной B; ответ с `answered_family_id = A`;
  семья C без слияний — не задет; `context_family_id IS NULL` — задет).
- Критерий 25 — задание текущего отпечатка до запуска: `pending`, `running`, `privacy_hold` от другой
  операции → `attached`, `wave_id` новой волны, входит в `planned_count`; `error` → `skipped_error`,
  `wave_id` нет; `cancelled/privacy_declined` → `skipped_declined`, не оживлено; `done` →
  `skipped_answered`; созданное и оживлённое (`cancelled/input_changed`) → `asked`, у оживлённого
  `wave_generation` = новое `retry_generation`. `planned = asked + attached`; `pinned_count` — число
  закреплённых задетых в плане.
- Критерии 3 и 15: ответ ниже порога у контекста без семьи (в очереди) и ответ, ушедший в отбор
  «ИИ сомневается», — пропуск `answered` следующей волной, нового задания нет.
- Критерий 6: после активации новой семьи и после расширения определения незакреплённый контекст с
  семьёй в плане и получает `asked`.
- Волна планирует только подсказки: контекст, которому нужны значения, задания значений от волны не
  получает; задания старого отпечатка `pending` / `privacy_hold` отменены `input_changed` /
  `stale_hold`.
- Поколение (§2.4): захват задания волны пишет в попытку `wave_id` волны; после `retry_job`,
  `revive_answered_suggestion_job` и оживления сверкой — `NULL`, а `wave_id` задания не сброшен;
  `recover_semantic_jobs` `wave_id` и `wave_generation` не меняет.
- `start_due_waves`: ждущие с `due_at <= now` запускаются по возрастанию `due_at`, будущие не
  трогаются; волна, взятая другой транзакцией (`SKIP LOCKED`), пропускается; сбой одной волны
  логируется, волна остаётся `waiting`, следующая запускается. Волна с `unit_id NULL` — так же.
- Review Focus 1, тест гонки в `test_waves_race.py` (два потока, ожидание — по
  `pg_stat_activity.wait_event_type = 'Lock'` нужного `pid`, барьер — на `after_cursor_execute`):
  - **запись первой:** `record_result` взял замок задания и остановлен; запуск волны ждёт; запись
    коммитится → исход `skipped_answered`, `attached = 0`, `wave_id` задания `NULL`, `wave_id` попытки
    прежний, волна `done`;
  - **волна первой:** запуск взял замки заданий и остановлен; `record_result` ждёт; запуск коммитится
    → `attached = 1`, открытая попытка получила `wave_id` волны; после записи и применения запись
    журнала — в задаче 3, здесь — `wave_id` закрытой попытки равен волне.
  - Снятия (обязательны, результат — в отчёте задачи): без живых заданий текущего отпечатка в наборе
    замков (`lock_current_suggestions` игнорируется) падает «запись первой»; без переноса открытой
    попытки падает «волна первой».
- Порядок замков (Codex, P1): у контекста старое задание A `cancelled/input_changed` (меньший `id`,
  отпечаток снова текущий — возврат A→B→A) и новое B `pending`; запуск волны и обычная сверка того же
  контекста в двух потоках, каждый остановлен после чтения плана (барьер на `after_cursor_execute`),
  затем отпущены вместе → оба завершаются без `DeadlockDetected` за таймаут, A оживлено ровно один раз,
  B отменено `input_changed`. Снятие: предварительный `FOR UPDATE` живых заданий отдельным запросом
  до сверки — тест ловит взаимоблокировку.
- Отложенный контекст (Codex, P1, Review Focus 6): транзакция держит контекст плана (`acquire_family_locks`),
  запуск проходит — `_free_parents` пропускает вставку, контекст в `deferred_context_ids`, исхода нет,
  волна `running`; держатель откатывается без сверки; доисполнение (`launch_wave` по списку) создаёт
  ровно одно задание, исход `asked`, список пуст. Вариант: держатель сам сверил контекст — доисполнение
  находит его задание, исход `attached`, второго задания нет.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/integration/test_waves_launch.py tests/integration/test_waves_race.py tests/integration/test_semantic_queue_worker.py tests/integration/test_semantic_queue_decisions.py tests/integration/test_semantic_queue_runner.py`.
  ДО: два новых — файлов нет; 75 + 112 + 27. ПОСЛЕ: новые — не меньше 30 вместе, прочие — не меньше
  прежнего, все зелёные.
- `uv run ruff check .`

- [ ] Тесты (красные) → `kinds` и поля отчёта сверки, `plan_wave`, `launch_wave`, `start_due_waves`,
  `wave_id` попытки при захвате → зелёные → снятия гонки → коммит.

### Task 3: тик волн — повтор недоприменённых, завершение, фоновая ветка, журнал

**Files**
- Create: `backend/tests/integration/test_waves_tick.py`
- Edit: `backend/services/family_waves.py`, `backend/services/family_change.py`
  (`_load_candidates` `:1136`, `unapplied_suggestion_ids` `:1208`, `_record_family_action` `:950`),
  `backend/services/semantic_worker.py` (`reapply_unapplied` `:1534`, `sweep_semantic_queue` `:1562`),
  `backend/services/semantic_runner.py` (`SemanticRunner` `:60`, `_sweep_if_due` `:105`, `_loop`)

**Interfaces**
- Потребляет: задачи 1–2 (`start_due_waves`, `wave_id` попытки).
- Производит:

```python
# family_change.py
def unapplied_suggestion_ids(db: Session, thresholds: Thresholds, *,
                             published_before: datetime | None = None,
                             wave_id: int | None = None) -> list[int]
    # SQL-предфильтр (решение плана «Отсечка повтора») + прежняя проверка в Python;
    # wave_id — только ответы, чья попытка несёт эту волну

# semantic_worker.py
def reapply_unapplied(session_factory, *, settings: Settings,
                      published_before: datetime | None = None) -> int

# family_waves.py
@dataclass(frozen=True)
class TickReport:
    reapplied: int; started: int; finished: int
def finish_waves(session_factory, *, settings: Settings) -> int   # running → done по §6.2 шаг 5
def tick_waves(session_factory, *, settings: Settings, now: datetime) -> TickReport
    # шаг 0 (reapply_unapplied с published_before = now - TICK_S), запуск, завершение;
    # каждая часть — в своём try, сбой части логируется и не мешает следующей

# semantic_runner.py
class SemanticRunner:
    def _waves_if_due(self) -> None   # как _sweep_if_due: свой замок и срок; TICK_S <= 0 — ничего
```

- `sweep_semantic_queue` снова из двух частей (схемы, значения); `reapply_unapplied` больше не зовёт.
- `_record_family_action`: `payload.wave_id` = `wave_id` попытки ответа (`suggestion.attempt_id`).
- Завершение: волна `running` под `FOR UPDATE SKIP LOCKED` сначала доисполняет непустой
  `deferred_context_ids` (`launch_wave` по списку, задача 2), затем получает `done` и `finished_at`,
  если список пуст, у неё нет заданий (`wave_id = волна` и `retry_generation = wave_generation`) в
  `pending` / `running` и нет `unapplied_suggestion_ids(..., wave_id=волна)`. `privacy_hold` и
  `error` не держат.

**Имена**
- Заводит: `TickReport`, `finish_waves`, `tick_waves`, `_waves_if_due`, параметры `published_before`,
  `wave_id`.
- Существуют (проверено `grep` 07.12.2026): `apply_publication_rules` — `services/family_change.py`
  (зовёт `_apply_rules_locked`); `thresholds_from` — `services/semantic_worker.py`; `threshold_for` —
  `services/family_change.py:790`; `rule_outcome` — `services/family_change.py`; `IDLE_INTERVAL_S` —
  `services/semantic_runner.py:30`; тест прохода — `tests/integration/test_semantic_queue_sweep.py`
  (`_runner` `:474`); тест повтора части 1 —
  `tests/integration/test_reask_disposition.py` (`SEMANTIC_SWEEP_INTERVAL_S` `:795`).

Основание утверждений: спека §4.2 (`auto` не конечно), §6.2 шаги 0 и 5, §7.1; критерии 7, 18, 19, 28
(журнал нового поколения); долг №81 п. 1; Review Focus 3.

**Утверждения**
- Review Focus 3, перебор по сетке входов `test_reask_disposition.py` (с семьёй и без, закреплён,
  запрет, ожидание человека / автоматика / нет, уверенность выше и ниже порога, порог `None`, семья
  годится / нет, ответ — своя, другая, «нужна новая»): каждый ответ с `rule_outcome ∈ {ASSIGN,
  PENDING}` проходит предфильтр; `unapplied_suggestion_ids` равен прежнему результату (без
  предфильтра) на всей сетке. Ответ, опубликованный позже `published_before`, не берётся.
- Критерий 19: ответ записан и опубликован, применение не состоялось (правила не вызваны) →
  `disposition = auto`, волна `running`, `finish_waves` её не завершает → `tick_waves` применяет ответ
  один раз, запись журнала одна, `payload.wave_id` — волна, волна `done`; второй тик ничего не меняет.
  Вариант: между публикацией и тиком правят справочник → ответ не `current`, тик его не применяет,
  старая волна `done`, контекст в плане новой волны.
- Отказ применения в тике (подмена правила исключением для одного `suggestion_id`): ответ остаётся,
  волна `running`, второй ответ применён, в логе — `suggestion_id`.
- Критерий 18: волна 1 в работе, её задание в `privacy_hold` → правка семьи → тик после паузы
  запускает волну 2; удержание волны 1 снято `stale_hold`; новое задание при захвате снова проходит
  приватность; волна 1 завершается и волну 2 не держит. То же с `pending` старого отпечатка при
  бюджетной паузе: волна 2 снимает его `input_changed`, ждать конца паузы не нужно.
- Критерий 7: правка при идущей волне — её неотправленное задание отменено захватом
  (`input_changed`), отправленное доработало, ответ сохранён в состоянии `family_list` и автоматически
  не применён; следующая волна стартует после паузы, не раньше (`due_at` в будущем — тик её не
  трогает).
- Журнал (§7.1): ответ поколения волны — `payload.wave_id` волны; ответ после `retry_job` и после
  `revive_answered_suggestion_job` — `null`.
- Завершение: `privacy_hold` и `error` волну не держат; `pending` и `running` её поколения держат;
  задание, ушедшее в новое поколение, — не держит; непустой `deferred_context_ids` держит, пока
  контекст занят, и отпускает после доисполнения (Review Focus 6, сквозь `tick_waves`: новых правок
  нет, очередной тик создаёт ровно одно задание).
- `SemanticRunner` (подменные часы, как в `test_semantic_queue_sweep.py`): первый вызов
  `_waves_if_due` только назначает срок; по сроку тик вызывается одним потоком; `TICK_S = 0` — тика
  нет; исключение тика поток не убивает. `sweep_semantic_queue` при недоприменённом ответе его не
  применяет (повтор — только в тике).

**Проверка**
- `cd backend && uv run pytest -n 0 tests/integration/test_waves_tick.py tests/integration/test_reask_disposition.py tests/integration/test_reask_journal.py tests/integration/test_semantic_queue_sweep.py tests/integration/test_semantic_queue_runner.py`.
  ДО: новый — файла нет; 57 + 33 + 22 + 27. ПОСЛЕ: новый — не меньше 16; прочие — не меньше прежнего
  (тесты повтора через `sweep_semantic_queue` в `test_reask_disposition.py` переносятся на
  `tick_waves` — список в отчёте задачи), все зелёные.
- `uv run ruff check .`

- [ ] Тесты (красные) → предфильтр и отсечка, тик, завершение, ветка опросчика, `wave_id` журнала,
  уход повтора из прохода → зелёные → коммит.

### Task 4: состояние в статусе, сводка, «Начать сейчас», откат волны

**Files**
- Create: `backend/tests/integration/test_waves_summary.py`, `backend/tests/integration/test_waves_rollback.py`
- Edit: `backend/services/family_waves.py`, `backend/crud/semantic_queue.py` (`QueueStatus` `:214`,
  `HeavyStatusParts` `:231`, `heavy_status_parts` `:1305`, `queue_status` `:1316`),
  `backend/crud/ai_journal.py` (`list_journal` `:444`, `_item` `:348`, `family_action_locks` `:216`,
  `undo_action` `:724`), `backend/routers/semantic.py` (`/status` `:1431`, `/journal`, новые
  маршруты волн), `backend/services/status_cache.py` (без правок; вызовы `invalidate()` — в
  `family_waves.py`)

**Interfaces**
- Потребляет: задачи 1–3.
- Производит:

```python
class WaveCounts(TypedDict):
    requests: int; cost_usd: str; checked: int; pinned: int
    assigned: int; changed: int; pending: int
    queued: int; queued_no_family: int; queued_objection: int
    doubt: int; yielded: int; unfit: int; confirmed: int; unapplied: int; stale: int
    asked: int; attached: int; skipped_answered: int; skipped_error: int; skipped_declined: int
    budget_wait: int; held: int

class WaveInfo(TypedDict):      # спека §6.4
    wave_id: int; unit_id: int | None; unit_code: str | None
    kind: Literal["auto", "revision"]; state: Literal["waiting", "running", "budget", "done"]
    last_edit_at: str; due_at: str; started_at: str | None; finished_at: str | None
    planned: int | None; answered: int; counts: WaveCounts

class WaveEdit(TypedDict):
    event_id: int; event_type: str; family_id: int; family_title: str; created_at: str

class WaveRollbackState(TypedDict):
    allowed: bool; reason: Literal["not_done", "running", "held", "unapplied"] | None; count: int

class WaveSummary(WaveInfo):
    edits: list[WaveEdit]; rollback: WaveRollbackState; undoable: int

def wave_counts(db: Session, waves: Sequence[FamilyWave]) -> dict[int, WaveCounts]
def wave_infos(db: Session, *, now: datetime) -> list[WaveInfo]  # последняя по единице за 7 дней
def wave_summary(db: Session, wave_id: int) -> WaveSummary
def start_wave_now(db: Session, wave_id: int, *, actor_id: int) -> FamilyWave
def rollback_preview(db: Session, wave_id: int) -> dict   # {undone, locked_human, locked_later_ai,
                                                          #  locked_state_changed, preview_hash}
def rollback_wave(db: Session, wave_id: int, *, preview_hash: str, actor_id: int) -> dict
    # {undone, locked_human, locked_later_ai, locked_state_changed}
```

- Маршруты (admin): `GET /v1/semantic/waves/{id}` → `WaveSummary`; `POST /v1/semantic/waves/{id}/start-now`
  (не `waiting` — 409 `wave_not_waiting`); `POST /v1/semantic/waves/{id}/rollback/preview`;
  `POST /v1/semantic/waves/{id}/rollback` с `{preview_hash}`. Отказы отката: 409 `wave_rollback_busy`
  с `{reason, count}`, 409 `preview_changed`. Нет волны — 404 `wave_not_found`.
- `QueueStatus.waves` и `HeavyStatusParts.waves: list[WaveInfo]` — рядом со `stale_units` (удалит
  задача 5). `state = budget` — `running` при действующей `budget_pause` или
  `spent_last_24h >= SEMANTIC_DAILY_BUDGET_USD`.
- `GET /v1/semantic/journal?wave_id=` — отбор по `payload.wave_id`; элемент журнала семейного вида —
  поле `wave: {wave_id, unit_code} | null`.
- Разбивка `WaveCounts` — решение плана «Разбивка сводки»; `requests` — попыток с `wave_id` волны,
  `cost_usd` — сумма их `cost_usd`, `checked` — попыток с ответом (`outcome = ok`), `answered` в
  `WaveInfo` = `checked`; `budget_wait` / `held` — задания волны (правило поколения) в `pending` /
  `privacy_hold`.
- Откат: допустим, если волна `done`, у неё нет заданий в `pending` / `running` / `privacy_hold` и
  нет `unapplied` (§6.7); набор — записи `family_assigned` / `family_changed` с `payload.wave_id` и
  без `undone_at`, исход каждой — `undo` или причина `family_action_locks`; хэш — sha256 канонического
  JSON отсортированных `(action_id, исход)`.

**Имена**
- Заводит: всё из блока выше, коды `wave_not_waiting`, `wave_not_found`, `wave_rollback_busy`.
- Существуют (проверено `grep` 07.12.2026): `status_cache` — `services/status_cache.py`, вызов в
  маршруте статуса — `routers/semantic.py:1438`; `spent_last_24h` — `services/semantic_worker.py`;
  `family_action_locks`, `_undo_family`, `_mark_undone` — `crud/ai_journal.py:216`, `:652`, `:766`;
  `disposition`, `answer_state`, `UnitHashes`, `banned_families` — части 1
  (`services/family_change.py`, `services/family_pins.py`); `acquire_family_locks` —
  `services/family_change.py:164`; `CODE_PREVIEW_CHANGED` — `services/semantic_decisions.py`.

Основание утверждений: спека §6.4, §6.5, §6.7, §8 (ссылки сводки); критерии 9, 10, 20, 28, 29;
Review Focus 4.

**Утверждения**
- Критерий 9 и разбивка: волна с ответами каждого исхода (∅→A, A→B без варианта, A→B с вариантом —
  ожидание, своя семья, ниже порога у контекста с семьёй, без семьи, уверенное возражение
  закреплённому, ожидание человека, неактивная семья, устаревший ответ, недоприменённый, решённый
  человеком) даёт ровно по единице в своей строке; `changed` и `pending` различаются; после
  переключения ожидания `pending` переходит в `changed`; отменённая запись не считается.
- Расход (критерий 28, последняя часть): W1 взяла J (поколение 0), попытка оплачена → `retry_job` → W2
  присоединила J, попытка оплачена; `cost_usd` W1 — первая попытка, W2 — вторая, сумма двух сводок
  равна сумме попыток; присоединение `running` — открытая попытка и её стоимость у W2.
- Критерий 29: после того как присоединённое задание ушло к следующей волне, сводка первой
  по-прежнему показывает `attached` и пропуски запуска.
- Статус: `waves` — последняя волна по единице, волны старше 7 дней не показываются; `budget` при
  паузе и при исчерпанном суточном бюджете; `waiting` с `due_at`. Кэш статуса сброшен после отметки,
  запуска, завершения, «Начать сейчас» и отката (второй запрос статуса без истечения срока видит
  новое состояние).
- «Начать сейчас»: `due_at = now()`, следующий тик запускает; у `running` — 409 `wave_not_waiting`.
- Сводка: `edits` — события `edit_event_ids` с названием семьи по порядку; `rollback.reason` —
  `not_done` / `running` / `held` / `unapplied` с числом.
- Журнал: `?wave_id=` отдаёт только записи волны; элемент несёт `wave.unit_code`.
- Критерий 10 и 20: волна 1 A→B, волна 2 B→C; откат волны 1 — запись `later_ai`, C на месте; откат
  волны 2 возвращает B закреплением `undo`; затем откат волны 1 — запись `human`, B на месте; с
  вариантом возврат B — ожидание человека, запись волны 1 заперта. Слияние, поглотившее B, —
  `locked_state_changed` в предпросмотре, исполнении и ответе. Отмена ∅→A откатом ставит запрет A,
  A→B — закрепляет A.
- Критерий 28: откат при `running`-задании — 409 `running`; волна `done` с заданием в `privacy_hold`
  — 409 `held`; после отклонения удержания откат проходит, последующий выпуск ничего не применяет
  (задание закрыто). Предпросмотр, затем одна запись заперлась, другая отпёрлась при тех же числах —
  подтверждение 409 `preview_changed`. Волна `done` с заданием в `error` → откат проходит →
  `retry_job` → ответ нового поколения: запись журнала с `wave_id = null`, в сводке и откате волны его
  нет, закрепление и запрет отката он не перезаписывает. То же для `revive_answered_suggestion_job`.
- Review Focus 4 (транзакции чередуются): подтверждение отката взяло замки и остановлено; `retry_job`
  задания волны в `error` ждёт; откат коммитится, затем «Повторить» → ответ нового поколения пишется
  в журнал с `wave_id = null`, закрепления и запреты отката не перезаписывает, в сводке волны его нет.
  Обратный порядок: `retry_job` закоммичен раньше — откат его задание не держит и отменяет записи.
  Защиту здесь даёт правило поколения, а не замок: всякий переход задания `done` / `error` в
  `pending` идёт новым поколением, а `pending`, `running` и `privacy_hold` откат и так не пропускает.
  Поэтому снимается правило поколения: если `retry_job` сохраняет поколение, ответ попадает в волну
  после отката, и оба порядка падают. Замок заданий в подтверждении — страховка спеки §6.7; его
  снятие тест не роняет, и в отчёте это так и пишется.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/integration/test_waves_summary.py tests/integration/test_waves_rollback.py tests/integration/test_reask_journal.py tests/integration/test_semantic_queue_api.py tests/integration/test_semantic_api.py`.
  ДО: два новых — файлов нет; 33 + 199; `test_semantic_api.py` — снять `--collect-only` до правки.
  ПОСЛЕ: новые — не меньше 28 вместе, прочие — не меньше прежнего, все зелёные; тест закрытого
  набора маршрутов (`test_route_set`) знает четыре новых.
- `uv run ruff check .`

- [ ] Тесты (красные) → счёт и состояние, статус и кэш, сводка и маршруты, журнал по волне, откат
  → зелёные → снятие гонки отката → коммит.

### Task 5: ревизия единицы, уход прежнего перезапроса, запреты при автоделении

**Files**
- Create: `backend/tests/integration/test_waves_revision.py`
- Edit: `backend/services/semantic_decisions.py` (`_preview_and_pairs` `:730`, `preview_unit_reask`
  `:795`, `confirm_unit_reask` `:799`), `backend/services/semantic_reconcile.py` (`estimate_enqueue`
  `:1566`), `backend/crud/semantic_queue.py` (`StaleUnitInfo` `:203`, `QueueStatus` `:214`,
  `HeavyStatusParts` `:231`, `_stale_scan` `:1236`, `heavy_status_parts` `:1305`),
  `backend/services/discovery_drafts.py` (`ActivationOutcome` `:323`, `:591`),
  `backend/routers/semantic.py` (`/unit-reask*` `:1711`–`:1735`, `/discovery/{job_id}/activate`
  `:1864`–`:1890`), `backend/services/auto_split.py` (`_inherit_family` `:688`),
  `backend/services/family_pins.py` (`set_ban` `:191`, `_delete_ban` `:139`, новый
  `remove_bans_of_action`), `backend/crud/ai_journal.py` (`_locked_row` `:567`, `_restore_family` `:702`); тесты, ссылающиеся
  на удаляемое: `test_semantic_queue_api.py`, `test_semantic_queue_decisions.py`,
  `test_catalog_discovery_activate.py`, `test_catalog_discovery_api.py`,
  `test_catalog_discovery_schema_timing.py`, `test_catalog_discovery_systems.py`,
  `test_work_variants_family_change.py`, `test_semantic_queue_schema.py`

**Interfaces**
- Потребляет: задачи 1–4 (`plan_wave` с `kind=revision`, `launch_wave`, `waves` в статусе).
- Производит:

```python
def estimate_enqueue(db, context_ids, family_ids=(), *,
                     kinds: frozenset[SemanticJobKind] = ALL_RECONCILE_KINDS) -> ...
def _preview_and_pairs(db, context_ids, *, family_ids=(),
                       kinds: frozenset[SemanticJobKind] = ALL_RECONCILE_KINDS) -> tuple[Preview, list[Fingerprint]]
def confirm_unit_reask(db, *, unit_id: int | None, preview_hash: str, actor_id: int) -> ReconcileReport
    # хэш сверяется по kinds={family_suggestion}; заводит FamilyWave(kind="revision", status="running")
    # и зовёт launch_wave(plan_wave(...), source="unit_reask"); поставленные отпечатки ⊆ отпечатков
    # предпросмотра и deferred_context_ids пуст, иначе DecisionConflict(preview_changed) до коммита;
    # ответ — прежняя форма + wave_id

class RevisionUnitInfo(TypedDict):
    unit_id: int | None; unit_code: str | None; unanswered: int

def _coverage_scan(db: Session) -> tuple[list[RevisionUnitInfo], ConfigStaleInfo | None]
def remove_bans_of_action(db: Session, action_id: int, *, actor_id: int) -> int   # family_pins.py
```

- `config_stale` (§3): контекст считается, если у него нет покрывающего задания с текущим
  `request_hash`, но есть покрывающее с текущими `input_hash` и `candidates_hash` (и тем же видом
  запроса — метка `system:` в `prompt_version`). Покрытие — прежний `_covers_context`.
- `QueueStatus` и `HeavyStatusParts`: `stale_units` → `revision_units`; `StaleUnitInfo` удаляется.
  Ответ активации теряет `reask_unit_id`.

**Имена**
- Заводит: `_coverage_scan`, `RevisionUnitInfo`, `revision_units`, `remove_bans_of_action`, параметр
  `kinds` у оценки и предпросмотра, поле `wave_id` ответа ревизии.
- Существуют (проверено `grep` 07.12.2026): `_covers_context` — `crud/semantic_queue.py:1209`;
  `ConfigStaleInfo` — `:209`; `_unit_context_ids` — `services/semantic_decisions.py` (рядом с
  `_preview_of`); `_confirm` — там же (сверяет хэш, `:784`); `_deciding` (откат при `DecisionConflict`) —
  `routers/semantic.py:348`; вход автоделения (требует семью) — `services/auto_split.py:431`; `PROMPT_VERSION` — `services/semantic_request.py`;
  `_inherit_family` (копирует закрепление `:697`–`:700`) — `services/auto_split.py:688`;
  `ContextFamilyBan` — `models.py:3939`; `remove_ban` (`only_action_id`) — `services/family_pins.py`.

Основание утверждений: спека §1, §3 (последний абзац), §6.6, §8 (`DiscoveryBlock`); критерии 1, 26;
решения плана «Переход» и «Запреты при автоделении»; Review Focus 5.

**Утверждения**
- Критерий 26: ревизия не спрашивает контексты с ответом `current`; закреплённый незадетый с
  устаревшим ответом спрашивается; предпросмотр (число и сумма) — только по подсказкам: у контекста,
  которому нужны значения, отпечатка значений в предпросмотре нет; подтверждение со старым хэшем — 409
  `preview_changed`; подтверждение заводит волну `revision` в `running` с исходами, и она видна в
  `status.waves`.
- Критерий 1, сквозная сцена (тиком, без моделей — ответы записываются `record_result` подменным
  клиентом): расширили определение семьи → волна → ИИ перенёс незакреплённый контекст → отмена в
  журнале закрепляет A → правка справочника, следующая волна контекст спрашивает (задет), ответ
  уверенно B — `objection` в «Смене семьи», A на месте → ревизия не спрашивает контекст повторно, пока
  ответ `current`; после новой правки спрашивает, но поверх закрепления не пишет.
- `config_stale`: смена модели при том же списке и входе — контекст считается; смена списка семей —
  не считается (её берёт волна); смена входа без нового задания — не считается; прочее — как
  прежде (`prompt_version_current`).
- Подтверждение ревизии (Codex, P1): правка справочника коммитится после проверки `preview_hash` и до
  сверки запуска (подмена `launch_wave`: перед сверкой — коммит активации семьи в другой сессии) →
  409 `preview_changed`, в базе нет новой волны и новых заданий подсказок. Без вмешательства —
  подтверждение проходит. Задание, которое другая операция поставила после проверки хэша и до сверки
  запуска (та же подмена, в другой сессии — обычная сверка контекста), — `attached`, не отказ.
  Задание, поставленное между предпросмотром и подтверждением, — 409 `preview_changed` по хэшу.
- Ревизия с занятым контекстом (Codex, повторное ревью, P1): другая сессия держит контекст
  единицы (`_free_parents` пропускает вставку) → подтверждение — 409 `preview_changed`, новой волны
  и новых заданий нет. Затем держатель откатывается, правится справочник, проходит тик — заданий у
  этой единицы ставит только волна `auto` от правки, а не ревизия. Новый предпросмотр и
  подтверждение после освобождения проходят. Снятие — проверка непустого `deferred_context_ids` при
  подтверждении — роняет сцену.
- `revision_units`: единица с контекстами без задания текущего отпечатка — в списке с их числом;
  после ревизии этой единицы (задания `pending`) — нет в списке; `config_stale` контексты со сменой
  списка семей не считает. `status` не содержит `stale_units`; маршрут активации не отдаёт
  `reask_unit_id`.
- Review Focus 5 (решение «Переход»): на базе с устаревшей единицей без правок справочника тик волн
  не заводит волну и не создаёт заданий; `status.revision_units` показывает единицу с числом;
  предпросмотр ревизии по ней заданий не создаёт; подтверждение спрашивает ровно контексты без
  текущего ответа.
- Автоделение (Codex, P2): контекст с семьёй B и запретом A (запись X) делится — часть получает
  запрет A с `action_id = X` и событие `context_family_ban_set`; вложенное деление части — тоже, с
  `X`; уверенный ответ A у части — `objection`, B на месте. У одной части позже ставится запрет той же
  семьи другой записью Y (`set_ban` передаёт владение Y). «Вернуть автоматику» X снимает запрет у
  исходного контекста и у всех частей с `X`, запрет части с владельцем Y остаётся. Копирование у
  контекста без семьи — проверкой `_inherit_family` напрямую: штатный вход автоделения без семьи не
  запускается.
- Деление параллельно снятию (Codex, повторное ревью, P2), две сессии с барьером:
  - снятие X прочитало набор; деление контекста с запретами X и Y (Y — другая семья, другой
    владелец) коммитит новую часть; снятие завершается → у новой части запрета X нет, запрет Y
    есть. Снятие — убрать перечитывание набора под замками — роняет сцену;
  - деление ждёт замка исходного контекста, который держит снятие X; снятие коммитится; деление
    завершается → часть не получила запрета X, запрет Y получила. Снятие — читать запреты исходного
    контекста до `_acquire_domain_locks` — роняет сцену.

  Обе сцены идут через штатные входы: `restore_auto` записи X и `auto_split_context`, с
  реальной вставкой запрета части (Codex, третье ревью). Утверждается, что обе транзакции
  завершаются без `DeadlockDetected`, копия X снята, запрет Y на месте. Третья сцена — тот же
  порядок для закрепления: запись `family_changed` X уже отменена (отмена и ставит
  `family_pin_action_id = X`), `restore_auto(X)` держит запись и ждёт контекст, деление копирует
  части закрепление с `family_pin_action_id = X`; обе завершаются. Повторная `undo_action(X)`
  здесь не годится: она отказывает `journal_already_undone` до замка контекста (Codex, четвёртое
  ревью). Снятие —
  вернуть `_locked_row` на `FOR UPDATE` — роняет первую и третью сцены.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/integration/test_waves_revision.py tests/integration/test_semantic_queue_api.py tests/integration/test_semantic_queue_decisions.py tests/integration/test_catalog_discovery_activate.py tests/integration/test_catalog_discovery_api.py tests/integration/test_catalog_discovery_schema_timing.py tests/integration/test_catalog_discovery_systems.py tests/integration/test_work_variants_family_change.py tests/integration/test_semantic_queue_hooks_auto_split.py`.
  ДО: новый — файла нет; 199 + 112 + 61 + 62; прочие — снять `--collect-only` до правки. ПОСЛЕ: новый
  — не меньше 18; прочие — не меньше прежнего минус тесты, проверявшие удалённое (`stale_units`,
  `reask_unit_id`, полный охват `unit_reask`), — их список и замена в отчёте задачи; все зелёные.
- `uv run ruff check .`

- [ ] Тесты (красные) → ревизия волной со сверкой исполненного, `kinds` предпросмотра,
  `_coverage_scan` и `revision_units`, удаление `stale_units` и `reask_unit_id`, запреты при
  автоделении и их снятие → зелёные → коммит.

### Task 6: экраны — блок «Пересмотр семей», сводка волны, ревизия, журнал по волне

**Files**
- Create: `frontend/src/pages/families/WavesBlock.tsx`, `frontend/src/pages/families/WaveSummarySheet.tsx`,
  тесты `WavesBlock.test.tsx`, `WaveSummarySheet.test.tsx` рядом
- Edit: `frontend/src/types/domain.ts` (`StaleUnitInfo` `:2929` — удалить, `QueueStatus` `:2954`,
  `ActivationOutcome` `:3376`, `JournalItem` `:4517`), `frontend/src/services/api/domain.ts`
  (`unitReask*` `:1053`–`:1058`, `listJournal` `:1201`, новые методы волн),
  `frontend/src/services/queries.ts` (`useQueueStatus` `:2370`, `useJournal` `:2922`, новые хуки),
  `frontend/src/test/fixtures.ts`, `frontend/src/test/handlers.ts` (`:1172`, `:6013`, `:6223`),
  `frontend/src/pages/families/SuggestionsHeader.tsx` (`:119`–`:260`),
  `frontend/src/pages/families/SuggestionsTab.tsx`, `frontend/src/pages/families/JournalTab.tsx`,
  `frontend/src/pages/families/JournalCard.tsx`, `frontend/src/pages/families/entryParams.ts`,
  `frontend/src/pages/families/discovery/DiscoveryBlock.tsx` (`:180`),
  `frontend/src/pages/families/discovery/DiscoveryDrafts.tsx` (`:131`)

**Interfaces**
- Потребляет: ответы задач 4–5.
- Производит: типы `WaveInfo`, `WaveCounts`, `WaveSummary`, `WaveRollbackPreview`, `RevisionUnitInfo`
  (вместо `StaleUnitInfo`); хуки
  `useWaveSummary(waveId)`, `useStartWaveNow()`, `useWaveRollbackPreview()`, `useWaveRollback()`;
  `JournalParams.wave_id`; вход по адресу `tab=journal&wave=<id>`, `tab=journal&doubts=1[&unit=]`,
  `tab=suggestions&queue=change` (последнее закрывает пункт №81).

**Имена**
- Заводит: `WavesBlock`, `WaveSummarySheet`, типы и хуки выше.
- Существуют (проверено `grep` 07.12.2026): `SuggestionsHeader` (баннер `banner-stale-unit`
  `:246`), `PreviewDialog` (`kind: "unit"`, `:171`), `DoubtCard`, `JournalTab`, `JournalCard`,
  `entryParams.ts` (`ENTRY_PARAMS` `:37`), `Sheet` — `components/ui/sheet.tsx` (shadcn).

Основание утверждений: спека §8 (остаток), макет — экраны «Предложения», «Сводка волны», «Журнал ИИ».

**Утверждения**
- Блок «Пересмотр семей» по макету, тексты дословно: заголовок и подзаголовок; строка на единицу из
  `status.waves`; `waiting` — «Ждёт конца правок», «последняя правка семей N мин назад, волна
  начнётся через ≈ M мин, если правок больше не будет» (от `last_edit_at` и `due_at`), «Начать
  сейчас» зовёт `start-now` и перечитывает статус; `running` — «Идёт», «X из Y» (`answered` /
  `planned`), «сменено само», «в очередь», «ИИ сомневается»; `budget` — «Ждёт бюджета», при паузе
  «продолжим в ЧЧ:ММ» из `budget_pause.until`, «осталось N из M»; `done` — «Готово» со временем и
  числами «проверено / назначено / сменено / в очередь / ИИ сомневается». Пустой `waves` — блока нет.
- Баннера «список семей изменён» нет ни при каких данных статуса; «Конфигурация изменена…» на месте.
- Сводка (`Sheet`) по макету: заголовок «Пересмотр семей <ед.>», «Повод» из `edits`, «Шла ЧЧ:ММ–ЧЧ:ММ»,
  «Запросов модели N · $X», строки исходов с пояснениями макета; ссылки — «в журнал» (`wave`),
  «к очереди» (`queue=list|new|change` с единицей), «отбор в журнале» (`doubts=1&unit=`). «Откатить
  волну…» — диалог с числами предпросмотра и подтверждение с `preview_hash`; при `rollback.allowed =
  false` кнопка неактивна, рядом «Волна ещё работает» / «N запросов ждут решения по приватности»;
  409 `preview_changed` — сообщение и новый предпросмотр.
- «Ревизия единицы…» справа от отборов `SuggestionsTab`; при непустом `status.revision_units` на
  кнопке — число единиц. Кнопка открывает окно со списком `revision_units` («<ед.> — N контекстов
  без ответа на текущий список семей»), выбор единицы открывает `PreviewDialog` с `kind: "unit"`; при
  выбранной в отборе единице окно сразу открывает её предпросмотр. Путь «открыл экран → увидел `M2` в
  списке → открыл предпросмотр» не шлёт ни одного запроса подтверждения (проверка MSW: обработчик
  `POST /unit-reask` не вызван до кнопки подтверждения).
- Журнал: элемент с `wave` показывает «· волна <ед.>»; при отборе по волне запрос уходит с
  `wave_id` (проверка MSW `searchParams.get("wave_id")`), над лентой — «волна <ед.>, ЧЧ:ММ–ЧЧ:ММ».
- Активация черновиков: окно перезапроса не открывается, тост «Единица пересмотрится сама после
  паузы».
- Вход по адресу: три новых формы разбираются `entryParams`, прежние — как раньше.

**Проверка**
- `cd C:\Users\zhukov_v\Projects\GCA_MVP\frontend && npx vitest run src/pages/families/WavesBlock.test.tsx src/pages/families/WaveSummarySheet.test.tsx src/pages/families/SuggestionsHeader.test.tsx src/pages/families/SuggestionsHeader.pending.test.tsx src/pages/families/SuggestionsTab.queues.test.tsx src/pages/families/discovery/DiscoveryBlock.test.tsx src/pages/families/discovery/DiscoveryDrafts.test.tsx src/pages/families/JournalTab.test.tsx src/pages/families/entryParams.test.ts src/services/queries.semanticQueue.test.tsx`.
  ДО (строк `npx vitest list`): новые — файлов нет; 38 + 3 + 30 + 24 + 22 + 48 + 30;
  `entryParams.test.ts` — снять до правки. ПОСЛЕ: новые — не меньше 20 вместе; прочие — не меньше
  прежнего минус тесты баннера и окна перезапроса (список — в отчёте), все зелёные.
- `npx tsc --noEmit`, `npx eslint src/pages/families src/services src/types`.
- Приёмка оркестратором: стенд ветки (фронт на отдельном порту с прокси на бэкенд ветки и копию
  `gca_dev`), снимок рядом с `mockup.html`, та же ширина, обе темы, ховер; блок волн в четырёх
  состояниях (состояния ставятся правкой справочника на копии и «Начать сейчас»), сводка, откат.

- [ ] Тесты (красные) → типы, API, хуки, блок волн, сводка, ревизия, журнал, тост → зелёные → коммит.

## Команды проверки

- По задаче: указаны в самой задаче.
- По части 2 целиком: GitHub Actions (`just ci`) на пуше ветки.
- Стенд с работающими волнами — только на копии `gca_dev` (`gca_waves_copy`) и бэкенде ветки с
  `RUN_SEMANTIC_WORKER=True`, `claim_paused = t`: волна создаёт задания, но захват их не берёт. Ответы
  на стенде — подменой, как в части 1. `gca_dev` до мержа не трогается.
- Миграция `0037` на копии: `upgrade` → `downgrade` → `upgrade`, ни одной волны после подъёма
  (решение «Переход»).

## Финальные документы

После задачи 6 и приёмки, тем же PR, оркестратор:

- **`AGENTS.md` — следующая ревизия** (за действующей), только если меняется текст инварианта. Ожидаемо меняется §3
  «Без брокеров»: у опросчика очереди две периодические ветки — проход по кругу и тик волн (повтор
  недоприменённых, запуск, завершение); условие одного процесса — и для кэша статуса, который тик
  сбрасывает. Инвариант «Решение человека сильнее автоматики» не меняется. Прежняя преамбула —
  в `docs/AGENTS-revisions.md`.
- **`docs/reference/schema.md`** — §17 дополняется: `family_waves` (столбцы, ограничения, частичный
  уникальный), `semantic_jobs.wave_id` / `wave_generation`, `semantic_job_attempts.wave_id`,
  источник пачек `wave`, правило поколения.
- **`docs/reference/screens.md`** — шапка «Предложений»: блок «Пересмотр семей» вместо плашек
  «список семей изменён», сводка волны и откат, «Ревизия единицы…» у отборов со списком единиц без
  точного ответа, тост после активации,
  подпись «волна» в журнале и отбор по волне, новые входы по адресу.
- **`docs/TECH_DEBT.md`** — №78 закрыть ссылкой на devlog части 2; №81 сократить: вычеркнуть отсечку
  и перенос повтора, запреты при автоделении, вход `queue=change`; оставить `list_doubts` в Python,
  три сцены без тестов, две обёртки захвата.
- **Спека** — правки по «Решениям плана» уже в ветке; по ходу — отступления реализации тем же
  коммитом, что и код.
- **Devlog части 2** — `docs/devlog/2026-12-XX-reask-part2-waves.md`: что сделано по задачам, миграция
  на копии, приёмка, снятия, отступления, цифры первой волны на копии (охват, `asked`, расход
  резерва), что осталось.

## Ревью Codex

**План 2 (ce7aefd), 07.12.** Принято всё:

1. [P1] Контекст, вставку которому пропустил `_free_parents`, не теряется: `deferred_context_ids`,
   доисполнение в тике, волна не завершается, пока список не пуст (задачи 1–3, Review Focus 6).
2. [P1] Замки запуска — в едином порядке сверки (`lock_current_suggestions`), без отдельного
   предварительного замка; тест A→B→A параллельно обычной сверке (задача 2).
3. [P1] Подтверждение ревизии сверяет поставленные отпечатки с подтверждёнными; расхождение — 409 и
   откат (задача 5).
4. [P2] `wave_id` задания и попытки — `ON DELETE RESTRICT` (задача 1, спека §2.4).
5. [P2] Видимость перехода: `revision_units` вместо `stale_units`, список в окне «Ревизия единицы…»
   с числом на кнопке, путь до предпросмотра без платных заданий (задачи 5–6).
6. [P2] Снятие унаследованных запретов — `remove_bans_of_action` из `_restore_family`, вложенное
   деление, чужой владелец после `set_ban`; сцена без семьи — проверкой помощника (задача 5).

Детали: отметка не сдвигает `due_at` назад (`GREATEST`, задача 1); перенос попытки — по
`claim_token` и поколению задания под замком (задача 2).

**План 2 (f0450f1), повторное ревью, 07.12.** Принято всё:

1. [P1] Ревизия не откладывает контексты: непустой `deferred_context_ids` после запуска — 409
   `preview_changed` и откат, доисполнение тика ставит задания только волнам `auto`; `attached` в
   ревизии — только для работы, появившейся после проверки хэша (задача 5, спека §6.6).
2. [P2] Деление и снятие запретов сериализуются замком исходного контекста: `_inherit_family` читает
   запреты под ним, `remove_bans_of_action` перечитывает набор под замками до неподвижной точки;
   сцены обоих порядков с барьером (задача 5, спека §5.4).
3. Спека §6.2 шаг 4: немедленный `done` — только при пустом `deferred_context_ids`.

**План 2 (a572b9b), третье ревью, 07.12.** Принято:

1. [P1] Цикл «запись журнала `FOR UPDATE` → контекст» против «контекст → `KEY SHARE` записи по
   внешнему ключу при копировании частью запрета или закрепления». `_locked_row` переходит на
   `FOR NO KEY UPDATE`. Сцены через `restore_auto` и штатное автоделение, в обоих
   порядках. Цикл с закреплением был и в части 1 (задача 5, спека §5.4).

**План 2 (deca480), четвёртое ревью, 07.12.** Блокирующих нет, план — в работу. Уточнение
принято: сцена с копированием закрепления идёт через `restore_auto(X)`, а не через повторную отмену.
