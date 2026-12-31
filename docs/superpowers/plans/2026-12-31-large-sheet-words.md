# План: Большие ведомости в окне «Что уйдёт модели»

**Спека:** [`2026-12-31-large-sheet-words-design.md`](../specs/2026-12-31-large-sheet-words-design.md), редакция 2, гейт 2 пройден
31.12.2026 (ревью Codex `0bc64dde`: «блокирующих замечаний нет»)
**Дизайн:** [`2026-12-31-large-sheet-words.md`](../design/2026-12-31-large-sheet-words.md), макет
[`index.html`](../design/2026-12-31-large-sheet-words/index.html)
**Ветка:** `feat/large-sheet-words`, черновой PR #165

**Редакция 2, 31.12.2026** — по ревью Codex к `6c07ccf8`: свежие названия объектов (задача 2), случаи памяти (задача 1), фокус без видимых
слов (задача 3).

Ссылки «§N» без уточнения — на спеку.

## Global Constraints

- **Проверка приватности не ослабевает**: каждая запись, которую находит точный проход, находится и теперь, на той же единице и с той же
  причиной (§1.1, §1.3). `services/semantic_privacy.py` не меняется.
- **Отпечатки частей прежние**: отправленное до обновления не становится «Текст изменился». `PROMPT_VERSION` и тело запроса не меняются.
- Состав списка незнакомых слов и порядок элементов в ответе прежние, кроме слов из названий объектов, заведённых или переименованных за
  последний час (§2.1); добавляется только `group`.
- `Outgoing.broken` не попадает ни в тело запроса, ни в ответ API, ни в журнал.
- Миграций и платных запросов нет. `gca_dev` — только чтение; действия окна проверяются на копии базы.
- **Репозиторий публичный**: в тестах и фикстурах — вымышленные слова и названия. Замеры на настоящей ведомости — скриптами в `tasks/`.
- Компоненты — только shadcn/ui, лоадер — `RecalcOverlay`. Фронтовые тесты запускать из `C:\…`.
- **Исполнение**: исполнители — Sonnet, гоняют только наборы своей «Проверки»; полный `just ci` — GitHub Actions.
- **Проверки по риску**: ревью Opus со снятием защит, не больше 7 снятий, — задачи 1 и 2. Задача 3 — приёмка оркестратором: тесты, `tsc`,
  `eslint`, снимок рядом с макетом. Итоговое ревью — Codex.

## Review Focus

1. Запись, которую отбор выбросил, а точный поиск нашёл бы: другое представление, стык полей, заголовок, тело целиком.
2. Имя в свёрнутой группе из-за употребления, которое не посмотрели: другое написание, другая графа, другая строка.
3. Память представлений, пережившая сборку или превысившая предел.
4. Выбранное слово, которого нет на экране: кнопки действуют не на то, что видно.

## Структура файлов

- Create: `backend/services/sheet_word_groups.py`, `backend/tests/unit/test_sheet_word_groups.py`,
  `backend/tests/integration/test_sheet_outgoing_lookup.py`, `frontend/src/pages/sheets/UnfamiliarWords.tsx`,
  `frontend/src/pages/sheets/UnfamiliarWords.test.tsx`, `frontend/src/pages/sheets/wordsModel.ts`,
  `frontend/src/pages/sheets/wordsModel.test.ts`, `docs/devlog/2026-12-31-large-sheet-words.md`
- Edit: `backend/services/sheet_outgoing.py`, `backend/routers/sheets.py`,
  `backend/tests/integration/test_sheet_outgoing_api.py`, `frontend/src/pages/sheets/OutgoingDialog.tsx`, `OutgoingDialog.test.tsx`,
  `outgoingModel.ts`, `sheetCopy.ts`, `frontend/src/types/sheets.ts`, `frontend/src/test/fixtures.ts`, `docs/reference/screens.md`, спека
  проверки ведомости (ссылки)

## Решения плана, которых нет в спеке

- Память представлений — вызываемый объект `_ViewsMemory`, который `build_outgoing` заводит и передаёт параметром `views_of`; по умолчанию
  там сама `_views`. Глобального состояния нет.
- Прогоны записей хранит `_Lookup`: считаются при его создании, `narrowed` переносит уже посчитанные.
- Слова и написания названий объектов даёт одна выборка `title_names` при каждом ответе окна; она заменяет `title_spellings`, число запросов
  прежнее. Часовой набор `crud/sheet_words.py` для группы `name` не используется и не меняется.
- Пометы словаря запоминаются только у слов не длиннее 64 знаков (совет Codex к `0bc64dde`); длинное слово разбирается каждый раз.
- Вкладка выносится из `OutgoingDialog.tsx` в свой файл, выбор слова и переходы — чистые функции в `wordsModel.ts`.

## Задачи

### Task 1: быстрая сборка текста

**Files**
- Edit: `backend/services/sheet_outgoing.py`
- Test: `backend/tests/integration/test_sheet_outgoing_lookup.py`

**Interfaces**
- Потребляет: `_views`, `_Lookup`, `_lookup`, `_blocked`, `_replace`, `find_marks`, `build_outgoing`, `scan_texts` (существуют).
- Производит:

```python
Views = tuple[tuple[str, tuple[int, ...] | None], ...]

def _views(text: str) -> Views

_VIEWS_LIMIT: int = 64 * 2**20            # байт учётного веса на одну сборку

class _ViewsMemory:
    weight: int
    def __init__(self, limit: int = _VIEWS_LIMIT) -> None
    def __call__(self, text: str) -> Views

# _Lookup.narrowed, _Lookup.find, _blocked, _replace, find_marks получают views_of: Callable[[str], Views] = _views
```

**Утверждения**
- *Равенство точному проходу.* Для каждого случая первого списка §4 `Outgoing` совпадает с собранным на эталоне: `find` и `narrowed` без всякого
  отбора и без памяти. В каждом случае эталон что-то задерживает, закрывает часть или отпускает.
- *Свойство.* Случайные тексты из прогонов записей, кавычек, дефисов, переносов, цифр вплотную к буквам и латинских двойников: ответ `find`
  равен эталону для всех четырёх видов записей. Доля текстов, где эталон нашёл запись, — не меньше четверти.
- *Деление.* `_TOKEN_RE` и `_WORD_RUN_RE` дают одинаковые прогоны на тех же случайных текстах.
- *Отбор работает.* На ведомости, где запись стоит в одной строке из многих, точный поиск получает её только на единицах, в которых есть
  все её прогоны.
- *Память, попадание.* Сохранённое представление при повторе того же текста отдаётся без нового расчёта, вес не растёт.
- *Память, не поместилось.* Представление, с которым предел был бы превышен, при повторе считается заново, вес не растёт, ответ равен `_views`.
  При пределе 0 так ведёт себя каждый непустой текст.
- *Память, предел.* Вес не превышает предела при пределе 0, при пределе посреди сборки и при тексте с
  картой переносов; результат во всех трёх случаях равен эталону. Вес учитывает карту: у текста с переносом он больше, чем у такого же без
  него, не менее чем на 36 байт за позицию. Вторая сборка начинает с нулевого веса, в том числе после ошибки в первой.
- *Отпечатки.* Прежние наборы окна, запроса и очереди проходят без правок.

**Имена**
- Заводятся этой задачей: `Views`, `_VIEWS_LIMIT`, `_ViewsMemory`, параметр `views_of`.
- Существуют, проверено `grep`-ом: `_views`, `_Lookup`, `_lookup`, `_blocked`, `_replace`, `find_marks`, `build_outgoing`, `_TOKEN_RE`,
  `_WORD_RUN_RE`, `scan_texts`, `build_privacy_dictionary`.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/integration/test_sheet_outgoing_lookup.py` — ДО 0, ПОСЛЕ ≥ 20.
- `tests/unit/test_sheet_request.py` — 124 и 124; `tests/integration/test_sheet_outgoing_api.py` — 121 и 121;
  `tests/integration/test_sheet_queue.py` — 148 и 148.
- Локально на настоящей ведомости: `Outgoing` равен собранному на `main`, сборка не дольше 4 с (на `main` 12,7 с).

### Task 2: группы слов

**Files**
- Create: `backend/services/sheet_word_groups.py`
- Edit: `backend/services/sheet_outgoing.py`, `backend/routers/sheets.py`
- Test: `backend/tests/unit/test_sheet_word_groups.py`, `backend/tests/integration/test_sheet_outgoing_api.py`

**Interfaces**
- Потребляет: `unfamiliar_words`, `title_spellings`, `_word_key`, `words_of`, `known_words` (существуют).
- Производит:

```python
# services/sheet_outgoing.py
class Outgoing:
    broken: Mapping[int, tuple[str, str, str]]   # название, единица, комментарий после замен, до склейки переносов

@dataclass(frozen=True)
class TitleNames:
    words: frozenset[str]        # words_of названий всех объектов
    spellings: frozenset[str]    # то, что отдавала title_spellings

def title_names(db: Session) -> TitleNames       # заменяет title_spellings

# services/sheet_word_groups.py
WordGroup = Literal["name", "latin", "plain", "other"]

def word_groups(
    unfamiliar: Mapping[str, tuple[int, ...]],
    broken: Mapping[int, tuple[str, str, str]],
    *,
    titles: TitleNames,
) -> Mapping[str, WordGroup]
```

Ответ `GET /sheets/{id}/outgoing` и действий окна: `unfamiliar: [{word, rows, group}]`.

**Утверждения**
- *Порядок групп.* Слово названия объекта латиницей — `name`, а не `latin`. Слово с обычным и именным разбором — `name`. «-ский» во всех родах,
  числах и падежах — `name`, «-ческий» — нет. Написание с латинским двойником хотя бы в одной строке — `latin`. Незнакомое словарю
  русское слово — `other`.
- *Начало фразы.* Каждая строка таблицы §2.2 — свой случай. Перенос вида `\r\n`, вертикальная табуляция и U+2028 считаются переносом, знак «/»
  с пробелами — нет.
- *Все употребления.* Слово первым в названии и в середине комментария — `other`; в середине единицы — `other`; второе написание с тем же
  ключом в середине — `other`; единственное употребление в середине лежит в убранной или задержанной строке — `plain`; употребление с
  маленькой буквы в середине не мешает; одно употребление прописными — `other`.
- *Свежие названия.* Часовой набор прочитан, объект переименован, окно запрошено снова без обновления набора: слово нового названия,
  стоявшее в `plain`, получает `name`; слово нового названия, которое набор считает знакомым, появляется в списке с `name`. То же для
  заведённого объекта. Слово прежнего названия `name` теряет. Чтение названий на ответ одно.
- *Полнота.* У каждого слова ответа ровно одна группа; слова, их строки и порядок такие же, как до задачи.
- *Словарь не загрузился.* Ответ 200, `plain` нет ни у одного слова, `name` ставится по названиям объектов и «-ский»; в журнале нет слов
  ведомости.
- *Память помет.* Повторный разбор слова к словарю не обращается; слово длиннее 64 знаков не запоминается.
- *Наружу.* `broken` нет в ответе API и в телах частей; отпечатки прежние.

**Имена**
- Заводятся этой задачей: `sheet_word_groups`, `WordGroup`, `word_groups`, `TitleNames`, `title_names`, `Outgoing.broken`, поле `group`.
- Существуют, проверено `grep`-ом: `unfamiliar_words`, `title_spellings`, `_word_key`, `words_of`, `known_words`, `_outgoing_body`.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/unit/test_sheet_word_groups.py` — ДО 0, ПОСЛЕ ≥ 35.
- `tests/integration/test_sheet_outgoing_api.py` — ДО 121, ПОСЛЕ ≥ 128.
- Локально на настоящей ведомости: `name` 24, `other` 154, `latin` 303, `plain` 88.

### Task 3: вкладка «Незнакомые слова»

**Files**
- Create: `frontend/src/pages/sheets/UnfamiliarWords.tsx`, `wordsModel.ts`
- Edit: `OutgoingDialog.tsx`, `outgoingModel.ts`, `sheetCopy.ts`, `types/sheets.ts`, `test/fixtures.ts`
- Test: `UnfamiliarWords.test.tsx`, `wordsModel.test.ts`, `OutgoingDialog.test.tsx`

**Interfaces**
- Потребляет: ответ задачи 2; `outgoingView`, `RowText`, `RecalcOverlay` (существуют).
- Производит:

```ts
export type SheetWordGroup = "name" | "latin" | "plain" | "other"
export interface WordItem { word: string; rows: number[]; group: SheetWordGroup }
export interface WordSection { group: SheetWordGroup; items: WordItem[] }

export function wordSections(items: WordItem[]): WordSection[]                      // порядок экрана, без пустых
export function visibleWords(sections: WordSection[], plainOpen: boolean): WordItem[]
export function currentWord(visible: WordItem[], selected: string | null): string | null
export function afterAction(visible: WordItem[], selected: string): string | null    // следующее, у последнего — предыдущее
```

**Утверждения**
- Порядок групп, числа, цифра строк только при двух и больше, свёрнутая последняя группа с приглашением — как в §3 и макете. Счётчик
  вкладки включает свёрнутые.
- Нажатие показывает строки слова справа с выделением; 20 строк и «Показать все строки (N)» при 21, при 20 кнопки нет; у другого слова
  список снова свёрнут до 20.
- «Скрыть слово» и «Не отправлять строки» отправляют то же, что сейчас, для слова, которое показано справа. Успех — выбрано следующее видимое, фокус
  на нём; у последнего — предыдущее. Отказ — выбор и строки прежние. Действие убрало и следующее слово — выбрано первое видимое.
- Свернуть группу с выбранным словом — выбрано первое видимое, фокус на кнопке группы, одно слово списка доступно по Tab. Видимых нет,
  свёрнутые есть — приглашение раскрыть; слов нет — прежний текст.
- Действие убрало последнее видимое слово: остались свёрнутые — фокус на кнопке раскрытия группы; слов нет совсем — фокус на вкладке
  «Незнакомые слова».
- Стрелки, Home, End ходят через границы групп и не заходят в свёрнутую; на краях остаются на месте.
- Повторное подтверждение: слова и число строк — по показанным частям, переключатель «Показать всю ведомость» выбор не ломает.
- 569 слов: открытие вкладки и нажатие стрелки без заметной задержки; строки рисуются только у выбранного слова.
- Остальные вкладки, низ окна и возврат фокуса работают как прежде: прежние случаи набора, кроме двух о карточке слова, не меняются.

**Имена**
- Заводятся этой задачей: `UnfamiliarWords`, `SheetWordGroup`, `WordItem`, `WordSection`, `wordSections`, `visibleWords`, `currentWord`, `afterAction`.
- Существуют, проверено `grep`-ом: `OutgoingDialog`, `outgoingView`, `RowText`, `ROW_GRID`, `Collapsible`, `RecalcOverlay`.

**Проверка**
- `cd frontend && npx vitest run src/pages/sheets/UnfamiliarWords.test.tsx src/pages/sheets/wordsModel.test.ts` — ДО 0, ПОСЛЕ ≥ 26.
- `npx vitest run src/pages/sheets/OutgoingDialog.test.tsx` — ДО 17, ПОСЛЕ ≥ 17.
- `npx tsc -b --noEmit`, `npx eslint src/pages/sheets`.
- Снимки рядом с макетом: 1440 и 390 точек, обе темы.

### Task 4: приёмка и документы

**Files**
- Create: `docs/devlog/2026-12-31-large-sheet-words.md`
- Edit: `docs/reference/screens.md`, `docs/superpowers/specs/2026-12-29-tender-sheet-check-design.md`

**Interfaces**
- Потребляет: задачи 1–3. Производит: ничего.

**Утверждения**
- Таблица скорости §4 замерена в браузере на копии базы: по три раза, средний по величине. Первое открытие и «Скрыть слово» — до 5 с,
  повторное — не дольше 1,2 с и рядом замер `main`; открытие сразу после запуска сервера записано.
- Цель не достигнута — остановка и доклад пользователю, а не правка цели.
- Devlog называет замеры, отступления, тронутые области и прочитанные файлы граблей.
- Копия базы, стенд и временные файлы после приёмки убраны.

**Имена**
- Не заводятся.

**Проверка**
- `just check-agents-index` — 18 из 18. CI ветки — все наборы зелёные.

### Task 5: запас ответов проверки (добавлена 31.12.2026 по замеру приёмки)

**Files**
- Edit: `backend/services/sheet_outgoing.py`, `backend/services/sheet_view.py`
- Test: `backend/tests/integration/test_sheet_outgoing_lookup.py`, `backend/tests/integration/test_sheet_queue.py`

**Interfaces**
- Производит: `Checks(limit)`, `build_outgoing(..., checks: Checks | None = None)`; `_Term.needle`.

**Утверждения**
- Сборка с запасом равна точному проходу во всех случаях §4 спеки; новая запись словаря находится в неизменившейся строке.
- Предел запаса соблюдён, у другой ведомости запас свой, ошибка сборки его не портит.
- Предпроверка замен не теряет ни одной замены.

**Имена**
- «Запас ответов» — ответы проверки, оставшиеся от прошлой сборки той же ведомости.

**Проверка**
- `uv run pytest -n 0 tests/integration/test_sheet_outgoing_lookup.py tests/integration/test_sheet_outgoing_api.py tests/integration/test_sheet_queue.py`
- Замер «Скрыть слово» в браузере, см. задачу 4.

## Команды проверки

- По задаче: указаны в самой задаче.
- По фиче целиком: `just ci` в GitHub Actions и замер задачи 4 на стенде ветки.
