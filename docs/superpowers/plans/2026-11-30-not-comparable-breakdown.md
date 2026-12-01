# План: «Почему не с чем сравнить» (А13)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Спека:** [`docs/superpowers/specs/2026-11-30-not-comparable-breakdown-design.md`](../specs/2026-11-30-not-comparable-breakdown-design.md)
**Дизайн:** [`docs/superpowers/design/2026-11-30-not-comparable-breakdown.md`](../design/2026-11-30-not-comparable-breakdown.md), макет — [`mockup.html`](../design/2026-11-30-not-comparable-breakdown/mockup.html) (данные вымышленные)
**Ветка:** `feat/not-comparable-breakdown`, черновой PR #116

**Goal:** при нажатой плитке «Не с чем сравнить» разбор участника показывает полосу «что система
сравнила и что нет» от точной суммы КП, группы причин по тому, кто сдвигает сумму, и список строк
выбранной причины.

**Architecture:** ядро `_totals` в том же проходе считает сумму сравнимых строк и раскладывает «нет
истории» по причинам; ответ участника получает сумму КП (корни сметы) и доп. работы разностью;
строка ответа — готовый узел семьи `breakdown_family` и `variant_id`. Фронт: чистая модель
`breakdownModel.ts` (группы, части полосы, правило долей, дерево семей) и компонент
`NotComparableBreakdown` между плитками и полосой ₽/м²; каталог получает вход в очередь без контекста.

**Tech Stack:** FastAPI, SQLAlchemy 2.0.35, pytest; React, TanStack Query, shadcn/ui, Vitest. Миграций нет.

## Global Constraints

- Прежние поля ответа разбора — побайтно прежние; новые: `totals.comparable_amount`,
  `totals.not_comparable.by_state.no_history.by_reason`, `totals.kp_total`, `totals.outside_lines`,
  `lines[*].breakdown_family`, `lines[*].variant_id` (спека §1, §2, критерий 7).
- Деньги — `Decimal` в `localcontext(_CONTEXT)` ядра; `outside_lines` — разность **неокруглённых**
  сумм ядра, знак не ограничивается; каждая пара — `money_pair(…, unit=False)` отдельно (спека §2.2).
- Ключ причины «нет истории» без причины — `"none"` в ответе, `None` в ядре (спека §2.1, §2.2).
- Семья узла — только `breakdown_family` (ключ `id`, подпись `title`); поле `family` строки для
  подписи узла не используется (спека §2.3, §4.4).
- Доли — по `net`; суммы на экране — `pick(pair, view)` и `formatMoney` (спека §3).
- Правило долей полосы и групп — дословно спека §4.1, §4.2; нигде нет отрицательной ширины и `NaN`.
- Ссылки в каталог видит только `currentUser?.role === "admin"` (спека §4.2).
- Тексты — дословно таблица «Тексты» ниже (из спеки §6 и макета), одним блоком `BREAKDOWN_COPY` в
  `ourPriceCopy.ts`; подписи состояний и причин — прежние (`LINE_STATE_LABEL`,
  `NO_HISTORY_REASON_LABEL`, `compositeNoHistoryLabel(null)`, `noZoneMatchLabel(null)`).
- Компоненты — только shadcn/ui (`npx shadcn add`, если нужного нет).
- Режим проверок — по риску (решение пользователя 28.10.2026): узкое ревью (Opus) у задач 1, 3 и 4;
  задача 2 — приёмка оркестратором. Защиты снимает оркестратор лично в копии дерева (раздел
  «Снятия»). Итоговое ревью — Codex. Это осознанное отступление от `docs/process/implementation.md`.
- Исполнитель гоняет только наборы из «Проверки» своей задачи и сверяет число тестов до и после;
  большие соседние наборы — один раз в конце задачи. Полный бэкенд и `just ci` локально не
  запускаются — их гоняет GitHub Actions.
- Тестовая база: `TEST_DATABASE_URL="postgresql+psycopg://postgres@localhost:5459/gca_test"`.
  Стенд `gca_dev` не трогается; замер и снимок — только чтение. Обработчик очереди не возобновлять.

## Review Focus

1. Оффер с сотнями строк «вариант не определён» (оффер 76 — 496 в одной «семье не назначена»):
   список открывается мгновенно, видны первые 50 строк варианта и «Показать ещё» — задача 4.
2. Пересчёт (смена ряда инфляции) под серым слоем, когда выбранной причины в новых данных нет:
   выбор снимается, список не рисуется пустым заголовком — задача 4.
3. Строки без суммы (`kp.total = null`) в семье: сумма узла считает их нулём, порядок не ломается,
   строка видна в конце варианта — задача 3.
4. Переключатель «с НДС» на странице: суммы блока меняются, ширины и доли — нет (доли по `net`) —
   задача 4 (критерий 15).
5. `/families?tab=suggestions&unit=5` без `context` — не вход (страница как обычно), а не вход в
   очередь без фильтра — задача 2.

## Структура файлов

- Edit: `backend/services/our_price.py` — `OfferTotals`, `_totals`, `outside_amount` (задача 1).
- Edit: `backend/crud/our_price.py` — `_totals_view`, `_participant_view`, `_line_view` (задача 1).
- Edit: `backend/crud/our_price_load.py` — `KpLineRow`, запрос строк КП (задача 1).
- Тесты бэкенда: `backend/tests/unit/test_breakdown_totals.py`,
  `backend/tests/integration/test_breakdown_api.py` (новые); ожидаемые наборы ключей в
  `tests/integration/test_our_price_offer_api.py` (`TestTotals`) и соседних, где ответ сравнивается целиком.
- Edit (фронт, задача 2): `pages/families/entryParams.ts`, `FamiliesPage.tsx`, `SuggestionsTab.tsx`;
  тест `pages/families/entryParams.test.ts` (новый), дополнение `FamiliesPage.suggestionLink.test.tsx`.
- Create (фронт, задача 3): `pages/tenders/our-price/breakdownModel.ts`, `breakdownModel.test.ts`;
  Edit: `types/domain.ts`, `ourPriceCopy.ts`, `src/test/fixtures.ts`.
- Create (фронт, задача 4): `pages/tenders/our-price/NotComparableBreakdown.tsx`,
  `NotComparableBreakdown.test.tsx`; Edit: `OurPriceOfferPage.tsx`, `OurPriceOfferPage.test.tsx`.
- Edit (финал): `docs/superpowers/design/2026-11-30-not-comparable-breakdown/measure_breakdown.py`,
  devlog, карта.

## Решения плана, которых нет в спеке

- **Экран этапа в ответе.** `_participant_view` общий у разбора участника и экрана этапа, поэтому
  итоги участника в ответе этапа получают те же четыре поля. Экран этапа их не читает; равенство
  итогов участника на двух экранах (существующий тест `TestTotals`) сохраняется. Спека §1
  уточнена тем же коммитом, что и план.
- `outside_lines` считается функцией ядра `outside_amount(totals, kp_total)`, а не в представлении:
  критерий 4 проверяется на неокруглённых суммах тестом ядра.
- `_totals_view` получает необязательный `kp_total`; статьи вызывают его без него — отсюда `null`
  у `kp_total` и `outside_lines` статей.
- Правило `breakdown_family` вычисляет загрузчик (`our_price_load.py`): у строки с `key` — семья и
  название из `_VariantInfo`, иначе — семья контекста из запроса, иначе `None`. `KpLineRow` получает
  `breakdown_family_id` и `breakdown_family_title` (по умолчанию `None`), `_line_view` только
  собирает `{id, title}`. Строка, у которой вариант есть, а сведений варианта нет (`key = None`),
  попадает в семью контекста — как строка без варианта.
- Порядок по убыванию суммы — по `net` (ставка одна на участника, порядок в `net` и `shown` один).
- «Что делать» у причины `excluded` (в макете её нет): «аналоги исключены вручную — вернуть их
  можно в панели строки».
- Вход без контекста строгий: `unit` без `context` — не вход.
- Замер «до» снимает оркестратор в задаче 0 — до задачи 1, на дереве без кода фичи (ветка содержит
  только документы), тем же измерителем и той же командой, что замер «после».

## Тексты

Новые тексты `BREAKDOWN_COPY` (дословно; формы с числами — функциями рядом):

| Ключ | Текст |
|---|---|
| заголовок полосы | «Что система сравнила и что нет» |
| над полосой | «Сумма КП {kp_total}» |
| части | «Система сравнила», «Пока не умеет сравнить», «Спросить подрядчика», «Разные единицы», «Доп. работы — вне строк разбора» |
| подпись доли | «{N} % суммы КП» (N — одна цифра после запятой, ненулевая доля меньше 0,1 — «<0,1»; уточнено по ревью задачи 3) |
| короткие имена групп (подпись «= … + …») | «ждёт разбора», «каталог», «подрядчик», «данные объекта», «аналога нет» (из макета; уточнено по ревью задачи 3) |
| заголовок групп | «Почему не с чем сравнить» |
| группы | «Ждёт разбора в каталоге», «Каталог может поправить», «Вопрос подрядчику», «Данные объекта», «Аналога честно нет» |
| кто сдвигает | «Сдвигает: администратор каталога» (две первые), «Сдвигает: менеджер тендера», «Сдвигает: заполнение карточки объекта», «Никто сейчас: нужен новый договор» |
| плашки | «Доли не показываются: сумма КП равна нулю.», «Доли не показываются: есть отрицательные суммы.» (у групп при плитке ≤ 0 — «Доли не показываются: сумма плитки не положительна.») |
| причина без доли | «без доли» |
| действия | «Открыть в очереди», «В каталоге», «комментарий подрядчику — в панели строки», «заполнить площадь в карточке объекта» |
| над списком | «Нажмите строку — откроется её панель» |
| узлы | «семья не назначена», «вариант не определён» |
| длинный список | «Показать ещё» |

«Что делать» у причин: `no_variant` «разобрать семью и вариант в очереди каталога»; `in_progress`
«дождаться разбора или открыть очередь»; `no_zone` «решить зону раздела»; `no_params` «добавить
значение параметра в каталог семьи или разобрать строку»; `composite` «разобрать сборную строку по
значениям параметра»; `path_conflict` «свести параметры по разделам сметы»; `lump_sum` «спросить
подрядчика ставку вместо комплекта»; `no_price` «нет цены или количества — спросить подрядчика»;
`unknown_vat_base` «уточнить у подрядчика базу НДС»; `no_area` «заполнить площадь объекта»;
`no_family`, `no_zone_match`, `none` «нужен новый договор»; `excluded` — решение плана выше.

## Задачи

Числа тестов ниже сняты 30.11.2026 на `9b4f5c0` и перепроверены с кодом завершения сбора (все 0).
Сбор и подсчёт — два шага: число считается, только если сам сбор завершился с кодом 0 (конвейер в
`grep -c` отдаёт код `grep` и прячет упавший сбор, `docs/pitfalls/runs.md`, «Код возврата после
конвейера…»). Команды:

- бэкенд (Git Bash, из `backend/`):
  `uv run pytest --collect-only -q <файлы> > "$TMP/collect.txt" 2>&1; code=$?; [ $code -eq 0 ] || { echo "сбор упал: $code"; exit 1; }; grep -c "::" "$TMP/collect.txt"`
- фронт (PowerShell, из `C:\…\frontend`):
  `$out = npx vitest list <путь>; $code = $LASTEXITCODE; if ($code -ne 0) { throw "vitest list: $code" }; ($out | Select-String -SimpleMatch ' > ').Count`

«Файла нет» — файл создаётся задачей; это не «собрано 0». Исполнитель снимает числа этими командами
до и после и пишет в отчёт число и код сбора.

### Task 0: измеритель тёплого разбора и замер «до» (оркестратор)

**Files**
- Edit: `docs/superpowers/design/2026-11-30-not-comparable-breakdown/measure_breakdown.py`

**Что добавить**
- Ключ `--time-offer <id>` с `--repeat <n>` (по умолчанию 3): в одном процессе один прогревочный
  вызов `tenders.our_price_offer` этого оффера (собирает и кладёт сцену в кэш этапа, ключ включает
  `offer_id`), затем `n` измеряемых вызовов того же оффера с теми же параметрами (ряд ИПЦ 1). В
  результат — `timing: {offer, repeat, seconds: [...], median, cache_ttl_s, cache_size}`, где TTL и
  размер — значения `settings.STAGE_SCENE_CACHE_TTL_S` и `STAGE_SCENE_CACHE_SIZE` в этом процессе.
  При `cache_ttl_s == 0` скрипт падает с сообщением: тёплого замера без кэша не бывает.
- С `--time-offer` без прочих ключей скрипт не обходит остальные офферы (замер не зависит от них).

**Команда** (до и после — одна и та же, из `backend/`):
`PYTHONIOENCODING=utf-8 uv run python ../docs/superpowers/design/2026-11-30-not-comparable-breakdown/measure_breakdown.py --out ../tasks/not-comparable-breakdown/timing-before.json --time-offer 76 --repeat 3`
(«после» — `timing-after.json`). Медиана «до» — в журнале SDD и в devlog.

- [ ] Измеритель → прогон «до» (только чтение `gca_dev`) → коммит измерителя.

### Task 1: ответ — суммы КП, причины, узел семьи строки

**Files**
- Edit: `backend/services/our_price.py`, `backend/crud/our_price.py`, `backend/crud/our_price_load.py`
- Test: `backend/tests/unit/test_breakdown_totals.py` (новый; помощники — по образцу
  `test_analog_totals.py`, системы — `test_our_price_systems.py`),
  `backend/tests/integration/test_breakdown_api.py` (новый; сцены — по образцу
  `test_our_price_offer_api.py`: `stage`, `member_client`, `_offer_article`; доп. работы —
  `additional_works_row` из `tests/payloads.py`)

**Interfaces**
- Производит:

```python
# services/our_price.py
@dataclass(frozen=True)
class OfferTotals:
    ...  # прежние поля
    comparable_amount: Decimal
    no_history_by_reason: dict[str | None, StateBucket]

def outside_amount(totals: OfferTotals, kp_total: Decimal | None) -> Decimal | None: ...

# crud/our_price_load.py
class KpLineRow:
    ...
    breakdown_family_id: int | None = None
    breakdown_family_title: str | None = None

# crud/our_price.py
def _totals_view(totals: OfferTotals, rate: Decimal | None, kp_total: Decimal | None = None) -> dict: ...
```

- Ответ: `totals.comparable_amount: pair`; `totals.not_comparable.by_state.no_history.by_reason:
  {<reason|"none">: {lines, amount: pair}}` (ключ есть, только если есть корзина `no_history`);
  `totals.kp_total: pair | null`; `totals.outside_lines: pair | null`; у строки
  `breakdown_family: {id: int, title: str} | null`, `variant_id: int | null`.

**Утверждения** (спека §2, критерии 1–7)
- Критерий 1: две сравнимые работы и система в группе — `comparable_amount` = сумма трёх
  `kp_total_net`, системная — своей суммой строки.
- Критерий 2: работы `no_params`, `no_family` и системная строка без истории — корзины
  `{"no_params", "no_family", None}`; сумма строк и сумм корзин = корзина `no_history` точно.
- Критерий 3: строка с пустой ценой, количеством 2, стоимостью 1 200 при базе 20 % — `no_price` на
  `1000.00`; цена 600, количество 0 — так же. Сумма в корзине `no_price` и в `kp_total`.
- Критерий 4 (ядро): суммы с долями копейки (`0.004` в трёх строках) — `outside_amount` равен
  разности неокруглённых сумм, а не округлённых пар. Интеграция: сцена с доп. работой — `outside_lines`
  = её нетто; без неё — `"0.00"`; `kp_total` = сумма четырёх частей.
- Критерий 5: отрицательная стоимость строки и отрицательная доп. работа — равенство держится,
  `outside_lines` отрицательна.
- Критерий 6: неизвестный корень сметы — `kp_total`, `outside_lines` `null`, остальные поля есть.
- Критерий 7: статьи — `comparable_amount` и `by_reason` есть, `kp_total`, `outside_lines` — `null`;
  итоги участника в ответе этапа равны итогам разбора. Строки: с вариантом и перенесённым контекстом
  (семья варианта 11, контекста 12, `variant_id` 101) — `breakdown_family = {id: 11, title: <семья 11>}`,
  `family` — название семьи 12; без варианта с контекстом в семье — семья контекста; вне контекста —
  `null`.
- Прежние наборы: ожидания меняются только добавлением новых ключей.

**Проверка**
- В итерациях: `cd backend && uv run pytest tests/unit/test_breakdown_totals.py tests/unit/test_analog_totals.py tests/unit/test_our_price_systems.py tests/integration/test_breakdown_api.py`.
  ДО: `test_breakdown_totals.py` — файла нет, `test_analog_totals.py` — 56, `test_our_price_systems.py`
  — 38, `test_breakdown_api.py` — файла нет (сбор «до» — только двух существующих файлов: 94).
  ПОСЛЕ: 56 + 38 без изменений, `test_breakdown_totals.py` — не меньше 7 (критерии 1, 2, 3 — два
  случая, 4 ядро, 5, отрицательная доп. работа ядра), `test_breakdown_api.py` — не меньше 9
  (критерии 3–7, статьи, ответ этапа, три случая `breakdown_family`).
- Один раз в конце: `uv run pytest tests/integration/test_our_price_offer_api.py tests/integration/test_our_price_round_api.py tests/integration/test_stage_cache_api.py`.
  ДО и ПОСЛЕ — 149 + 73 + 24 = 246 (новых тестов в этих файлах нет, правятся только ожидаемые наборы
  ключей). `uv run ruff check .`

- [ ] Тесты (красные) → реализация → зелёные → коммит.

### Task 2: вход в очередь каталога без контекста

**Files**
- Edit: `frontend/src/pages/families/entryParams.ts`, `FamiliesPage.tsx`, `SuggestionsTab.tsx`
- Test: `frontend/src/pages/families/entryParams.test.ts` (новый),
  `FamiliesPage.suggestionLink.test.tsx` (дополнить)

**Interfaces**
- Производит:

```ts
// entryParams.ts — новый вариант Entry (спека §5)
| { tab: "suggestions"; queue: "list" | "new" | "zones"; target: null }
// SuggestionsTab: новый проп
initialQueue?: QueueTab  // при null-цели и null-цепочке задаёт очередь
```

- `suggestionTargetOf` и `chainTargetOf` в `FamiliesPage` для нового варианта дают `null` (различать
  по наличию `contextId` / `chainId`); третья функция того же вида даёт очередь входа без цели.
- `FamiliesPage` передаёт `initialQueue` из входа без цели; `key` вкладки учитывает очередь
  входа, чтобы повторный вход по ссылке сменил очередь (тот же приём, что `chainTarget`).

**Утверждения** (спека §5, критерий 16, Review Focus 5)
- `/families?tab=suggestions` → `{queue: "list"}`; `&queue=new`, `&queue=zones` — свои.
- `&queue=xxx` — `null`; `&unit=5` без `context` — `null`.
- Прежние входы (`context`, `context+tab=suggestions`, `chain`, `journal`) — прежние результаты.
- Страница: вход `?tab=suggestions&queue=zones` открывает вкладку «Предложения» с очередью «Зоны»,
  без карточки цепочки; смена адреса на `?tab=suggestions&queue=new` — очередь «Новые».

**Проверка**
- `cd frontend && npx vitest run src/pages/families/` (запуск из `C:\…` с заглавной буквой диска),
  `npx tsc -b`, `npx eslint src/pages/families`.
- ДО: каталог `src/pages/families/` — 1392; `entryParams.test.ts` — файла нет;
  `FamiliesPage.suggestionLink.test.tsx` — 32. ПОСЛЕ: `entryParams.test.ts` — не меньше 9 (три
  очереди, `xxx`, `unit` без `context`, четыре прежних входа), `suggestionLink` — не меньше 34;
  каталог — не меньше 1392 + 11 = 1403, прежние 1392 зелёные.

- [ ] Тесты (красные) → реализация → зелёные → коммит.

### Task 3: модель блока и тексты

**Files**
- Create: `frontend/src/pages/tenders/our-price/breakdownModel.ts`, `breakdownModel.test.ts`
- Edit: `frontend/src/types/domain.ts`, `ourPriceCopy.ts`, `src/test/fixtures.ts`

**Interfaces**
- Потребляет: ответ задачи 1.
- Производит:

```ts
// types/domain.ts
OurPriceTotals: + comparable_amount: MoneyPair | null; kp_total: MoneyPair | null; outside_lines: MoneyPair | null
OurPriceNotComparable.by_state.no_history: + by_reason?: Partial<Record<NoHistoryReason | "none", {lines: number; amount: MoneyPair | null}>>
OurPriceLine: + breakdown_family: { id: number; title: string } | null; variant_id: number | null

// breakdownModel.ts
export type GroupKey = "waiting" | "catalog" | "contractor" | "object" | "no_analog";
export type ReasonKey = Exclude<OurPriceLineState, "comparable" | "unit_mismatch" | "no_history">
  | `no_history:${NoHistoryReason | "none"}`;
export interface BreakdownReason { key: ReasonKey; lines: number; amount: MoneyPair | null }
export interface BreakdownGroup { key: GroupKey; reasons: BreakdownReason[]; lines: number; amount: MoneyPair }
export type StripPartKey = "compared" | "cannot" | "ask" | "unit_mismatch" | "outside";
export interface StripPart { key: StripPartKey; amount: MoneyPair; lines: number | null }
export type ShareMode = { kind: "shares" } | { kind: "list"; why: "zero_total" | "negative" };

export function breakdownGroups(totals: OurPriceTotals): BreakdownGroup[];
export function stripParts(totals: OurPriceTotals, groups: BreakdownGroup[]): StripPart[];
export function stripShareMode(kpTotal: MoneyPair, parts: StripPart[], groups: BreakdownGroup[]): ShareMode;
export function groupShareMode(tile: MoneyPair, groups: BreakdownGroup[]): ShareMode;
export function shareOf(part: MoneyPair | null, whole: MoneyPair): number;   // по net, проценты
export function lineReasonKey(line: OurPriceLine): ReasonKey | null;
export function flatLines(lines: OurPriceLine[], reason: ReasonKey): OurPriceLine[];
export interface VariantNode { id: number | null; labelParts: Array<{ name: string; text: string; warn: boolean }> | null;
  fallbackLabel: string | null; amount: MoneyPair; rows: OurPriceLine[]; contextId: number | null }
export interface FamilyNode { id: number | null; title: string | null; amount: MoneyPair; lines: number; variants: VariantNode[] }
export function familyTree(lines: OurPriceLine[], reason: ReasonKey): FamilyNode[];
export function rowNeedsParams(row: OurPriceLine, variant: VariantNode): boolean;
// ourPriceCopy.ts
export const BREAKDOWN_COPY: { ... }  // таблица «Тексты»
```

- Порядок групп и причин — таблица спеки §4.2; `unknown_vat_base` — последней причиной группы
  «вопрос подрядчику» (страховка §4.2). Суммы пар — `addDecimalStrings` по `net` и `shown`.
- `stripParts`: часть `outside` — только при `outside_lines` не ноль; `kp_total = null` — `[]`.
- `VariantNode.contextId` — `context_id` самой дорогой строки варианта; `labelParts` — главные
  (`role === "main"`) параметры самой дорогой строки через `paramText`/`paramWarn`; без главных —
  `fallbackLabel = variant_label`; у ключа `null` — обе `null` (подпись «вариант не определён»).

**Утверждения** (спека §4, критерии 9–12)
- Критерий 9: группы = суммы причин; пустые группы и причины отсутствуют; корзина
  `unknown_vat_base` попадает в «вопрос подрядчику» с `amount: null`.
- Критерий 10: `kp_total = 0` — `list/zero_total`; отрицательная часть, отрицательные
  `outside_lines` — `list/negative`; пример «1 000 / +2 000 / −1 000» — `list/negative`; плитка `≤ 0`
  или отрицательная группа — `groupShareMode` `list`; отрицательная причина при положительных
  группах (`lump_sum` 200, `no_price` −150, `in_progress` 50: плитка 100, группы по 50) —
  `groupShareMode` `list/negative`; всё положительное — `shares`.
- `shareOf` ничего не обрезает: экран зовёт его только в режиме `shares`, где по построению целое
  `> 0` и все части `≥ 0`, поэтому результат лежит в 0…100. Целое `≤ 0` или часть `null` — `0`;
  `NaN` не бывает ни при каком входе.
- Критерий 11: `no_price` с ненулевой суммой — своя доля; с нулевой — `shareOf = 0` (экран пишет
  «без доли»).
- Критерий 12: две семьи с одним названием и id 11 и 21 — два узла; строка с `breakdown_family`
  {11, «Семья 11»}, `family` «Семья 12», `variant_id` 101 — в узле 11 с подписью «Семья 11», соседняя
  строка узла с иным `family` подпись не меняет; строка без варианта с семьёй контекста — в своей
  семье, вариант `id: null`. Порядок — по убыванию суммы, при равных — по подписи, затем по ключу.
- Строки без суммы — ноль в узле, в конце варианта (Review Focus 3).
- `rowNeedsParams`: строка с `source: "stale"` или `path_conflict` главного параметра при иной
  подписи — `true`; совпадающая — `false`.
- `flatLines` — по убыванию `kp.total.net`, при равных — порядок входа.

**Проверка**
- `cd frontend && npx vitest run src/pages/tenders/our-price/breakdownModel.test.ts src/pages/tenders/our-price/ourPriceCopy.test.ts`,
  `npx tsc -b`, `npx eslint src/pages/tenders/our-price src/types src/test`.
- ДО: `breakdownModel.test.ts` — файла нет; `ourPriceCopy.test.ts` — 101; каталог
  `src/pages/tenders/our-price/` — 1193. ПОСЛЕ: `breakdownModel.test.ts` — не меньше 16 (критерии 9,
  10 — шесть случаев, 11, 12 — четыре случая, строки без суммы, `rowNeedsParams`, `flatLines`),
  `ourPriceCopy.test.ts` — не меньше 102 (`BREAKDOWN_COPY` дословно); каталог — не меньше 1210, прежние
  1193 зелёные (фикстуры дополняются новыми полями, ожидания прежних тестов не меняются).

- [ ] Тесты (красные) → реализация → зелёные → коммит.

### Task 4: блок на странице

**Files**
- Create: `frontend/src/pages/tenders/our-price/NotComparableBreakdown.tsx`, `NotComparableBreakdown.test.tsx`
- Edit: `OurPriceOfferPage.tsx`, `OurPriceOfferPage.test.tsx`

**Interfaces**
- Потребляет: модель и `BREAKDOWN_COPY` задачи 3; `LineParamsCell`, `RecalcOverlay`, `pick`, `formatMoney`.
- Производит:

```tsx
export function NotComparableBreakdown(props: {
  offer: OurPriceOffer; vat: VatView; canOpenCatalog: boolean; onOpenLine: (positionItemId: number) => void;
}): JSX.Element | null
```

- `OurPriceOfferPage` рисует его между `OfferTiles` и `PerSqmStrip` внутри `RecalcOverlay`, только при
  `filter === "not_comparable"` и `totals !== null`; `key` от фильтра и оффера сбрасывает состояние.
  `canOpenCatalog = currentUser?.role === "admin"`.

**Утверждения** (спека §3, §4.3, §4.4, критерии 8, 12–15, Review Focus 1, 2, 4)
- Критерий 8: блока нет при `all` и других плитках; есть при «Не с чем сравнить»; повторное нажатие
  и «Все строки» убирают его; новое нажатие — без выбора и подсветки.
- Критерий 12 (экран): «вопрос подрядчику» — плоский список; остальные — семьи → варианты → строки,
  свёрнуто по умолчанию; нажатие строки вызывает `onOpenLine(position_item_id)`; конфликтная строка
  показывает свой `LineParamsCell`, совпадающая — нет.
- Критерий 13: «Спросить подрядчика» выбирает `lump_sum`, без него — `no_price`; «Пока не умеет
  сравнить» подсвечивает четыре группы и не меняет выбор; нажатие причины снимает подсветку;
  повторное нажатие причины снимает выбор. В режиме списка частей — то же на карточках частей.
- Критерий 14: `member` не видит «Открыть в очереди» и «В каталоге»; `admin` видит:
  `/families?tab=suggestions`, у `no_zone` — `/families?tab=suggestions&queue=zones`, «В каталоге» —
  `/families?context=<context_id самой дорогой строки варианта>`, у варианта без `context_id` — нет.
- Критерий 15: переключение вида НДС меняет суммы блока, ширины сегментов (`style.width`) — нет.
- Пороги: 31 семья — 30 и «Показать ещё»; 51 строка варианта / плоского списка — 50 и «Показать ещё»
  (Review Focus 1).
- Выбранная причина пропала после пересчёта (новые данные без неё) — выбора нет, списка нет
  (Review Focus 2).
- `kp_total = null` — полосы и частей нет, группы есть.

**Проверка**
- `cd frontend && npx vitest run src/pages/tenders/our-price/` (из `C:\…`), `npx tsc -b`,
  `npx eslint src/pages/tenders/our-price`.
- ДО: `NotComparableBreakdown.test.tsx` — файла нет; `OurPriceOfferPage.test.tsx` — 86; каталог — число
  ПОСЛЕ задачи 3 из её отчёта (не меньше 1210). ПОСЛЕ: `NotComparableBreakdown.test.tsx` — не меньше 14
  (критерии 12–15, пороги, пропавшая причина, `kp_total = null`), `OurPriceOfferPage.test.tsx` — не
  меньше 88 (критерий 8: появление, уход, сброс); каталог — ДО + не меньше 16.

- [ ] Тесты (красные) → реализация → зелёные → коммит.

## Снятия (оркестратор, копия дерева)

Каждое снятие обязано уронить названный тест:

| Снятие | Падает |
|---|---|
| `comparable_amount` пропускает системные строки групп | задача 1, критерий 1 |
| системная строка без истории — в корзине своей лестницы, а не `None` | задача 1, критерий 2 |
| `outside_amount` от округлённых пар | задача 1, критерий 4 (ядро) |
| `outside_amount` ограничен снизу нулём | задача 1, критерий 5 |
| статьи получают `kp_total` участника | задача 1, критерий 7 (статьи) |
| `breakdown_family` из семьи контекста при наличии варианта | задача 1, критерий 7; задача 3, критерий 12 |
| `stripShareMode` не смотрит группы внутри «пока не умеет» | задача 3, пример «1 000 / +2 000 / −1 000» |
| `stripShareMode` не смотрит `outside_lines` | задача 3, отрицательные `outside_lines` |
| `groupShareMode` не смотрит причины | задача 3, пример «200 / −150 / 50» |
| узел семьи по `title` вместо `id` | задача 3, две семьи с одним названием |
| ссылки каталога без проверки роли | задача 4, критерий 14 |
| состояние блока не сбрасывается сменой фильтра | задача 4, критерий 8 |
| `parseEntry` принимает любую очередь без контекста | задача 2, `&queue=xxx` |

## Финал (оркестратор)

- Время: команда задачи 0 с `--out …/timing-after.json` — медиана не больше +10 % к «до».
- После задачи 4: скрипт, дополненный критерием 17, — у всех офферов с итогами
  `kp_total − (comparable_amount + unit_mismatch_amount + not_comparable.total + outside_lines)` —
  копейки округления, сумма `by_reason` = корзина `no_history`.
- Снимок стенда (Playwright через системный Chrome) у офферов 76, 79, 70 в светлой и тёмной теме
  против макета (критерий 18). Снимки — вне гита (реальные данные).
- Devlog `docs/devlog/2026-11-30-not-comparable-breakdown.md`; карта — пункт А13 и п. 10 «Если
  начинать завтра». `AGENTS.md` не меняется.

## Команды проверки

- По задаче: в самой задаче.
- По фиче целиком: `just ci` в GitHub Actions; замер и снимок — в финале.
