/**
 * Модель блока «Почему не с чем сравнить» (спека А13 §4): группы и причины, части полосы, правило долей,
 * дерево «семья → вариант → строки». Чистые функции; деньги — строки `Decimal`, складываются точно
 * (`addDecimalStrings`), доли считаются по `net` и нужны только для ширины и подписи.
 */
import { addDecimalStrings, compareDecimalStrings } from "@/lib/decimal";
import type { MoneyPair, NoHistoryReason, OurPriceLine, OurPriceLineState, OurPriceTotals } from "@/types/domain";

import {
  BREAKDOWN_COPY,
  compositeNoHistoryLabel,
  LINE_STATE_LABEL,
  NO_HISTORY_REASON_LABEL,
  noZoneMatchLabel,
} from "./ourPriceCopy";
import { isInComparedSection } from "./offerFilter";
import { paramText, paramWarn } from "./paramsCopy";

export type GroupKey = "waiting" | "catalog" | "contractor" | "object" | "no_analog";

/** Причина строки: состояние, у «нет истории» — `no_history:<причина>`, без причины — `no_history:none`. */
export type ReasonKey =
  | Exclude<OurPriceLineState, "comparable" | "unit_mismatch" | "no_history">
  | `no_history:${NoHistoryReason | "none"}`;

export interface BreakdownReason {
  key: ReasonKey;
  lines: number;
  amount: MoneyPair | null;
}

export interface BreakdownGroup {
  key: GroupKey;
  reasons: BreakdownReason[];
  lines: number;
  amount: MoneyPair;
}

export type StripPartKey = "compared" | "cannot" | "ask" | "unit_mismatch" | "outside";

export interface StripPart {
  key: StripPartKey;
  amount: MoneyPair;
  lines: number | null;
}

export type ShareMode = { kind: "shares" } | { kind: "list"; why: "zero_total" | "negative" };

/** Группы и причины в порядке спеки А13 §4.2; `unknown_vat_base` — последняя причина «вопроса подрядчику» (страховка). */
const GROUP_REASONS: Array<{ key: GroupKey; reasons: ReasonKey[] }> = [
  { key: "waiting", reasons: ["in_progress", "no_variant", "no_zone"] },
  { key: "catalog", reasons: ["no_history:no_params", "no_history:composite", "no_history:path_conflict"] },
  { key: "contractor", reasons: ["lump_sum", "no_price", "unknown_vat_base"] },
  { key: "object", reasons: ["no_area"] },
  {
    key: "no_analog",
    reasons: ["no_history:no_family", "no_history:no_zone_match", "no_history:excluded", "no_history:none", "not_by_area"],
  },
];

const ZERO: MoneyPair = { net: "0", shown: "0" };

/** Сумма пар: `net` и `shown` отдельно; `shown` неизвестен, если неизвестен у любого слагаемого. */
export function addPairs(left: MoneyPair, right: MoneyPair | null): MoneyPair {
  if (right === null) return left;
  const shown =
    left.shown === null || right.shown === null ? null : (addDecimalStrings(left.shown, right.shown) ?? null);
  return { net: addDecimalStrings(left.net, right.net) ?? left.net, shown };
}

/** Знак суммы по `net`: -1, 0, 1; нечисловое считается нулём. */
function signOf(net: string): -1 | 0 | 1 {
  return compareDecimalStrings(net, "0") ?? 0;
}

/** Корзины причин из итогов: состояния — `by_state`, причины «нет истории» — `by_state.no_history.by_reason`. */
function reasonBucket(totals: OurPriceTotals, key: ReasonKey): { lines: number; amount: MoneyPair | null } | null {
  const byState = totals.not_comparable.by_state;
  if (key.startsWith("no_history:")) {
    const reason = key.slice("no_history:".length) as NoHistoryReason | "none";
    return byState.no_history?.by_reason?.[reason] ?? null;
  }
  return byState[key as Exclude<OurPriceLineState, "no_history">] ?? null;
}

/** Группы участника: пустые группы и причины без строк отсутствуют; сумма группы — сумма её причин. */
export function breakdownGroups(totals: OurPriceTotals): BreakdownGroup[] {
  const groups: BreakdownGroup[] = [];
  for (const { key, reasons: keys } of GROUP_REASONS) {
    const reasons: BreakdownReason[] = [];
    for (const reasonKey of keys) {
      const found = reasonBucket(totals, reasonKey);
      if (found === null || found.lines <= 0) continue;
      reasons.push({ key: reasonKey, lines: found.lines, amount: found.amount });
    }
    if (reasons.length === 0) continue;
    groups.push({
      key,
      reasons,
      lines: reasons.reduce((sum, r) => sum + r.lines, 0),
      amount: reasons.reduce((sum, r) => addPairs(sum, r.amount), ZERO),
    });
  }
  return groups;
}

/** Части полосы (спека А13 §4.1); `kp_total = null` — полосы нет; «вне строк» — только при ненулевой сумме. */
export function stripParts(totals: OurPriceTotals, groups: BreakdownGroup[]): StripPart[] {
  if (totals.kp_total === null) return [];
  const cannotGroups = groups.filter((g) => g.key !== "contractor");
  const ask = groups.find((g) => g.key === "contractor");
  const parts: StripPart[] = [
    { key: "compared", amount: totals.comparable_amount ?? ZERO, lines: totals.comparable_lines },
    {
      key: "cannot",
      amount: cannotGroups.reduce((sum, g) => addPairs(sum, g.amount), ZERO),
      lines: cannotGroups.reduce((sum, g) => sum + g.lines, 0),
    },
    { key: "ask", amount: ask?.amount ?? ZERO, lines: ask?.lines ?? 0 },
    { key: "unit_mismatch", amount: totals.unit_mismatch_amount ?? ZERO, lines: totals.unit_mismatch_lines },
  ];
  const outside = totals.outside_lines;
  if (outside !== null && signOf(outside.net) !== 0) parts.push({ key: "outside", amount: outside, lines: null });
  return parts;
}

/**
 * Правило долей полосы (спека А13 §4.1): пропорциональная, только если `kp_total > 0`, все части `>= 0` и все
 * группы внутри «пока не умеет сравнить» `>= 0`; иначе список сумм со знаком и плашка.
 */
export function stripShareMode(kpTotal: MoneyPair, parts: StripPart[], groups: BreakdownGroup[]): ShareMode {
  const total = signOf(kpTotal.net);
  if (total === 0) return { kind: "list", why: "zero_total" };
  if (total < 0) return { kind: "list", why: "negative" };
  const inside = groups.filter((g) => g.key !== "contractor");
  const negative = parts.some((p) => signOf(p.amount.net) < 0) || inside.some((g) => signOf(g.amount.net) < 0);
  return negative ? { kind: "list", why: "negative" } : { kind: "shares" };
}

/**
 * Правило долей групп и причин (спека А13 §4.2): плитка `> 0`, все группы `>= 0` и все причины `>= 0`.
 * Плитка не положительна — `zero_total` (экран пишет плашку про плитку); отрицательная группа или причина —
 * `negative`.
 */
export function groupShareMode(tile: MoneyPair, groups: BreakdownGroup[]): ShareMode {
  if (signOf(tile.net) <= 0) return { kind: "list", why: "zero_total" };
  const negative = groups.some(
    (g) => signOf(g.amount.net) < 0 || g.reasons.some((r) => r.amount !== null && signOf(r.amount.net) < 0)
  );
  return negative ? { kind: "list", why: "negative" } : { kind: "shares" };
}

/**
 * Доля части в целом по `net`, проценты. Ничего не обрезает: экран зовёт её только в режиме `shares`, где целое
 * `> 0` и части `>= 0`. Целое `<= 0`, часть `null` или нечисловое — `0`; `NaN` не бывает.
 */
export function shareOf(part: MoneyPair | null, whole: MoneyPair): number {
  if (part === null) return 0;
  const wholeSign = compareDecimalStrings(whole.net, "0");
  if (wholeSign === null || wholeSign <= 0 || compareDecimalStrings(part.net, "0") === null) return 0;
  const percent = (Number(part.net) / Number(whole.net)) * 100;
  return Number.isFinite(percent) ? percent : 0;
}

/** Причина строки; сравнимая, «разные единицы» и строка сравнённого раздела причины не имеют. */
export function lineReasonKey(line: OurPriceLine): ReasonKey | null {
  if (isInComparedSection(line)) return null;
  if (line.state === "comparable" || line.state === "unit_mismatch") return null;
  if (line.state === "no_history") return `no_history:${line.no_history_reason ?? "none"}`;
  return line.state;
}

/** Подпись причины: прежние тексты состояний и причин «нет истории» (спека А13 §4.2). */
export function breakdownReasonLabel(key: ReasonKey): string {
  if (!key.startsWith("no_history:")) return LINE_STATE_LABEL[key as OurPriceLineState];
  const reason = key.slice("no_history:".length) as NoHistoryReason | "none";
  if (reason === "none") return LINE_STATE_LABEL.no_history;
  if (reason === "composite") return compositeNoHistoryLabel(null);
  if (reason === "no_zone_match") return noZoneMatchLabel(null);
  return NO_HISTORY_REASON_LABEL[reason];
}

/** Сумма строки по `net`: строка без суммы — ноль. */
function lineNet(line: OurPriceLine): string {
  return line.kp.total?.net ?? "0";
}

/** Порядок строк: по убыванию суммы, строки без суммы — в конце; при равных сортировка устойчива. */
function compareLinesDesc(a: OurPriceLine, b: OurPriceLine): number {
  const aNull = a.kp.total === null;
  const bNull = b.kp.total === null;
  if (aNull !== bNull) return aNull ? 1 : -1;
  return -(compareDecimalStrings(lineNet(a), lineNet(b)) ?? 0);
}

/** Строки причины по убыванию `kp.total.net`, при равных — порядок входа. */
export function flatLines(lines: OurPriceLine[], reason: ReasonKey): OurPriceLine[] {
  return lines.filter((line) => lineReasonKey(line) === reason).sort(compareLinesDesc);
}

export interface VariantNode {
  /** `variant_id`; `null` — корзина «вариант не определён». */
  id: number | null;
  /** Главные параметры самой дорогой строки; `null` — их нет или вариант не определён. */
  labelParts: Array<{ name: string; text: string; warn: boolean }> | null;
  /** `variant_label`, если у самой дорогой строки нет главных параметров; у ключа `null` — `null`. */
  fallbackLabel: string | null;
  amount: MoneyPair;
  rows: OurPriceLine[];
  /** `context_id` самой дорогой строки варианта. */
  contextId: number | null;
}

export interface FamilyNode {
  /** `breakdown_family.id`; `null` — корзина «семья не назначена». */
  id: number | null;
  title: string | null;
  amount: MoneyPair;
  lines: number;
  variants: VariantNode[];
}

function linePair(line: OurPriceLine): MoneyPair {
  return line.kp.total ?? ZERO;
}

/** Текст подписи варианта для порядка: главные параметры, запасная подпись либо подпись корзины «не определён». */
function variantLabelText(variant: VariantNode): string {
  if (variant.id === null) return BREAKDOWN_COPY.nodes.noVariant;
  if (variant.labelParts !== null) return variant.labelParts.map((p) => `${p.name}: ${p.text}`).join(" · ");
  return variant.fallbackLabel ?? "";
}

/** Порядок ключей: числа по возрастанию, `null` — последним. */
function compareKeys(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

function mainParams(row: OurPriceLine): Array<{ name: string; text: string; warn: boolean }> {
  return row.params
    .filter((p) => p.role === "main")
    .map((p) => ({ name: p.name, text: paramText(p), warn: paramWarn(p) }));
}

function variantNode(id: number | null, rows: OurPriceLine[]): VariantNode {
  const sorted = [...rows].sort(compareLinesDesc);
  const top = sorted[0];
  const main = id === null ? [] : mainParams(top);
  return {
    id,
    labelParts: main.length > 0 ? main : null,
    fallbackLabel: id !== null && main.length === 0 ? top.variant_label : null,
    amount: sorted.reduce((sum, row) => addPairs(sum, linePair(row)), ZERO),
    rows: sorted,
    contextId: top.context_id,
  };
}

/**
 * Дерево «семья → вариант → строки» причины (спека А13 §4.4): ключи — `breakdown_family.id` и `variant_id`, подписи
 * от ключей отделены (подпись семьи — `breakdown_family.title`, поле `family` строки не используется). Порядок —
 * по убыванию суммы, при равных — по подписи, затем по ключу.
 */
export function familyTree(lines: OurPriceLine[], reason: ReasonKey): FamilyNode[] {
  const byFamily = new Map<number | null, { title: string | null; rows: OurPriceLine[] }>();
  for (const line of lines) {
    if (lineReasonKey(line) !== reason) continue;
    const id = line.breakdown_family?.id ?? null;
    let entry = byFamily.get(id);
    if (entry === undefined) {
      entry = { title: line.breakdown_family?.title ?? null, rows: [] };
      byFamily.set(id, entry);
    }
    entry.rows.push(line);
  }
  const families: FamilyNode[] = [...byFamily].map(([id, { title, rows }]) => {
    const byVariant = new Map<number | null, OurPriceLine[]>();
    for (const row of rows) {
      const bucket = byVariant.get(row.variant_id);
      if (bucket === undefined) byVariant.set(row.variant_id, [row]);
      else bucket.push(row);
    }
    const variants = [...byVariant]
      .map(([variantId, variantRows]) => variantNode(variantId, variantRows))
      .sort(
        (a, b) =>
          -(compareDecimalStrings(a.amount.net, b.amount.net) ?? 0) ||
          variantLabelText(a).localeCompare(variantLabelText(b), "ru") ||
          compareKeys(a.id, b.id)
      );
    return {
      id,
      title,
      lines: rows.length,
      amount: rows.reduce((sum, row) => addPairs(sum, linePair(row)), ZERO),
      variants,
    };
  });
  return families.sort(
    (a, b) =>
      -(compareDecimalStrings(a.amount.net, b.amount.net) ?? 0) ||
      (a.title ?? BREAKDOWN_COPY.nodes.noFamily).localeCompare(b.title ?? BREAKDOWN_COPY.nodes.noFamily, "ru") ||
      compareKeys(a.id, b.id)
  );
}

/**
 * Строке варианта нужна своя ячейка параметров, если текст её главных параметров (тот же `paramText`) отличается
 * от подписи варианта: конфликт по разделам, прежнее или уточняемое значение. У варианта без подписи по
 * параметрам сравнивать не с чем — ячейки нет.
 */
export function rowNeedsParams(row: OurPriceLine, variant: VariantNode): boolean {
  if (variant.labelParts === null) return false;
  const render = (parts: Array<{ name: string; text: string }>): string =>
    parts.map((p) => `${p.name}: ${p.text}`).join(" · ");
  return render(mainParams(row)) !== render(variant.labelParts);
}
