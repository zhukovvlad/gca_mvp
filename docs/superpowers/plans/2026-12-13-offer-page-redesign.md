# План: новый облик страницы «КП против нашей цены» и панели строки

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Спека:** [`docs/superpowers/specs/2026-12-13-offer-page-redesign-design.md`](../specs/2026-12-13-offer-page-redesign-design.md),
редакция 4 (гейт 2 одобрен пользователем 13.12.2026 после ревью Codex редакции 4 — замечаний нет)
**Дизайн:** [`docs/superpowers/design/2026-12-13-offer-page-redesign.md`](../design/2026-12-13-offer-page-redesign.md)
и макет `docs/superpowers/design/2026-12-13-offer-page-redesign/` (`page.html`, `panel.html`, `tokens.css`,
`badges.css`, `badges.js`)
**Ветка:** `feat/offer-page-redesign`, черновой PR #137
**Гейт 3 одобрен пользователем 13.12.2026** после ревью Codex редакции 3 (замечаний нет).

**Редакция 3, 13.12.2026** — по ревью Codex редакции 2: 21 тест плиток распределён по владельцам, а не
переносится целиком в `OfferComposition.test.tsx`; `breakdownModel.ts` — в Files задачи 5; подписи приведения
панели — отдельным новым сценарием A5.4а, прежний A5.4 не меняется (задачи 5, 6).

**Редакция 2, 13.12.2026** — по ревью Codex редакции 1:

- пилюли «Параметров цен» — только на странице участника, вариантом `PriceControls`; экран этапа и файл КП
  не меняются; `collisionPadding` проходит через обёртку `popover.tsx` в `Positioner` (задача 4);
- шкала панели получает и аналоги работы, и ставки договоров ступени системы из показанного ответа
  (задача 6);
- карточка без ₽/м² и без причины — прочерк; сценарий «Единая → Без НДС» остаётся тестом страницы
  (задача 4);
- возврат фокуса — у источников открытия панели (строка таблицы, строка разбора) и запасная точка при
  входе по `?line=`, тестом настоящей страницы (задача 6);
- «Проверка» каждой задачи — точные числа до и после для команды целиком; перенос 21 теста плиток —
  один к одному; строки процента сервера — без знака плюс (задачи 1, 3–6).

**Редакция 1, 13.12.2026.**

**Goal:** страница разбора участника и панель строки — в облике макета на новых токенах всего приложения;
сервер отдаёт три поля, без которых макету нечего показать.

**Architecture:** сначала сервер (три поля, вид не меняется), затем токены и шрифты на всё приложение и тона
по смыслу, затем страница (общие метки, карточка вывода, состав КП, таблицы) и панель на тех же метках;
приёмка — снимками стенда рядом с макетом. Логика, которую тесты должны видеть без отрисовки (сочетания
карточки, нулевой процент, геометрия шкал), — в чистых модулях.

**Tech Stack:** FastAPI, SQLAlchemy 2.0, pytest; React 19, TypeScript, Tailwind 4, shadcn/ui (Base UI),
Vitest, Testing Library.

## Global Constraints

- **Только облик** (дизайн §2): ни одна функция, действие, фильтр, сортировка, роль и состояние не теряются
  (сверка — дизайн §2 и §8). Новые функции — не-цели (дизайн §6).
- **Деньги на клиенте не считаются** (дизайн §7, `AGENTS.md` инвариант денег): денежные подписи — строки
  ответа; сравнения — `compareDecimalStrings`; `Number()` — только для геометрии шкал и полос, как в
  `breakdownModel.ts` (`shareOf`) (дизайн §5.2).
- **Компоненты — только shadcn/ui** (`npx shadcn add`), свои — лишь там, где shadcn нет (дизайн §7).
- **Тексты** — в `ourPriceCopy.ts` и `paramsCopy.ts`, новые подписи — дословно из макета (дизайн §5.4);
  сообщения сервера остаются серверными.
- **Лоадеры** — на сером слое, старые цифры видны (дизайн §7).
- **Значения токенов** — дословно из `tokens.css` макета и таблиц спеки §1.1 и дизайна §4.1.
- **Тона `--delta-*`** — только знак «КП против наших договоров» на экранах `pages/tenders/our-price/`;
  сравнение договоров и свод этапа — прежние тона (спека §1.3).
- Репозиторий публичный: в тестах и фикстурах — вымышленные объекты, подрядчики и цены.
- Vitest — из пути с заглавной `C:` (`cd C:/Users/zhukov_v/Projects/GCA_MVP/frontend`), иначе модули
  грузятся дважды. Тестовая база бэкенда — `TEST_DATABASE_URL="postgresql+psycopg://postgres@localhost:5459/gca_test"`.
- Фронт-стенд 5175 работает из этой папки: после пуша — `git checkout main` (стенд 8260 — на `main`).
- Исполнители — Sonnet 5.5 с рассуждением, модель указывается в каждом вызове. Исполнитель гоняет только
  наборы из «Проверки» своей задачи, ruff/eslint по тронутым файлам и `tsc`.
- **Без локального `just ci` перед пушем** — отступление от `AGENTS.md` §9.3 по решению пользователя
  07.10.2026 (расширено 11.10 и 13.10.2026): перед пушем — наборы «Проверки» затронутых задач и страж
  документации; полный набор — workflow на финальном коммите (финал). Отступление называется в devlog.
- **Проверки по риску** (решения пользователя 28.10 и 10.11.2026): ревью общим агентом Opus с узким брифом,
  не больше 7 снятий на задачу, — у задач 1 (контракт API), 4 (модель карточки) и 6 (кадр панели и режим
  «Своё правило»). Задачи 2, 3, 5 — приёмка оркестратором: тесты и снимки стенда рядом с макетом. Итоговое
  ревью — Codex.

## Review Focus

Случаи, которые спека подразумевает, а обычный тест компонента легко пропустит. Тест на каждый — в задаче,
которая владеет кодом.

1. **КП без базы НДС при «Единая»** — история, медиана, шкала, таблица «Все договоры» и итоговая вилка
   статей в одной ставке; цена договора класса одна (спека §2.6) → задачи 4 и 5.
2. **`"-0.0"`** в `class_median_pct` и `to_lowest_pct` — нейтральный ноль без знака и тона (спека §2.5) →
   задачи 4 и 6.
3. **Медиана есть, процента нет** (нет площади, медиана ≤ 0) — без `Infinity`, `NaN` и процента
   (спека §2.4) → задача 4.
4. **Задержанный номинальный ответ панели** — подписи приведения называют ряд показанных цифр (спека §2.3)
   → задача 6.
5. **Совпавшие точки шкал** — один аналог, равный КП; КП, равное договору; все цены одинаковы — без деления
   на ноль, одна отметка (дизайн §4.3, §4.4) → задача 4 (`scaleGeometry`), задача 6.

## Структура файлов

- Backend — Edit: `backend/crud/our_price.py`; Test: `backend/tests/integration/test_our_price_offer_api.py`.
- Типы и фикстуры — Edit: `frontend/src/types/domain.ts`, `frontend/src/test/fixtures.ts`.
- Токены — Edit: `frontend/src/index.css`, `frontend/package.json`, лок; `components/ui/{card,dialog,sheet,alert-dialog}.tsx`
  через `--font-heading`, без правки файлов; `font-serif` — `pages/contracts/ContractLinePage.tsx`,
  `pages/families/JournalCard.tsx`, `pages/passport/CategoryTable.tsx`; `font-mono` — 48 файлов (спека §1.2).
- Тона — Edit: `our-price/{OfferTiles,OfferArticlesTable,ParticipantCard,ArticlesMatrix,TargetCards,ReferenceRows,ReferenceTargetDialog,AnalogsTable,NotComparableBreakdown}.tsx`,
  `pages/contracts/{SuspectItem,TwinPair}.tsx`.
- Страница — Create в `frontend/src/pages/tenders/our-price/`: `OfferMarks.tsx`, `verdictModel.ts`,
  `scaleGeometry.ts`, `VerdictCard.tsx`, `AllContractsTable.tsx`, `OfferComposition.tsx`; Edit:
  `OurPriceOfferPage.tsx`, `PriceControls.tsx`, `NotComparableBreakdown.tsx`, `OfferArticlesTable.tsx`,
  `OfferLinesTable.tsx`, `OfferTree.tsx`, `LineParamsCell.tsx`, `LineStateText.tsx`, `ourPriceCopy.ts`;
  Delete: `PerSqmStrip.tsx`, `OfferTiles.tsx` (их работу берут `VerdictCard` и `OfferComposition`).
- Панель — Create: `our-price/PanelVerdict.tsx`, `our-price/PanelScale.tsx`; Edit: `LineSheet.tsx`,
  `WorkParamsSection.tsx`, `AnalogsTable.tsx`, `TargetCards.tsx`, `ExcludedAnalogs.tsx`, `paramsCopy.ts`.
- Документы (задача 1 и финал) — Edit: `docs/reference/screens.md`; Create:
  `docs/devlog/2026-12-13-offer-page-redesign.md`.

## Решения плана, которых нет в спеке

1. **Семь задач:** 1 — сервер; 2 — токены и шрифты; 3 — тона по смыслу; 4 — общие метки и карточка вывода;
   5 — состав КП, разбор, статьи и строки; 6 — панель; 7 — приёмка и финал (оркестратор). Порядок —
   спеки §3; задачи 2 и 3 разведены: таблицу тонов можно отвергнуть, приняв шрифты.
2. **Медиана сервера** — `_median` из `services/our_price.py`, та же, что внутри `pct_to_median`, а не
   `price_basis.median`: два поля одной карточки не должны разойтись на правиле чётного пула.
3. **`to_lowest_pct`** считается в `_line_view` из `result.to_ours_unit` и `result.ours` при
   `result.state is LineState.comparable`; деление — в `localcontext(_CONTEXT)`, формат — `pct_str`.
4. **Метки пяти форм** — один файл `OfferMarks.tsx` в `our-price/`: снаружи их никто не зовёт.
5. **Сочетания карточки и знак процента** — чистый модуль `verdictModel.ts`; **геометрия шкал** обоих
   экранов — `scaleGeometry.ts` (вырожденный диапазон, совпавшие точки, ось «N тыс»). Обе шкалы рисуются
   SVG без библиотеки графиков: точки, пунктир медианы, черта КП.
6. **«Параметры цен» — две пилюли с `Popover`** shadcn, внутри — нынешние `VatModeControls` и
   `InflationControls` без правки — **только на странице участника**: `PriceControls` получает вариант
   `variant="menus"`, по умолчанию `"inline"` — нынешний вид, его и оставляют экран этапа и файл КП
   (спека §1.3). Обёртка `components/ui/popover.tsx` пропускает `collisionPadding` в
   `PopoverPrimitive.Positioner` (сейчас `PopoverContent` его не принимает — TS2322); меню вызывают её с
   `collisionPadding={12}`.
7. **Сжатая шапка панели** — `IntersectionObserver` на блоке вывода панели: вывод ушёл за верх — в шапке
   появляется сжатый вывод.
8. **Шрифт** — пакет `@fontsource-variable/inter` (кириллица входит); `@fontsource-variable/geist` убирается
   из `index.css` и `package.json`.
9. **Тесты плиток и полосы ₽/м² страницы** (`tile-*`, `per-sqm-strip`, `strip-*` в
   `OurPriceOfferPage.test.tsx`) переписываются на месте, на новые `data-testid` карточки, — сценарии
   остаются тестами страницы, число их не меняется. `OfferTiles.test.tsx` (21 тест) удаляется, его проверки
   расходятся по владельцам, ни одна не теряется:

   | Сценарий `OfferTiles.test.tsx` | Тестов | Куда |
   |---|---|---|
   | «КП на м²» и плитки (цена за м² и фильтры вместе) | 1 | `OurPriceOfferPage.test.tsx` — совместный сценарий карточки и состава |
   | щелчок по плитке свежих — фильтр, повторный — снятие | 1 | `OfferComposition.test.tsx` |
   | покрытие свежих: функция подписи (`it.each`) | 4 | `ourPriceCopy.test.ts` |
   | покрытие свежих: плитка (`it.each`) | 4 | `OfferComposition.test.tsx` |
   | покрытие свежих: карточка участника (`it.each`) | 4 | `ParticipantCard.test.tsx` |
   | ноль у непустого покрытия — нулём, пустое — прочерком | 1 | `OfferComposition.test.tsx` |
   | фильтры строк по свежим расценкам (`matchesFilter`) | 4 | `offerFilter.test.ts` (новый) |
   | подсказка «не разобраны» называет комплекты | 1 | `OfferComposition.test.tsx` |
   | нейтральные подписи плиток | 1 | `OfferComposition.test.tsx` |
10. **Возврат фокуса.** У строки таблицы и строки разбора — кнопка открытия в ячейке наименования
    (`data-line-open="<id>"`), клик по строке остаётся. Страница запоминает элемент, с которого открыта
    панель; `LineSheet` получает `returnFocus` и отдаёт его в `finalFocus` попапа Base UI (`SheetContent`
    пропускает свойства в `Popup`). Запасная точка — кнопка открытия этой строки, если она на экране, иначе
    заголовок H1 (`tabIndex={-1}`) — при прямом входе по `?line=`.

## Задачи

### Task 1: три поля сервера

**Files**
- Edit: `backend/crud/our_price.py` (`_participant_view`, `_line_view`, `build_line_view`)
- Test: `backend/tests/integration/test_our_price_offer_api.py`
- Edit: `frontend/src/types/domain.ts`, `frontend/src/test/fixtures.ts`, `docs/reference/screens.md`

**Interfaces**
- Потребляет: `_median`, `_CONTEXT` (`services/our_price.py`), `pct_str` (`crud/stage_summary.py`),
  `money_pair`, `show_rate`, `_inflation_view`, `LineState` (существуют).
- Производит (форма ответа):

```ts
interface OurPriceParticipant { class_median_per_sqm: MoneyPair | null }   // рядом с class_median_pct
interface OurPriceLine { to_lowest_pct: string | null }                    // рядом с to_lowest_unit
interface OurPriceLineView { inflation?: OurPriceInflation }               // нет ключа — номинал
```

**Утверждения**
- `class_median_per_sqm` считается при любом `state` участника, вне ветки `ok`; `null` только при пустом
  `class_pool`; ставка — `show_rate(participant, single_rate)` (спека §2.1).
- Нечётный пул класса — средний договор; чётный — среднее двух средних, и
  `class_median_pct == pct_str((per_sqm.net / class_median_per_sqm.net − 1) × 100)` на том же ответе.
- `single_rate=20` — `class_median_per_sqm.shown` = нетто × 1,2 по правилу `money_pair`.
- Участник `unknown_vat_base`: без `single_rate` — `net` есть, `shown` пуст; с `single_rate` — `shown` в ней.
- Объект без площади: `class_median_per_sqm` есть, `class_median_pct` — `null`.
- Нет договоров класса — `class_median_per_sqm` `null`.
- `to_lowest_pct` — строка `pct_str` без знака плюс: КП 120 при самой низкой 100 — `"20.0"`, КП 80 —
  `"-20.0"`; цена равна — `"0.0"`; разница −0,04 % — `"-0.0"` (не нормализуется); знак «+» добавляет
  интерфейс (спека §2.2).
- Система со ставками класса на ступени — процент к минимуму класса; без них — к минимуму всех ставок
  ступени; ответ панели с другими `level`/`scope` — процент к самой низкой новой ступени.
- `to_lowest_pct` — `null` у строки `unit_mismatch` и у строки без аналогов; одинаков без `single_rate` и
  с `single_rate=20`.
- Ответ панели с рядом: `inflation` равен `inflation` ответа страницы того же запроса; без ряда ключа нет —
  действующий `test_without_a_series_the_answer_has_no_inflation_key_anywhere` зелёный без правки (спека §2.3).

**Имена**
- Заводятся: поля `class_median_per_sqm`, `to_lowest_pct`, `inflation` (в ответе панели).
- Существуют, проверено `grep`-ом: `_participant_view`, `_line_view`, `build_line_view`, `_median`,
  `pct_to_median`, `pct_str`, `money_pair`, `show_rate`, `_inflation_view`, `class_median_pct`,
  `to_lowest_unit`, `test_without_a_series_the_answer_has_no_inflation_key_anywhere`.

**Проверка**
- `cd backend && uv run pytest tests/integration/test_our_price_offer_api.py tests/integration/test_our_price_round_api.py tests/integration/test_our_price_inflation.py tests/integration/test_our_price_single_rate.py -n 0`
  — зелёная; до задачи выбирает 292 теста (159 + 84 + 26 + 23), после — 310: 18 новых тестов в
  `test_our_price_offer_api.py` — 7 на `class_median_per_sqm` (нечётный пул, чётный пул и согласие с
  процентом, `single_rate`, без базы без ставки, без базы со ставкой, нет площади, нет договоров класса),
  10 на `to_lowest_pct` (плюс, минус, `"0.0"`, `"-0.0"`, система по классу, система по всей ступени, смена
  ступени, разные единицы, нет аналогов, независимость от ставки), 1 на `inflation` с рядом.
- `cd C:/Users/zhukov_v/Projects/GCA_MVP/frontend && npx tsc -b` — зелёная (типы и фикстуры).
- `just check-agents-index` — 18 из 18.

### Task 2: токены и шрифты на всё приложение

**Files**
- Edit: `frontend/src/index.css`, `frontend/package.json`, лок-файл
- Edit: `pages/contracts/ContractLinePage.tsx`, `pages/families/JournalCard.tsx`, `pages/passport/CategoryTable.tsx`
- Edit: файлы с `font-mono` (спека §1.2: 123 вхождения в 48 файлах)
- Test: `pages/contracts/SuspiciousTab.test.tsx`, `pages/tenders/our-price/OfferLinesTable.test.tsx`
  (их проверки `font-mono` — по правилу §1.2)

**Interfaces**
- Производит: CSS-переменные `--delta-up`, `--delta-up-bar`, `--delta-up-soft`, `--delta-down`,
  `--delta-down-bar`, `--delta-down-soft`, `--track`, `--object-data`, `--object-data-soft`,
  `--suspect-twin`, `--suspect-twin-soft`, `--catalog-wait` в обеих темах и Tailwind-имена
  `--color-<то же>` в `@theme inline`; `--font-heading: var(--font-sans)`.

**Утверждения**
- Значения токенов в обеих темах — дословно из `tokens.css` макета; `--text-tertiary` светлая `#6E6B64`,
  тёмная `#9C998F`; `--mark-contractor` тёмная `#A585E6`, `-soft` `#33293F`; тени тёмной темы — 0,4 и 0,5
  (спека §1.1).
- `--font-sans` начинается с `"Inter Variable"`; шрифт подключён пакетом; Geist нигде не импортируется;
  `--font-mono: Consolas, Menlo, monospace`; `--font-display` не заводится.
- Заголовки `Dialog`, `Sheet`, `Card`, `AlertDialog` — Inter; `font-serif` остаётся только у H1 страниц
  (`PageHeader` с `serif`, H1 страниц тендера и паспорта) и логотипа.
- `font-mono` у денег, количеств, процентов и счётчиков заменён на `tabular-nums`; остаётся у пункта сметы
  (`section_ref`) и кодов статей и классификатора (правило спеки §1.2).
- Раскладка соседних экранов не меняется (спека §1.3).

**Имена**
- Заводятся: токены из Interfaces.
- Существуют, проверено `grep`-ом: `--font-sans`, `--font-serif`, `--font-mono`, `--font-heading`,
  `--text-tertiary`, `--mark-contractor`, `--shadow-popover`, `--shadow-modal`, `PageHeader`.

**Проверка**
- `cd C:/Users/zhukov_v/Projects/GCA_MVP/frontend && npx vitest run src/pages/contracts/SuspiciousTab.test.tsx src/pages/tenders/our-price/OfferLinesTable.test.tsx`
  — зелёная; до — 96 тестов (24 + 72), после — 96.
- `npx tsc -b && npx eslint src` — зелёные; `npm run build` — собирается.
- Приёмка оркестратором: снимки стенда до и после в обеих темах — карточка тендера, этап, файл КП,
  сравнение договоров, «Подозрительные строки», журнал семей, паспорт, строка договора (спека §1.3).

### Task 3: тона по смыслу

**Files**
- Edit: `our-price/{OfferTiles,OfferArticlesTable,ParticipantCard,ArticlesMatrix,TargetCards,ReferenceRows,ReferenceTargetDialog,AnalogsTable,NotComparableBreakdown}.tsx`,
  `pages/contracts/{SuspectItem,TwinPair}.tsx`
- Test: `our-price/{AnalogsTable,LineSheet,OfferTree,OurPriceOfferPage}.test.tsx` — переписываются на
  месте; новые случаи — `ParticipantCard.test.tsx` (2), `ArticlesMatrix.test.tsx` (2), `TargetCards.test.tsx`
  (2: минус, ноль), `ReferenceBlocks.test.tsx` (1: минус у справочной строки), `ReferenceTargetDialog.test.tsx`
  (1: минус), `NotComparableBreakdown.test.tsx` (1: тона групп «Данные объекта» и «Ждёт разбора»),
  `pages/contracts/SuspiciousTab.test.tsx` (1: двойник)

**Interfaces**
- Потребляет: Tailwind-имена токенов задачи 2.

**Утверждения** (строки таблицы спеки §1.2)
- КП дороже наших договоров — `text-delta-up`, `bg-delta-up-bar`, `bg-delta-up-soft`; дешевле —
  `*-delta-down*` в `OfferTiles`, `OfferArticlesTable`, `ParticipantCard`, `ArticlesMatrix`; классов
  `*-warning*` и `*-info*` в этих местах нет.
- Отклонение от цели или справочной: плюс — `text-delta-up`, минус — `text-delta-down`, ноль — без тона,
  во всех трёх местах, включая `ReferenceTargetDialog`.
- Двойник — `suspect-twin` в `SuspectItem`, `TwinPair`, подсказке `twin` `AnalogsTable`; выброс остаётся
  `warning`; «с этим подрядчиком» и группа подрядчика остаются `mark-contractor`.
- Группа «Данные объекта» — `bg-object-data`, «Ждёт разбора» — `bg-catalog-wait`; подсказки «к
  сведению» — `info`.
- Негатив: `SummaryCell`, `PositionDrilldown`, `ComparePage`, `ContractCostChart` не правятся; их тесты
  (`PositionCell`, `StageSummaryTable`, `ContractCostChart`) зелёные без правки.
- Тесты тонов переписаны на новые классы, ни один не удалён (спека §1.4).

**Имена**
- Существуют, проверено `grep`-ом: `OfferTiles`, `OfferArticlesTable`, `ParticipantCard`, `ArticlesMatrix`,
  `TargetCards`, `ReferenceRows`, `ReferenceTargetDialog`, `AnalogsTable`, `NotComparableBreakdown`,
  `SuspectItem`, `TwinPair`, `GROUP_BG`, `SummaryCell`, `PositionDrilldown`.

**Проверка**
- `npx vitest run src/pages/tenders/our-price src/pages/contracts src/pages/tenders/summary src/pages/compare`
  — зелёная; до — 1834 теста (`our-price` 1346, `contracts` 186, `summary` 147, `compare` 155), после — 1844:
  `our-price` 1355, `contracts` 187, `summary` 147 и `compare` 155 без изменений.

### Task 4: общие метки и карточка вывода

**Files**
- Create: `our-price/OfferMarks.tsx`, `our-price/verdictModel.ts`, `our-price/scaleGeometry.ts`,
  `our-price/VerdictCard.tsx`, `our-price/AllContractsTable.tsx`
- Edit: `OurPriceOfferPage.tsx` (заголовок, `VerdictCard` на месте `PerSqmStrip`), `PriceControls.tsx`
  (вариант `"menus"`), `frontend/src/components/ui/popover.tsx` (`collisionPadding` в `Positioner`),
  `ourPriceCopy.ts`
- Delete: `PerSqmStrip.tsx`; его проверки в `OurPriceOfferPage.test.tsx` переписываются на месте (решение 9)
- Test: `verdictModel.test.ts`, `scaleGeometry.test.ts`, `VerdictCard.test.tsx`, `OfferMarks.test.tsx` (новые);
  `OurPriceOfferPage.test.tsx`, `OurPriceRoundPage.test.tsx`, `KpFilePage.test.tsx`

**Interfaces**
- Потребляет: поля задачи 1; `compareDecimalStrings`, `vatViewOf`, `VatView` (`money.ts`), `PER_SQM_REASON_LABEL`
  (существуют).
- Производит:

```ts
// OfferMarks.tsx — пять форм дизайна §4.2 и подписи строки
type ReasonTone = "wait" | "cat" | "con" | "obj" | "none" | "ref";
type TargetKind = "lowest" | "freshest" | "contractor" | "target" | "pinned";
function PricePosition(props: { position: "above" | "inside" | "below"; label: string }): JSX.Element;
function ReasonTag(props: { tone: ReasonTone; icon: ReactNode; text: string; href?: string }): JSX.Element;
function TargetMark(props: { kind: TargetKind; label?: string }): JSX.Element;
function ContextTag(props: { text: string; caption?: string }): JSX.Element;
function SourceMark(props: { icon: ReactNode; text: string }): JSX.Element;
function FamilyLabel(props: { name: string }): JSX.Element;
function ParamsList(props: { params: Array<{ name: string; value: string; released: boolean; note?: string }>; more?: number }): JSX.Element;

// verdictModel.ts
type PctSign = 1 | -1 | 0;
function pctSign(text: string): PctSign;                       // "-0.0" и "0.0" → 0
type VerdictKind =
  | { kind: "pct"; pct: string; sign: PctSign }                // есть per_sqm, медиана, процент
  | { kind: "no_pct"; reason: "median_not_positive" }         // есть per_sqm и медиана, процента нет
  | { kind: "no_per_sqm"; reason: "no_area" | "unknown_vat_base" | "no_estimate" | null }  // null — прочерк
  | { kind: "no_median"; why: "no_history" | "no_class" };
function verdictKind(participant: OurPriceParticipant, historyCount: number): VerdictKind;
function rankCounts(kp: Decimal, history: Decimal[]): { less: number; equal: number; more: number };

// PriceControls.tsx — новый проп, по умолчанию прежний вид
interface PriceControlsProps { variant?: "inline" | "menus" }
// components/ui/popover.tsx — PopoverContent дополнительно принимает
//   Pick<PopoverPrimitive.Positioner.Props, "collisionPadding">

// scaleGeometry.ts — только геометрия, деньги не печатает
interface ScalePoint { id: string; x: number; coincidesWithKp: boolean }
function scaleRange(values: number[]): { min: number; max: number };   // при min === max — окно вокруг цены
function axisTicks(range: { min: number; max: number }): number[];
function placePoints(values: Array<{ id: string; value: number }>, kp: number | null, range: { min: number; max: number }): ScalePoint[];
```

**Утверждения**
- `pctSign("-0.0") === 0`, `pctSign("0.0") === 0`, `pctSign("0.1") === 1`, `pctSign("-0.1") === -1`
  (спека §2.5).
- `verdictKind` по таблице спеки §2.4: четыре строки — четыре вида; `per_sqm`, медиана есть, процент
  `null` — `no_pct`; нет `per_sqm`, медиана есть — `no_per_sqm` с причиной из `per_sqm_reason`.
- Карточка `no_pct`: крупно ₽/м² КП и текст «процент к медиане не считается: медиана наших договоров
  класса не больше нуля», медиана числом и на шкале, сумма к нижней границе по `total.whole`; в тексте
  карточки нет `Infinity`, `NaN` и `%` у крупного числа.
- Процент и сумма «на весь объект» — каждый со своим знаком и тоном и своей базой рядом: «к медиане наших
  договоров класса · N ₽/м²» (N — `class_median_per_sqm`), «к нижней границе наших договоров класса —
  самому дешёвому из них, N ₽/м²» (N — нижняя граница `total.ours_class_per_sqm`); при одном договоре
  класса — «Наш договор класса» и без «— самому дешёвому» (дизайн §4.3).
- Нулевой процент — «0,0 %» без знака и тона, «КП на уровне медианы»; нулевой `total.whole` — «разница 0 ₽».
- `rankCounts` строгий: равные до копейки — `equal`; «ниже всех» — только при `less === 0 && equal === 0`.
- `scaleRange([v])` и `scaleRange([v, v])` дают `max > min`; `placePoints` помечает точку, совпавшую с КП,
  `coincidesWithKp`; ни одна координата не `NaN`.
- КП без базы НДС при `single_rate`: медиана, шкала и таблица «Все договоры» печатают `shown` того же ответа,
  что итоговая вилка статей — одно число договора класса (спека §2.6).
- Нет `per_sqm` и нет `per_sqm_reason` — `no_per_sqm` с `reason: null`, в карточке прочерк, не пустое место
  (действующий тест «нет ₽/м² и нет причины» переписан на карточку).
- Сценарий страницы для участника без базы: «Единая 20 %», затем «Без НДС» — после каждой стадии
  запрос несёт или не несёт `single_rate`, а карточка, шкала, таблица «Все договоры» и итоговая вилка
  статей печатают одно число договора класса из показанного ответа (`shown` при «Единой», прочерк вилки
  при «Без НДС»); маркера КП на шкале нет (действующий тест `single_rate` расширен).
- Меню НДС и приведения — `Popover` с `collisionPadding={12}` только при `variant="menus"`; содержимое —
  нынешние `VatModeControls`, `InflationControls`, без потери отказов и блокировок. Экран этапа и файл КП
  рисуют `PriceControls` без варианта — прежней строкой, их тесты зелёные без правки.
- `OfferMarks`: у каждой метки есть текст или значок с подписью (антицель «цвет — единственный носитель»).

**Имена**
- Заводятся: всё из Interfaces; копии в `ourPriceCopy.ts` — дословно из макета.
- Существуют, проверено `grep`-ом: `OurPriceParticipant`, `VatView`, `PerSqmStrip`, `PriceControls`, `VatModeControls`,
  `InflationControls`, `compareDecimalStrings`, `vatViewOf`, `PER_SQM_REASON_LABEL`.

**Проверка**
- `npx vitest run src/pages/tenders/our-price` — зелёная; до — 1355 тестов (после задачи 3), после — 1384:
  `verdictModel.test.ts` 11 (`pctSign` 4, `verdictKind` 5 — четыре вида и прочерк без причины, `rankCounts`
  2), `scaleGeometry.test.ts` 4, `VerdictCard.test.tsx` 8, `OfferMarks.test.tsx` 5, `OurPriceOfferPage.test.tsx`
  +1 (пилюли только на странице участника); тесты плиток и полосы переписаны на месте, их число прежнее.
- Приёмка оркестратором: оба меню на 390 px целиком на экране; экран этапа и файл КП — прежний вид.
- `npx tsc -b && npx eslint src/pages/tenders/our-price`.

### Task 5: состав КП, разбор, статьи и строки

**Files**
- Create: `our-price/OfferComposition.tsx`
- Edit: `OurPriceOfferPage.tsx`, `NotComparableBreakdown.tsx`, `OfferArticlesTable.tsx`, `OfferLinesTable.tsx`,
  `OfferTree.tsx`, `LineParamsCell.tsx`, `LineStateText.tsx`, `ourPriceCopy.ts`, `breakdownModel.ts` (экспорт
  `addPairs`)
- Delete: `OfferTiles.tsx` и `OfferTiles.test.tsx` (21 тест) — проверки расходятся по владельцам (решение 9)
- Test: `OfferComposition.test.tsx` (новый: 8 перенесённых по решению 9 и 2 новых — фокус после «Свернуть»,
  суммы плашки «Разобрать по причинам»), `offerFilter.test.ts` (новый: 4 перенесённых), `ourPriceCopy.test.ts`
  (+4 перенесённых), `ParticipantCard.test.tsx` (+4 перенесённых), `OurPriceOfferPage.test.tsx` (+1 перенесённый
  совместный сценарий и +2 новых: строка в разборе каталога у КП без базы — статус и прочерк цены; вилка
  итоговой строки при «Единой» и прочерк без неё),
  `OfferLinesTable.test.tsx`, `OfferTree.test.tsx`, `NotComparableBreakdown.test.tsx` — переписываются на месте

**Interfaces**
- Потребляет: метки задачи 4; `breakdownGroups`, `stripParts`, `stripShareMode`, `groupShareMode`
  (существуют); `addPairs` — сейчас локальная в `breakdownModel.ts`, экспортируется этой задачей.
- Производит: `function OfferComposition(props: { offer: OurPriceOffer; vat: VatView; filter: OfferFilter; onFilter: (f: OfferFilter) => void; onOpenWhy: () => void; whyOpen: boolean }): JSX.Element`.

**Утверждения**
- «Из чего состоит КП»: полоса долей и строки частей; три фильтра «выше самых низких / выше самых свежих /
  ниже самой низкой» работают, как прежние плитки (дизайн §4.3).
- Плашка «Разобрать по причинам» с суммами групп (`addPairs`, модель разбора зовётся всегда); раскрытие и
  «Свернуть» — фокус на плашке после обоих (дизайн §8).
- КП без итогов (`totals = null`): плашки и разбора нет, суммы — прочерки, фильтр «Не с чем сравнить»
  работает (дизайн §4.3).
- Итоговая строка статей — все четыре суммы; «Наши договоры класса» — `ours_class_per_sqm` ответа; КП без
  базы: без `single_rate` — прочерк, с ним — число `shown` (спека §2.6).
- Строка КП без базы: статус из `state` — «база НДС КП неизвестна» или «каталог ещё разбирает» — и
  прочерк в цене КП у обоих; сумма КП главы — прочерк (спека §2.6).
- Строки: наименование полужирным, семья и параметры — `FamilyLabel` и `ParamsList` с «ещё N» /
  «свернуть»; состояние — `ReasonTag` в тоне группы; цель и «договорились» — `TargetMark`; сортировка по 7
  колонкам — первое нажатие по возрастанию.
- Роли: у не-админа нет «Назначить базу НДС», «Открыть в очереди», «В каталоге», «Заполнить недостающие
  годы» (дизайн §4.3).
- 390 px: у страницы нет прокрутки вбок; таблицы, разбор и переключатель участников прокручиваются в себе.

**Имена**
- Заводятся: `OfferComposition`; экспорт `addPairs`.
- Существуют, проверено `grep`-ом: `OfferTiles`, `NotComparableBreakdown`, `OfferArticlesTable`,
  `OfferLinesTable`, `OfferTree`, `LineParamsCell`, `LineStateText`, `breakdownGroups`, `stripParts`,
  `stripShareMode`, `groupShareMode`, `addPairs` (локальная), `OfferFilter`, `OurPriceOffer`, `VatView`.

**Проверка**
- `npx vitest run src/pages/tenders/our-price` — зелёная; до — 1384, после — 1388: −21 `OfferTiles`, +21
  перенесённых по таблице решения 9 (8 + 4 + 4 + 4 + 1), +4 новых (2 `OfferComposition`, 2 страницы).
- Перенос проверяется по таблице решения 9: у каждой строки таблицы в своём файле-владельце есть сценарий с
  тем же смыслом и тем же числом случаев `it.each`; оркестратор сверяет `npx vitest list` пяти файлов с
  таблицей.
- Приёмка оркестратором: снимки стенда рядом с `page.html` той же ширины в обеих темах по основным
  состояниям.

### Task 6: панель строки

**Files**
- Create: `our-price/PanelVerdict.tsx`, `our-price/PanelScale.tsx`
- Edit: `LineSheet.tsx`, `WorkParamsSection.tsx`, `AnalogsTable.tsx`, `TargetCards.tsx`, `ExcludedAnalogs.tsx`,
  `paramsCopy.ts`, `ourPriceCopy.ts`; источники открытия панели — `OurPriceOfferPage.tsx`, `OfferLinesTable.tsx`,
  `NotComparableBreakdown.tsx` (решение 10)
- Test: `PanelVerdict.test.tsx`, `PanelScale.test.tsx` (новые); `LineSheet.test.tsx`, `WorkParamsSection.test.tsx`,
  `AnalogsTable.test.tsx`, `OurPriceOfferPage.test.tsx`

**Interfaces**
- Потребляет: `to_lowest_pct`, `inflation` панели (задача 1); `pctSign`, `scaleRange`, `placePoints`
  (задача 4); метки задачи 4; `useShownFrame` (существует).
- Производит: `function PanelVerdict(props: { line: OurPriceLine; vat: VatView; compact: boolean }): JSX.Element`;
  `function PanelScale(props: { line: OurPriceLine; analogs: OurPriceAnalog[]; contracts: OurPriceRungContract[]; vat: VatView }): JSX.Element`
  — у работы точки из `analogs`, у системы — из `contracts` (ставка `rate` за м²), КП системы — `line.group.kp_per_sqm`;
  оба массива — из показанного ответа (`frame.data`);
  `LineSheetProps.returnFocus: () => HTMLElement | null` — для `finalFocus` попапа.

**Утверждения**
- Вывод: «+N % КП выше нашей самой низкой» из `to_lowest_pct`; `"0.0"` и `"-0.0"` — «0,0 %», «КП на уровне
  нашей самой низкой цены», без тона — и в выводе, и в сжатой шапке (спека §2.5).
- Шапка закреплена; когда вывод ушёл за верх, в ней сжатый вывод; «Закрыть» видна всегда.
- Подписи приведения над цифрами и в подвале — из `inflation` показанного ответа (`frame.data`); новый
  сценарий A5.4а в той же обстановке, что A5.4 (ряд 1 → ряд 2, отказ, номинальный задержан): пока номинальный
  ответ задержан, обе подписи называют ряд 1, как цифры; после отката подписей нет (спека §2.3).
- «Параметры при подборе» — четыре колонки; галочка «Должен совпасть» вместо переключателя; у параметра без
  правила — недоступная галочка в положении каталога; у второстепенных — прочерк; «изменено вами» и «в
  каталоге: …»; «совпал» для обязательного с точными аналогами (дизайн §4.4).
- Аналоги — карточкой на аналог; цель — полоса слева; выброс — `warning`; двойник — `suspect-twin`;
  исключённые — отдельной группой.
- Шкала: один аналог, равный КП, — без `NaN`, одна отметка «вровень с аналогом», «единственная цена».
- Шкала системы: точки — ставки договоров ступени из `contracts`, КП — `group.kp_per_sqm`; ручная ступень
  меняет набор договоров — меняется и набор точек; шкала не пропадает, когда `analogs` пуст.
- Режим «Своё правило» — границы дизайна §4.4 дословно: у администратора у зоны нет переключателей, ссылки
  в очередь и «Обновить»; скрытое — скрыто, в том числе пока грузится ответ просмотра.
- 390 px: панель во всю ширину, таблица параметров прокручивается в себе.
- Фокус на настоящей странице: строка открыта с клавиатуры (`data-line-open`, Enter) — после «Закрыть» и после
  Esc фокус на той же кнопке; открыта из строки разбора — на ней; прямой вход по `?line=` — на кнопке
  открытия этой строки, а если её нет на экране — на заголовке H1.

**Имена**
- Заводятся: `PanelVerdict`, `PanelScale`.
- Заводятся также: `returnFocus`, атрибут `data-line-open`.
- Существуют, проверено `grep`-ом: `LineSheet`, `LineSheetBody`, `PanelContent`, `Prices`, `WorkParamsSection`,
  `AnalogsTable`, `TargetCards`, `ExcludedAnalogs`, `useShownFrame`, `OurPriceAnalog`, `OurPriceRungContract`,
  `ZONE_READONLY`, `SheetContent`, `onOpenLine`.

**Проверка**
- `npx vitest run src/pages/tenders/our-price/LineSheet.test.tsx src/pages/tenders/our-price/AnalogsTable.test.tsx src/pages/tenders/our-price/WorkParamsSection.test.tsx src/pages/tenders/our-price/OurPriceOfferPage.test.tsx src/pages/tenders/our-price/PanelVerdict.test.tsx src/pages/tenders/our-price/PanelScale.test.tsx`
  — зелёная; до — 265 тестов (`LineSheet` 87, `AnalogsTable` 50, `WorkParamsSection` 21, `OurPriceOfferPage`
  107 — 103 по `vitest list` плюс 1 задачи 4, 1 перенесённый и 2 новых задачи 5; новых файлов ещё нет),
  после — 281: `PanelVerdict.test.tsx` 5 (плюс, минус, `"0.0"`,
  `"-0.0"`, сжатая шапка), `PanelScale.test.tsx` 4 (один аналог = КП, все цены равны, система по `contracts`,
  смена ступени системы), `LineSheet.test.tsx` +2 (новый сценарий A5.4а — подписи приведения при задержанном
  номинальном ответе, прежний A5.4 не меняется; сжатый вывод в шапке),
  `WorkParamsSection.test.tsx` +1 («совпал»), `OurPriceOfferPage.test.tsx` +4 (фокус после «Закрыть», после
  Esc, из строки разбора, вход по `?line=`).
- `npx tsc -b && npx eslint src/pages/tenders/our-price`.

### Task 7: приёмка и финал (оркестратор)

**Утверждения**
- Дизайн §8 по пунктам: снимки стенда рядом с макетом той же ширины, обе темы, каждое состояние служебной
  полосы, включая «Редкие»; ховер и курсор в обеих темах; 390 px; клавиатура.
- Соседние экраны — снимки до и после (спека §1.3).
- `docs/reference/screens.md` — три поля (задача 1) и новый облик экранов; devlog
  `docs/devlog/2026-12-13-offer-page-redesign.md` называет отступление от §9.3.

**Проверка**
- На финальном коммите — `backend-tests`, `frontend-tests` (ручной запуск), `docs-guard`, все зелёные.

## Команды проверки

- По задаче — в её «Проверке».
- По фиче — workflow на финальном коммите (Task 7) и снимки стенда рядом с макетом.
