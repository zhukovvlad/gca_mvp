/**
 * Оформление панели управления экрана сравнения — ОДНО место на все её группы:
 * «Показатель», «НДС», «Единая ставка», чипы класса объекта и «Режим» с рядом и
 * месяцем в поправке на инфляцию.
 *
 * Рецептом классов, а не компонентом: три группы отличаются не разметкой, а
 * данными и правилами недоступности — «Привести» гаснет, пока не выбран ряд, а
 * корзины приходят словарём. Компонент пришлось бы параметризовать до состояния,
 * в котором он читается хуже трёх явных `map`-ов; расходились же не структуры, а
 * четыре правила оформления, и теперь они лежат тут (`DEVIATION_TONE_CLASS` в
 * `ComparePage` — та же идиома).
 *
 * Источник — макет `2026-08-19-comparison-cost-chart-mockup.html`, правила
 * `.controls`, `.ctl`, `.ctl-lbl` и `.seg-ctl`. Имена переменных макета и токены
 * приложения НЕ совпадают (`AGENTS.md` §11), но цвета совпадают hex-в-hex:
 * `--action` = `--action-primary`, `--bd` = `--border-default`,
 * `--bd-subtle` = `--border-subtle`, `--sunken` = `--bg-surface-sunken`,
 * `--fg4` = `--text-muted`, `--fg3` = `--text-tertiary`.
 */

/**
 * Ряд ячеек панели.
 *
 * Выравнивание по НИЗУ, а не по центру: подписи стоят над контролами, а контролы
 * разной высоты — селектор выше сегментного переключателя, — и по центру их
 * основания разъезжались бы. Зазор 18px взят из макета буквально: на 16 подпись
 * «Единая ставка» прилипала к соседней группе и читалась как её продолжение.
 */
export const CONTROLS_ROW_CLASS = "flex flex-wrap items-end gap-x-[18px] gap-y-3";

/** Ячейка панели: подпись НАД контролом. */
export const CONTROL_CELL_CLASS = "flex flex-col gap-1.5";

/**
 * Подпись ячейки. Одна на все шесть подписей панели — до этого верхний ряд был
 * набран капителью, а подписи внутри поправки на инфляцию строчными, и экран
 * читался собранным из двух разных панелей.
 */
export const CONTROL_LABEL_CLASS =
  "text-2xs font-semibold tracking-wide text-fg-tertiary uppercase";

/** Обойма группы: одна рамка вокруг всех сегментов, углы срезаны по ней. */
export const SEGMENTED_GROUP_CLASS = "inline-flex overflow-hidden rounded-lg border border-border";

/**
 * Сегмент в любом состоянии.
 *
 * Разделитель — левой рамкой сегмента, а не правой предыдущего: у макета
 * `button + button`, и у первого сегмента рамки нет вовсе (`first:border-l-0`),
 * иначе она удвоила бы рамку обоймы.
 *
 * Выключенный сегмент — подложка `sunken` и текст `fg-muted` вместо
 * полупрозрачности: `disabled:opacity-50` у `Button` гасит и подложку, и текст
 * разом, отчего сегмент выцветает в пятно вместо того, чтобы читаться как
 * «есть, но недоступно». `disabled:opacity-100` снимает базовое правило, и
 * порядок в `cn` тут не помог бы — это разные утилиты, а не одна.
 *
 * Заливка `surface` названа ЯВНО, хотя на карточке она и так белая: та же обойма
 * стоит внутри акцентной группы поправки на инфляцию, и прозрачный `ghost`
 * пропустил бы зелёную подложку внутрь переключателя.
 *
 * Наведение (по макету — подложка `sunken`, текст `fg`) только на доступном
 * сегменте (`enabled:`); `dark:`-вариант нужен, потому что у `ghost` свой
 * `dark:hover:bg-muted/50`, специфичнее обычного `hover:`. Указатель: у базы
 * `Button` `disabled:pointer-events-none` — стрелка и немая подсказка `title`
 * недоступного сегмента; `disabled:pointer-events-auto` возвращает их, а клик по
 * нативно `disabled` кнопке всё равно не срабатывает.
 *
 * Ширина не прыгает от нажатия (техдолг 79): нажатый сегмент жирный (`font-semibold`),
 * и без страховки кнопка расширялась бы при выборе. Невидимая жирная копия подписи —
 * `after:content-[attr(data-label)]` — стоит ПОД видимой (`flex-col`, `after:h-0`), и
 * ширина кнопки всегда равна бо́льшей из двух. Горизонтальный `inline-flex` с `gap`
 * поставил бы копию в ряд и прибавил ширину, поэтому колонка и `gap-0`. Каждый сегмент
 * с этим классом обязан нести `data-label` — текст кнопки.
 */
export const SEGMENTED_ITEM_CLASS =
  "cursor-pointer rounded-none border-l border-l-border-subtle bg-surface text-fg-secondary first:border-l-0 " +
  "enabled:hover:bg-surface-sunken enabled:hover:text-fg dark:enabled:hover:bg-surface-sunken " +
  "disabled:cursor-not-allowed disabled:bg-surface-sunken disabled:text-fg-muted disabled:opacity-100 " +
  "disabled:pointer-events-auto " +
  "flex-col gap-0 after:content-[attr(data-label)] after:block after:h-0 after:overflow-hidden " +
  "after:invisible after:font-semibold";

/**
 * Нажатый сегмент — ТЁМНАЯ заливка `--action`, а не светло-зелёная `accent-soft`.
 *
 * `accent-soft` на этом экране занят другим смыслом: им же покрашены чипы класса
 * объекта и ячейки отклонения вниз, и выбранный сегмент сливался с ними в один
 * «зелёный» уровень. Ховер прибит к той же заливке: `ghost` у `Button` иначе
 * перекрашивает нажатый сегмент в `muted` под курсором; в тёмной теме у `ghost`
 * своё `dark:hover:bg-muted/50` специфичнее, поэтому `dark:`-ховер задан отдельно
 * (иначе светлый текст на тёмной подложке исчезает). Модификаторы — те же
 * `enabled:hover:`, что у `SEGMENTED_ITEM_CLASS`: тогда `cn` заменяет ховер сегмента
 * этим, а с простым `hover:` выиграло бы более специфичное `enabled:hover:` сегмента.
 */
export const SEGMENTED_ITEM_ACTIVE_CLASS =
  "bg-action font-semibold text-action-text enabled:hover:bg-action-hover enabled:hover:text-action-text " +
  "dark:enabled:hover:bg-action-hover dark:enabled:hover:text-action-text";
