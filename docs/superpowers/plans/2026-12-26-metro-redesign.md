# План: новый облик «Схема метро» и экраны «КП против нашей цены»

**Спека:** [`docs/superpowers/specs/2026-12-26-metro-redesign-design.md`](../specs/2026-12-26-metro-redesign-design.md)
(гейт 2 одобрен пользователем 27.12.2026 после двух кругов ревью Codex)
**Дизайн:** [`docs/superpowers/design/2026-12-26-metro-redesign.md`](../design/2026-12-26-metro-redesign.md) и папка
макета рядом
**Ветка:** `feat/metro-redesign`, черновой PR #158
**Гейт 3 одобрен пользователем 27.12.2026** после трёх кругов ревью Codex.

**Редакция 3, 27.12.2026** — по ревью Codex редакции 2: связь строк и разделов файла отдаёт сервер, по номерам и
месту она не угадывается (решение 13, задача 7).

**Редакция 2, 27.12.2026** — по ревью Codex редакции 1: отборы файла подрядчику строятся, а не «остаются» (задача 7);
строки, доступные стрелкам, отделены от показанных кнопок (решение 9, задача 6); состояние сохранения в окне о
несохранённом тексте (решение 11, задача 5); неположительные суммы нулевого цикла внизу в обоих видах (задача 3);
проверка, что соседи не попадают в загрузку строк и решений (задача 2).

## Global Constraints

- **Ни одна функция стенда не теряется.** Сверка — дизайн §4, `ourPriceCopy.ts`, `docs/reference/screens.md`.
- **Правила сравнения, отпечатки, файл подрядчику и права ролей не меняются. Миграций нет.** Прежние поля ответов
  остаются с прежними значениями.
- **Деньги и проценты считает только сервер** (инвариант денег, `AGENTS.md`). На клиенте — выбор поля пары и
  сравнение строк; `Number()` — только для координат рисунка.
- **Две темы.** Каждый новый токен — в обеих; значения дословно из `tokens.css` макета и таблиц спеки §1.1.
- **Компоненты — shadcn/ui.** Свои — только пять элементов спеки §3.1 и `LinePanel` (задача 6).
- **Тексты экранов** — в `ourPriceCopy.ts` и `paramsCopy.ts`; сообщения сервера остаются серверными.
- **Лоадер** — на сером слое, старые цифры видны.
- **Репозиторий публичный:** в тестах и снимках для гита — вымышленные объекты, подрядчики и цены. Снимки стенда — в
  `tasks/`.
- **Стенд рабочий.** Папка отдаёт фронт 5175, сервер 8260 — на `main`. Новые поля сервера проверяются на отдельном
  порту с копией базы; записи в базу стенда нет.
- **Окружение.** Vitest — из `C:/Users/zhukov_v/Projects/GCA_MVP/frontend` (заглавная `C:`). Тестовая база —
  `TEST_DATABASE_URL=postgresql+psycopg://postgres@localhost:5459/gca_test`.
- **Исполнители — Sonnet, коммитит оркестратор.** Исполнитель гоняет «Проверку» своей задачи, `tsc` и линтер по
  тронутым файлам. Полный набор — CI после пуша; `just ci` перед пушем не запускается (решение пользователя
  07.10.2026, отступление от §9.3 называется в devlog).
- **Ревью по риску** (решение пользователя 28.10.2026): агентом Opus, не больше 7 снятий на задачу, — задачи 2, 5, 6.
  Задачи 1, 3, 4, 7 принимает оркестратор тестами и снимками стенда рядом с макетом.

## Структура файлов

**Сервер**
- Edit: `backend/crud/our_price.py`
- Test: `test_our_price_round_api.py`, `test_our_price_offer_api.py`, `test_our_price_single_rate.py`,
  `test_analog_targets.py`, `test_line_rule_api.py`, `test_stage_cache_api.py`, `test_volume_verdict_api.py`
  (все — `backend/tests/integration/`)
- Edit (задача 7): `backend/services/kp_file.py`, `backend/crud/{kp_decisions,kp_sent_files}.py`; Test:
  `tests/unit/test_kp_file_rows.py`, `tests/unit/test_kp_file_xlsx.py`, `tests/integration/test_kp_file_export.py`

**Фронт, общее**
- Edit: `frontend/package.json` и лок, `src/index.css`, `src/App.tsx`, `src/lib/pageWidth.ts`,
  `src/services/queries.ts`, `src/types/domain.ts`, `src/test/fixtures.ts`, `src/test/utils.tsx`,
  `src/components/layout/{TopNav,Logo}.tsx`, `src/components/ui-domain/PageHeader.tsx` и файлы с `serif`
- Create: `src/components/ui-domain/{ContractLine,DiffTrack,AnalogRail,CompositionStrip,ParticipantBadge}.tsx`,
  `src/pages/RouteErrorPage.tsx`; тесты `src/App.test.tsx`, `src/test/themeTokens.test.ts` и по одному на элемент

**Экраны** — `frontend/src/pages/tenders/our-price/`
- Create: `ParticipantsTable.tsx`, `lineDrafts.ts`, `useLineDrafts.ts`, `UnsavedLineDialog.tsx`, `lineOrder.ts`,
  `LinePanel.tsx`
- Edit: `OurPriceRoundPage`, `ArticlesMatrix`, `OurPriceOfferPage`, `VerdictCard`, `VolumeVerdictCard`,
  `OfferComposition`, `OfferArticlesTable`, `OfferLinesTable`, `OfferTree`, `OfferMarks`, `AllContractsTable`,
  `NotComparableBreakdown`, `PriceControls`, `LineSheet`, `PanelVerdict`, `AnalogsTable`, `ExportBlock`,
  `KpFilePage`, `KpFileTable` (`.tsx`), `verdictModel`, `breakdownUi`, `ourPriceCopy`, `ourPriceScreen` (`.ts`)
- Delete: `ParticipantCard.tsx` с тестом (заменяет `ParticipantsTable`), `PanelScale.tsx` с тестом (заменяет
  `AnalogRail`)

**Документы** — Edit: `docs/reference/screens.md`; Create: `docs/devlog/2026-12-26-metro-redesign.md`

## Решения плана, которых нет в спеке

1. **Семь задач вместо шести шагов спеки.** Шаг 5 разделён: смена роутера и вопрос о несохранённом тексте — задача 5,
   панель — задача 6. Первое затрагивает все экраны и проверяется отдельно.
2. **Соседи — отдельное поле сцены.** `_Scene.round_offers` хранит номер, имя, базу и нетто-итог сметы каждого
   участника этапа. В `participants` и `kp_ids` сцены одного КП соседи не попадают, чтобы не попасть в статьи, строки
   и счётчики. Итог — той же `estimate_net_total(net_by_root(…))`, что у этапа. В сцене этапа поле пусто.
3. **`to_target` собирает одна функция** `_to_target_view`; ветка работы и ветка системы — две явные половины.
   Признак просмотра правила она получает от `build_line_view`.
4. **Роутер создаётся один раз на модуль:** `App.tsx` экспортирует `appRoutes` (`createRoutesFromElements` с нынешним
   деревом), а `createBrowserRouter(appRoutes)` вызывается вне компонента. Тест строит `createMemoryRouter` из тех же
   `appRoutes`. Провайдеры остаются снаружи роутера.
5. **`renderWithProviders` получает `routes`** для страниц, которым нужен data router; без него всё как сейчас.
   Переход, перехват, «Назад» и `errorElement` проверены пробой в jsdom 27.12.2026: `useBlocker` работает. При «Назад»
   адрес возвращается не сразу, поэтому тест ждёт его, а не читает в тот же миг.
6. **Черновик помнит, с чем сравнивать.** В нём лежат сохранённые значения на момент первого изменения;
   `ExportBlock`, пока он на экране, обновляет их из ответа. Иначе «есть правка» нельзя решить, когда блок скрыт
   просмотром правила.
7. **Отказ сервера при «Сохранить и перейти» снимает просмотр правила**, если он включён: поле с ошибкой должно быть
   видно.
8. **Содержимое панели не зависит от вместилища.** `LinePanel` рисует `<aside>` или `Sheet` и отдаёт телу заголовок,
   описание и кнопку закрытия: `SheetTitle` и `SheetClose` вне `Sheet` не работают. Имя `LineSheet` и его тесты
   остаются: в jsdom `matchMedia` отвечает «не совпало», то есть узкое окно и `Sheet`. Широкое — подменой в тесте.
9. **Порядок строк** — `LineOrder {all, matching, rendered}`: полный порядок таблицы; строки, прошедшие отбор, в том
   числе в свёрнутых статьях; строки, чья кнопка сейчас на экране. Стрелки ходят по `matching` и раскрывают статью,
   фокус после закрытия ищется только в `rendered`: у строки в свёрнутой статье кнопки нет.
10. **Размеры от 1700 px** — класс `kp-screen` на корне трёх экранов КП.
11. **Сохранение — одно на строку.** Кнопки блока «В файл подрядчику» и окно зовут один `useLineDrafts`. Пока запись
    идёт, второй цепочки нет: признак ставится сразу при вызове, а не со следующей отрисовкой. Окно в это время
    показывает «Сохраняем…», его кнопки недоступны, `Esc` не действует, целью остаётся первый выбранный переход. Если
    уходят, когда поле уже сохраняет своя кнопка, окно ждёт этот запрос, а не шлёт его заново.
12. **Отборы файла — только показ.** «Все строки, как в файле», «С нашей расценкой» и «С комментарием» живут в
    состоянии `KpFilePage`, на сервер и в выгрузку не передаются.
13. **Связь строк и разделов файла — `position_items.chapter_item_id`**, записанная импортом. Её читает
    `load_file_skeleton` тем же запросом, что лоты и главы, и предпросмотр отдаёт её id. Номер и место строки для связи
    не используются: лоты идут подряд без границ, номера в них повторяются. Книга этих полей не пишет.

## Задачи

### Task 1: тема, шрифт, шапка

**Files**
- Edit: `frontend/package.json`, лок, `src/index.css`, `src/lib/pageWidth.ts`, `components/layout/{TopNav,Logo}.tsx`,
  `components/ui-domain/PageHeader.tsx`, файлы с `serif`, `font-[650]`, `font-bold`; корни трёх экранов КП (`kp-screen`)
- Create: `src/test/themeTokens.test.ts`
- Test: `components/layout/TopNav.test.tsx`, `our-price/markTokens.test.ts`

**Interfaces**
- Потребляет: `isWidePagePath`, `DropdownMenu`, `useCurrentUser` (существуют).
- Производит: токены спеки §1.1 и их Tailwind-имена; `PageHeader` без `serif`; CSS-класс `kp-screen`.

**Утверждения**
- каждый токен таблиц спеки §1.1 объявлен в обеих темах, значения равны макету и таблице участников;
- токены из списка «без изменений» прежние, кроме `--tab-idle` и `--tab-hover`;
- контраст не ниже 4,5:1 в обеих темах: четыре уровня текста, кроме `--text-muted`, на `--bg-surface`;
  `--delta-up` и `--delta-down` на ступенях заливки 1–2 и 1–2; `--text-primary` на `--heat-up-3`; `--nav-fg` и
  `--nav-fg-secondary` на `--nav`; `--kp-on` на каждом `--kp-1…7`;
- в `src/` нет `font-serif`, свойства `serif`, `font-[650]`, `font-bold`, пакетов Inter и Cormorant;
- `--text-*` — в `@theme`, а не в `@theme inline`; вне `kp-screen` размеры прежние, внутри от 1700 px — 13/14/15 px;
- шапка администратора: пять прямых пунктов в порядке спеки §1.3, затем меню «Каталог и настройки» с четырьмя;
- у `member` меню нет, «Ручной матчинг» — прямой пункт, трёх остальных нет нигде;
- меню подсвечено на `/review`, `/families`, `/standards`, `/admin/users` и их подпутях и не подсвечено на `/tenders`;
- ниже 1280 px общее меню несёт все пункты роли; «Поиска» и «Уведомлений» нет;
- этап, КП и файл — широкие страницы; `/tenders/N` — обычная.

**Имена**
- Заводятся: `kp-screen`, токены спеки §1.1.
- Существуют, проверено `grep`-ом: `isWidePagePath`, `WIDE_PAGE_ROUTE`, `REVIEW_PAGE_ROUTE`, `WORK_PRICES_ROUTE`,
  `PageHeader`, `Logo`, `TopNav`.

**Проверка**
- `npx vitest --run src/components/layout src/test/themeTokens.test.ts src/pages/tenders/our-price/markTokens.test.ts`:
  до — 20 (13 + 0 + 7), после — не меньше 32 (17 + 8 + 7).
- `npx tsc -b`, `npx vite build`; весь набор фронта — CI.
- Снимки всех маршрутов `App.tsx` до и после, 1440 px, обе темы; скрипт сам отмечает прокрутку вбок и контраст ниже
  4,5:1. Смотрит оркестратор.

### Task 2: поля сервера и кэш браузера

**Files**
- Edit: `backend/crud/our_price.py`, `frontend/src/types/domain.ts`, `frontend/src/test/fixtures.ts`,
  `frontend/src/services/queries.ts`, `docs/reference/screens.md`
- Test: семь файлов сервера из «Структуры», `frontend/src/services/queries.tenders.test.tsx`

**Interfaces**
- Потребляет: `_participant_view`, `_cell_of`, `_fork_view`, `_median`, `build_round_view`, `build_offer_view`,
  `build_line_view`, `_build_scene`, `_comment_inputs`, `target_net`, `net_by_root`, `estimate_net_total`,
  `article_net`, `show_rate`, `money_pair`, `pct_str`, `kp_vat_bases`, `category_rows`; `useImportJob`,
  `invalidateAfterRoundOverride`, `qk.tenders.ourPriceAll`, `qk.tenders.kpFilePreviewsAll` (существуют).
- Производит:

```ts
interface OurPriceParticipant { class_median_whole: MoneyPair | null; to_class_median: MoneyPair | null }
interface OurPriceCell { amount: MoneyPair | null; whole_pct: string | null }
interface OurPriceRoundArticle { ours_class_whole: OurPriceFork | null }
interface OurPriceRound {
  ours_class: { per_sqm: MoneyPair; whole: MoneyPair | null; contracts: number } | null
}
interface RoundOffer {
  offer_id: number; no: number; contractor: { id: number; title: string }
  state: OurPriceParticipant["state"]; vat_rate: Decimal | null; kp_total: MoneyPair | null
}
interface OurPriceOffer { round_offers: RoundOffer[] }
interface ToTarget {
  kind: "lowest" | "freshest" | "contractor" | "analog" | "reference"
  pct: string; unit: MoneyPair; total: MoneyPair | null
}
interface OurPriceLineView { to_target: ToTarget | null }
```

```python
def _to_target_view(...) -> dict | None
```

**Утверждения**
- все пункты спеки §2.5;
- пример системы из §2.4 проходит через HTTP: `unit` 20, `pct` 20, `total` 5 000 и 15 000, `file_ours` — `null`;
- та же система, но с ценой и количеством: `to_target` тот же, `file_ours` появляется;
- у работы с действующими целями `freshest`, `contractor`, `analog` цена КП минус `unit.net` равна `file_ours.net`;
- «Договорились» меняет `target_kind` на `agreed`, а `to_target` не меняет;
- `ignore`, отличный от правила каталога, — `to_target = null`; равный ему — как в обычном ответе;
- просмотр ступени: `to_target` по ней; следующий запрос без ступени отвечает как до просмотра;
- `amount` без площади есть, а `per_sqm`, `whole`, `whole_pct`, `ours_class_whole` пусты;
- `round_offers` у КП из двух и из семи участников стоит одинакового числа запросов, с видом работ у тендера и без;
- граница решения 2: при разборе А базы НДС и суммы статей читаются для смет всех участников, а `load_kp_lines` и
  `load_decisions` получают только смету А; `participants` и `kp_ids` сцены — только А. Расчёт разделов по всему этапу
  остаётся как был. Проверяется по аргументам загрузчиков, а не по числу запросов;
- при включённом кэше: второй запрос разбора А берёт сцену из кэша, а после записи сметы Б `kp_total` у Б новый;
- завершение импорта этапа (`done`) помечает устаревшими разборы и предпросмотры файла этого и других этапов;
  незавершённый импорт, импорт с ошибкой и импорт договора их не трогают. Сценарий — с прогретым кэшем и настоящим `useOurPriceOffer`,
  а не со шпионом;
- `invalidateAfterRoundOverride` помечает разборы устаревшими.

**Имена**
- Заводятся: `_to_target_view`, `_Scene.round_offers`, `RoundOffer`, `ToTarget`, поля выше.
- Существуют, проверено `grep`-ом: всё из «Потребляет», `OurPriceFork`, `MoneyPair`, `OurPriceRoundArticle`.

**Проверка**
- `pytest` по семи файлам сервера, двумя параллельными частями на разных базах: до — 447
  (84 + 177 + 23 + 67 + 35 + 24 + 37), после — не меньше 495.
- `npx vitest --run src/services/queries.tenders.test.tsx`: до — 29, после — не меньше 33.
- `ruff`, `tsc`, `python scripts/check_agents_index.py`.
- Ревью Opus.

### Task 3: элементы и экран этапа

**Files**
- Create: `ui-domain/{ContractLine,DiffTrack,ParticipantBadge}.tsx` с тестами, `our-price/ParticipantsTable.tsx` с
  тестом
- Edit: `OurPriceRoundPage.tsx`, `ArticlesMatrix.tsx`, `verdictModel.ts`, `ourPriceCopy.ts`, `ourPriceScreen.ts`
- Delete: `ParticipantCard.tsx`, `ParticipantCard.test.tsx`
- Test: `OurPriceRoundPage`, `ArticlesMatrix`, `verdictModel`, `ourPriceScreen`, `ourPriceCopy`, `TenderPriceFlow`

**Interfaces**
- Потребляет: поля задачи 2, токены задачи 1, `@/lib/scaleGeometry`, `useTenderPriceUrl`, `pick`, `compareNullable`,
  `emptyReasonOf`, `volumeVerdictKind`, `freshestCoverageNote`, `VatBaseDialog`.
- Производит:

```ts
export function verdictOf(pct: string | null, amount: Decimal | null, opts?: { kpPositive?: boolean }):
  { word: string | null; sign: PctSign; tone: "up" | "down" | null }
export function heatStep(wholePct: string | null, side: "above" | "below" | "inside"): 0 | 1 | 2 | 3
export type UnitMode = "sqm" | "sum"      // в адресе — unit=sum; своё поле useTenderPriceUrl

interface ContractLineProps {
  stations: { id: number; net: Decimal; label: string }[]
  rings: { no: number; net: Decimal; label: string }[]
  domain: { min: Decimal; max: Decimal }; median: Decimal | null; text: string
}
interface DiffTrackProps { pct: string; text: string }
interface ParticipantBadgeProps { no: number; as?: "dot" | "ring" }
```

**Утверждения**
- `verdictOf` — четыре строки таблицы дизайна §5; `"-0.0"` — «на уровне» без знака и цвета;
- `heatStep`: 4,9 → 0; 5,0 → 1; 24,9 → 1; 25,0 → 2; 74,9 → 2; 75,0 → 3; ниже — 5,0 → 1, 25,0 → 2 и дальше 2; внутри
  вилки и без процента — 0;
- `DiffTrack` дальше +105 % стоит у края со стрелкой, а текст — точный;
- `ContractLine`: место одинаково во всех трёх режимах НДС; одна станция, совпавшие точки и нулевой размах — без
  `NaN`; в каждом кольце номер;
- `ParticipantBadge`: восьмой — цвет первого, номер 8;
- все 38 сценариев `ParticipantCard.test.tsx` проходят на `ParticipantsTable`;
- первая строка таблицы — наш договор класса, при нескольких — «медиана»; у нулевого цикла её нет;
- «дешевле всех» — по нетто; участник без базы НДС и неположительная сумма нулевого цикла не участвуют;
- режимы НДС подписаны по таблице дизайна §5; при разных ставках — предупреждение и два действия;
- «Сумма» показывает `amount` и `ours_class_whole`; переключение вида порядок строк не меняет; без площади включена
  «Сумма», «₽ на м²» недоступна с причиной; `unit=sum` едет в КП и обратно;
- сортировка: «Итого» сверху, пустые внизу в обе стороны, при равенстве — порядок статей;
- нулевой цикл: неположительная сумма статьи — прочерк и низ списка в обе стороны, в «₽ на м²» и в «Сумме», с
  площадью и без неё; отклонение по объёмам в такой ячейке остаётся. У тендера с ценой за м² отрицательная сумма
  печатается и сортируется как число;
- нулевой цикл: 49,9 % — «Мало данных», 50,0 % — процент; колонки наших договоров и заливки нет.

**Имена**
- Заводятся: `verdictOf`, `heatStep`, `UnitMode`, три элемента, `ParticipantsTable`.
- Существуют, проверено `grep`-ом: `PctSign`, `pctSign`, `emptyReasonOf`, `volumeVerdictKind`, `ArticlesMatrix`,
  `useTenderPriceUrl`.

**Проверка**
- `npx vitest --run` по `ui-domain/{ContractLine,DiffTrack,ParticipantBadge}`, `ParticipantCard`, `ParticipantsTable`,
  `OurPriceRoundPage`, `ArticlesMatrix`, `verdictModel`, `ourPriceScreen`, `ourPriceCopy`, `TenderPriceFlow`: до — 280
  (38 + 70 + 37 + 11 + 17 + 106 + 1), после — не меньше 325.
- Снимки рядом с `round.html`: 1280, 1440, 1920 px, обе темы, оба вида таблицы.

### Task 4: экран одного КП

**Files**
- Create: `ui-domain/CompositionStrip.tsx` с тестом
- Edit: `OurPriceOfferPage`, `VerdictCard`, `VolumeVerdictCard`, `OfferComposition`, `OfferArticlesTable`,
  `OfferLinesTable`, `OfferTree`, `OfferMarks`, `AllContractsTable`, `NotComparableBreakdown`, `PriceControls` (`.tsx`),
  `breakdownUi.ts`, `ourPriceCopy.ts`
- Test: одноимённые тесты и `numberDisplay.test.tsx`

**Interfaces**
- Потребляет: `round_offers`, `class_median_whole`, `to_class_median`, `node_totals` (задача 2 и существующее),
  `ContractLine`, `DiffTrack`, `ParticipantBadge`, `verdictOf` (задача 3), модели `breakdownModel`, `offerTreeModel`,
  `offerFilter`, `volumeVerdictModel` — без правки.
- Производит:

```ts
interface CompositionStripProps {
  parts: { key: string; share: number; tone: "our" | "group-catalog" | "group-contractor" | "group-outside" | "hatch"; label: string }[]
  selected: string | null; onSelect: (key: string) => void
}
```

**Утверждения**
- сумма КП и «КП дороже на … ₽» видны без прокрутки на 1280 × 800;
- процент и сумма вывода — `class_median_pct` и `to_class_median`; медиана ≤ 0 — суммы есть, процента нет;
- участники переключаются по `round_offers`; карточка тендера не запрашивается; номер и сумма те же, что на этапе;
  участник без сметы не показан, а номера остальных не сдвинуты; `article` и `line` соседу не передаются;
- смена участника сбрасывает отбор, как сейчас;
- все прежние сценарии состава, отборов, «почему не с чем сравнить», дерева, сортировки, разделов и меток проходят;
- штриховка есть только у «разных единиц»;
- `DiffTrack` строки — `to_lowest_pct`; у строки без сравнения отрезка нет, есть состояние;
- нулевой цикл: линии договоров и разницы за м² нет, сумма КП есть, ₽/м² подписан «справочно»;
- неизвестная база НДС: сумм нет, есть причина и «Назначить базу НДС», файл заперт.

**Имена**
- Заводится: `CompositionStrip`.
- Существуют, проверено `grep`-ом: `OfferComposition`, `VolumeVerdictCard`, `useWhyState`, `offerSubtitle`,
  `VatBaseDialog`.

**Проверка**
- `npx vitest --run` по `ui-domain/CompositionStrip` и одиннадцати тестам: `OurPriceOfferPage` 145, `VerdictCard` 15,
  `VolumeVerdictCard` 14, `OfferComposition` 15, `OfferLinesTable` 72, `OfferTree` 29, `OfferMarks` 5,
  `NotComparableBreakdown` 29, `PriceControls` 4, `numberDisplay` 7, `RowsSection` 44. До — 379, после — не меньше 395.
- Снимки рядом с `offer.html` и `why.html`: три ширины, обе темы.

### Task 5: data router и несохранённый текст

**Files**
- Create: `src/pages/RouteErrorPage.tsx`, `src/App.test.tsx`, `our-price/{lineDrafts.ts,useLineDrafts.ts,UnsavedLineDialog.tsx}`
  с тестами
- Edit: `src/App.tsx`, `src/test/utils.tsx`, `OurPriceOfferPage.tsx`, `LineSheet.tsx`, `ExportBlock.tsx`, `ourPriceCopy.ts`
- Test: `OurPriceOfferPage`, `ExportBlock`, `ExportBlock.reference`, `LineSheet`, `LineSheet.rule`

**Interfaces**
- Потребляет: `useBlocker`, `createBrowserRouter`, `createMemoryRouter`, `createRoutesFromElements`, `RouterProvider`
  (`react-router-dom` 7.18), `AlertDialog`, `usePutAgreed`, `useDeleteAgreed`, `usePutComment`, `useLogout`.
- Производит:

```ts
export const appRoutes: RouteObject[]
export interface LineDraft {
  positionItemId: number
  agreed: { text: string; basis: AgreedBasis } | null; comment: string | null
  saved: { agreed: MoneyPair | null; comment: string }
}
export type DraftField = "agreed" | "comment"
export function dirtyFields(draft: LineDraft | null): DraftField[]
export function leavesLine(from: Location, to: Location): boolean
export function useLineDrafts(...): {
  draft: LineDraft | null; errors: Partial<Record<DraftField, string>>
  saving: boolean
  save: (fields?: DraftField[]) => Promise<DraftField | null>   // поле, на котором сервер отказал
  discard: () => void
}
```

**Утверждения**
- маршруты: каждый прямой адрес из `App.tsx` открывает ту же страницу, что раньше; неизвестный ведёт на главную; без
  сессии — на `/login`; `member` на пяти адресах администратора уходит на главную;
- ошибка отрисовки показывает «Экран не построен» с кнопкой «Обновить», а не английский экран роутера;
- `dirtyFields` повторяет нынешние правила `ExportBlock`: возврат к сохранённому — не правка; пустое «Договорились» у
  строки без решения — не правка; у строки с решением — правка;
- `leavesLine`: путь или `line` — да; `vat_mode`, `single_rate`, `series`, `inflation`, `unit`, `article` — нет;
  `/login` — нет;
- с правкой окно открывают: другая строка, закрытие, `Esc`, другой участник, ссылка на другой экран, «Назад»; без
  правки не открывает ни один путь;
- в окне названы только изменённые поля; `Esc` — «Остаться»; после «Остаться» адрес, строка и текст прежние;
- «Не сохранять» запросов не шлёт;
- «Сохранить и перейти»: «Договорились», затем комментарий; оба приняты — переход один раз; первый принят, второй
  отказан — перехода нет, первое поле больше не правка и повторно не отправляется, у второго текст, ошибка и фокус;
- при задержанном ответе: два щелчка «Сохранить и перейти» подряд — по одному запросу на поле и один переход; «Не
  сохранять», «Остаться», `Esc` и «Назад» браузера исхода не меняют; после отказа кнопки снова доступны;
- уход, пока поле сохраняет своя кнопка: второго запроса нет; успех и правок больше нет — переход; отказ — строка на
  месте, ошибка у поля;
- пустое «Договорились» у строки с решением уходит удалением;
- отказ при включённом просмотре правила возвращает обычный вид с полем и ошибкой;
- смена НДС, ряда, отбора, сортировки и просмотр правила черновик не теряют; база черновика не меняется;
- `beforeunload` стоит, только пока есть правка;
- у `member` полей нет и вопроса нет.

**Имена**
- Заводятся: всё из «Производит», `RouteErrorPage`, `UnsavedLineDialog`, параметр `routes` у `renderWithProviders`.
- Существуют, проверено `grep`-ом: `AgreedBasis`, `usePutAgreed`, `useDeleteAgreed`, `usePutComment`,
  `ProtectedLayout`, `RequireAdmin`, `renderWithProviders`.

**Проверка**
- `npx vitest --run` по `App`, `lineDrafts`, `useLineDrafts`, `UnsavedLineDialog`, `OurPriceOfferPage`, `ExportBlock`,
  `ExportBlock.reference`, `LineSheet`, `LineSheet.rule`: до — 320 (145 + 46 + 9 + 90 + 30) плюс добавленное задачей 4,
  после — не меньше чем на 52 больше.
- На стенде ветки: вход, выход, прямой адрес, «Назад» с правкой.
- Ревью Opus.

### Task 6: панель строки

**Files**
- Create: `ui-domain/AnalogRail.tsx` с тестом, `our-price/{LinePanel.tsx,lineOrder.ts}` с тестами
- Edit: `LineSheet`, `PanelVerdict`, `AnalogsTable`, `OurPriceOfferPage`, `OfferArticlesTable`, `OfferLinesTable`,
  `OfferTree` (`.tsx`), `ourPriceCopy.ts`
- Delete: `PanelScale.tsx`, `PanelScale.test.tsx`
- Test: четыре файла `LineSheet*`, `PanelVerdict`, `AnalogsTable`, `OurPriceOfferPage`, `RungSaveBar`, `TargetCards`,
  `ExcludedAnalogs`

**Interfaces**
- Потребляет: `to_target` (задача 2), `verdictOf` (задача 3), черновики и перехват (задача 5), `Sheet`, `returnFocus`.
- Производит:

```ts
export interface LineOrder { all: number[]; matching: ReadonlySet<number>; rendered: ReadonlySet<number> }
export function neighbours(order: LineOrder, id: number): { prev: number | null; next: number | null }
export function focusLineAfterClose(order: LineOrder, id: number): number | null
// OfferArticlesTable: onOrder: (order: LineOrder) => void; revealLine: number | null
interface AnalogRailProps {
  stations: { id: number; net: Decimal; node: ReactNode }[]
  kp: { net: Decimal; node: ReactNode } | null; text: string
}
```

**Утверждения**
- от 1280 px — `<aside>`, таблица доступна; уже — `Sheet`; смена ширины сохраняет строку и черновик;
- порядок разделов панели — дизайн §4.3; каждое действие нынешней панели доступно в обоих вместилищах;
- `neighbours` — по `matching`: порядок сметы, порядок сортировки, края; строка вне отбора — ближайшие прошедшие отбор
  выше и ниже; пустой отбор — обе `null`; строка в свёрнутой статье — сосед, и переход на неё статью раскрывает;
- `focusLineAfterClose` — по `rendered`: сама строка, затем ближайшая показанная ниже, затем выше, иначе `null` — и
  фокус на заголовке таблицы;
- на странице, порознь: статью открытой строки свернули и панель закрыли — фокус на ближайшей показанной строке ниже;
  свернули все статьи — на заголовке таблицы; отбор сменили и панель закрыли — на ближайшей показанной. Фокус ни разу
  не уходит на `body`;
- фокус после стрелки — на ней; на краю — на второй стрелке; строка одна — обе недоступны, фокус на «Закрыть»;
- `Esc` в открытом меню, окне и подсказке закрывает их, а панель — со второго нажатия;
- стрелка с правкой открывает окно задачи 5;
- вывод показывает `to_target`; вторая строка «к самой низкой» — только при `kind ≠ lowest` и непустом
  `to_lowest_pct`; `to_target = null` — состояние строки без процента и рублей;
- система без цены за единицу и количества: вывод есть, «₽/м² здания», цены для файла нет;
- просмотр ступени: подпись «Просмотр», числа показанного ответа, название действующей ступени, блок файла — по
  действующему ответу; возврат на действующую ступень подпись убирает;
- просмотр правила: плашка вместо вывода, в том числе пока ответ грузится;
- сжатый вывод появляется при прокрутке и окна, и колонки;
- `AnalogRail`: порядок по возрастанию нетто, КП на своём месте, равные цены — отдельные станции со своими меню.

**Имена**
- Заводятся: `LinePanel`, `AnalogRail`, `LineOrder`, `neighbours`, `focusLineAfterClose`, `onOrder`, `revealLine`.
- Существуют, проверено `grep`-ом: `LineSheet`, `PanelVerdict`, `RulePreviewBanner`, `RungSaveBar`, `TargetCards`,
  `ExcludedAnalogs`, `usePanelRead`, `useShownFrame`.

**Проверка**
- `npx vitest --run` по `AnalogRail`, `LinePanel`, `lineOrder` и десяти файлам «Test» с `PanelScale`: до — 508
  (226 + 5 + 8 + 50 + 145 + 15 + 39 + 20) плюс добавленное задачами 4 и 5; после — не меньше чем на 38 больше, 8
  тестов `PanelScale` переходят в `AnalogRail`.
- Снимки рядом с `line.html` и `rule.html`: 1024, 1280, 1440, 1920 px, обе темы.
- Ревью Opus.

### Task 7: файл подрядчику, приёмка, финал

**Files**
- Edit: `KpFilePage.tsx`, `KpFileTable.tsx`, `SentFilesList.tsx`, `ourPriceCopy.ts`, `docs/reference/screens.md`
- Edit: `backend/services/kp_file.py`, `backend/crud/kp_decisions.py`, `backend/crud/kp_sent_files.py`,
  `frontend/src/types/domain.ts`, `frontend/src/test/fixtures.ts`
- Create: `docs/devlog/2026-12-26-metro-redesign.md`
- Test: `KpFilePage`, `KpFileTable`, `SentFilesList`, `ourPriceCopy`; `test_kp_file_rows.py`, `test_kp_file_xlsx.py`,
  `test_kp_file_export.py`

**Interfaces**
- Потребляет: всё из задач 1–6, `KpFileRow`, `KpFileLineRow`, `useKpFileExport`, `load_file_skeleton`,
  `kp_source_line`, `KpSourceLine`, `FileSection`, `FileLine`, `build_file_rows`, `preview_view`, `build_kp_file`.
- Производит:

```python
class KpSourceLine: chapter_item_id: int | None
class FileSection: position_item_id: int; chapter_item_id: int | None
class FileLine: chapter_item_id: int | None
```

```ts
interface KpFileSectionRow { position_item_id: number; chapter_item_id: number | null }   // рядом с прежними полями
interface KpFileLineRow { chapter_item_id: number | null }
export type KpFileFilter = "all" | "ours" | "comment"
export function filterFileRows(rows: KpFileRow[], filter: KpFileFilter, editing: ReadonlySet<number>): KpFileRow[]
```

**Утверждения**
- отборов сейчас нет, их заводит эта задача; при входе — «Все строки, как в файле», состав и порядок ровно как в
  ответе, включая разделы без строк;
- «С нашей расценкой» — строки с непустым `ours`, «С комментарием» — с непустым `comment`; порядок книги сохранён;
- предпросмотр: `chapter_item_id` строки и раздела — id раздела из того же ответа или `null`; сервер берёт его из
  `position_items`, числа запросов это не меняет;
- при отборе показаны ровно те разделы, до которых от показанных строк можно подняться по `chapter_item_id`, в порядке
  книги; отбор без строк — пустое состояние, а не голая шапка;
- два лота с похожими номерами: в первом раздел «1» и строка в нём, второй начинается с раздела «1.2» без родителя.
  Отбор оставляет только строку второго лота — показан «1.2», раздела «1» нет;
- строка без раздела (`null`) сразу после раздела первого лота: при отборе, оставившем только её, заголовков нет;
- раздел без номера и разделы с одинаковыми номерами различаются по id;
- книга не изменилась: её ячейки, порядок строк, объединения и имя файла на том же входе прежние, новых столбцов нет.
  Тесты `test_kp_file_xlsx.py` проходят без правки ожиданий;
- «Скачать xlsx» при каждом отборе шлёт один и тот же запрос и отдаёт полный файл;
- строка с открытой правкой комментария остаётся на экране с набранным текстом при смене отбора;
- тест «сортировок и фильтров нет» заменён: в шапке таблицы по-прежнему нет кнопок, отборы стоят над ней;
- предпросмотр, правка комментария и список отправленных работают как прежде;
- размеры `text-[…px]` на трёх экранах КП заменены классами шкалы;
- редкие состояния из `states.html` есть на экранах; нет ни одного текста из `ourPriceCopy.ts`, потерявшего место
  показа;
- приёмка дизайна §8 пройдена по пунктам; результат каждого — в devlog, непроверенное названо;
- `screens.md` описывает новый облик и все новые поля.

**Имена**
- Заводятся: `KpFileFilter`, `filterFileRows`.
- Существуют, проверено `grep`-ом: `KpFilePage`, `KpFileTable`, `SentFilesList`, `KpFileRow`, `KpFileLineRow`,
  `KpFileSectionRow`, `useKpFileExport`, имена сервера из «Потребляет», `PositionItem.chapter_item_id`.

**Проверка**
- `npx vitest --run` по четырём файлам: до — 151 (22 + 17 + 6 + 106) плюс добавленное раньше; после — не меньше
  чем на 12 больше.
- `pytest` по трём файлам сервера «Test»: до — 331 (195 + 29 + 107), после — не меньше чем на 6 больше.
- Весь CI зелёный на последнем коммите.
- Стенд ветки с копией базы: функции дизайна §4 нажаты по списку в обеих темах; числа сверены с ответами сервера,
  цены — с выгруженным файлом.

## Команды проверки

- По задаче — в самой задаче.
- По фиче целиком — backend-tests и frontend-tests в CI на последнем коммите и прогон на стенде ветки. После этого —
  остановка: черновик снимается и PR мержится только по слову пользователя.
