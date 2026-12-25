import { describe, expect, it } from "vitest";

import { ourPriceLineFixture, ourPriceParamFixture } from "@/test/fixtures";
import type { MoneyPair, NoHistoryReason, OurPriceLine, OurPriceLineState, OurPriceTotals } from "@/types/domain";

import {
  breakdownGroups,
  familyTree,
  flatLines,
  groupShareMode,
  lineReasonKey,
  rowNeedsParams,
  shareOf,
  stripParts,
  stripShareMode,
  type BreakdownGroup,
  type ReasonKey,
} from "./breakdownModel";
import { sectionTotalsFixture } from "@/test/fixtures";
import { LINE_STATE_LABEL } from "./ourPriceCopy";

const pair = (net: string, shown: string | null = net): MoneyPair => ({ net, shown });

type Bucket = { lines: number; amount: MoneyPair | null };

/** Итоги участника: только то, что читает модель; прочее — нули. */
function totals(opts: {
  states?: Partial<Record<OurPriceLineState, Bucket>>;
  reasons?: Partial<Record<NoHistoryReason | "none", Bucket>>;
  comparable?: string;
  comparableLines?: number;
  unitMismatch?: string;
  unitMismatchLines?: number;
  kp?: string | null;
  outside?: string | null;
}): OurPriceTotals {
  const by_state: OurPriceTotals["not_comparable"]["by_state"] = { ...opts.states };
  if (opts.reasons !== undefined) {
    const lines = Object.values(opts.reasons).reduce((s, b) => s + b.lines, 0);
    by_state.no_history = { lines, amount: null, by_reason: opts.reasons };
  }
  return {
    over_lowest: null,
    over_freshest: null,
    comparable_lines: opts.comparableLines ?? 0,
    freshest_lines: 0,
    below: null,
    below_lines: 0,
    unit_mismatch_lines: opts.unitMismatchLines ?? 0,
    unit_mismatch_amount: pair(opts.unitMismatch ?? "0"),
    not_comparable: { total: null, by_state },
    comparable_amount: pair(opts.comparable ?? "0"),
    kp_total: opts.kp === null ? null : pair(opts.kp ?? "0"),
    outside_lines: opts.outside === null ? null : pair(opts.outside ?? "0"),
  };
}

const bucket = (lines: number, net: string | null): Bucket => ({ lines, amount: net === null ? null : pair(net) });

function group(groups: BreakdownGroup[], key: BreakdownGroup["key"]): BreakdownGroup {
  const found = groups.find((g) => g.key === key);
  if (found === undefined) throw new Error(`нет группы ${key}`);
  return found;
}

describe("breakdownGroups (критерий 9)", () => {
  it("группа — сумма своих причин, порядок групп и причин по спеке", () => {
    const groups = breakdownGroups(
      totals({
        states: {
          no_price: bucket(1, "150"),
          lump_sum: bucket(2, "200"),
          no_variant: bucket(3, "30"),
          in_progress: bucket(1, "20"),
          no_area: bucket(4, "70"),
        },
        reasons: {
          none: bucket(1, "5"),
          composite: bucket(2, "10"),
          no_params: bucket(1, "40"),
          excluded: bucket(1, "7"),
        },
      })
    );
    expect(groups.map((g) => g.key)).toEqual(["waiting", "catalog", "contractor", "object", "no_analog"]);
    expect(group(groups, "waiting").reasons.map((r) => r.key)).toEqual(["in_progress", "no_variant"]);
    expect(group(groups, "catalog").reasons.map((r) => r.key)).toEqual(["no_history:no_params", "no_history:composite"]);
    expect(group(groups, "contractor").reasons.map((r) => r.key)).toEqual(["lump_sum", "no_price"]);
    expect(group(groups, "no_analog").reasons.map((r) => r.key)).toEqual(["no_history:excluded", "no_history:none"]);
    expect(group(groups, "waiting").amount).toEqual(pair("50"));
    expect(group(groups, "waiting").lines).toBe(4);
    expect(group(groups, "catalog").amount).toEqual(pair("50"));
    expect(group(groups, "contractor").amount).toEqual(pair("350"));
    expect(group(groups, "no_analog").amount).toEqual(pair("12"));
    expect(group(groups, "object").amount).toEqual(pair("70"));
  });

  it("пустые группы и причины отсутствуют; пары суммируются по net и shown отдельно", () => {
    const groups = breakdownGroups(
      totals({
        states: { in_progress: { lines: 1, amount: pair("10.10", "12.12") }, no_zone: { lines: 1, amount: pair("0.20", "0.24") } },
      })
    );
    expect(groups.map((g) => g.key)).toEqual(["waiting"]);
    expect(groups[0].amount).toEqual(pair("10.3", "12.36"));
    expect(breakdownGroups(totals({}))).toEqual([]);
    expect(breakdownGroups(totals({ states: { in_progress: bucket(0, "0") } }))).toEqual([]);
  });

  it("unknown_vat_base — последней причиной «вопроса подрядчику», amount null", () => {
    const groups = breakdownGroups(
      totals({ states: { unknown_vat_base: bucket(3, null), no_price: bucket(1, "10"), lump_sum: bucket(1, "5") } })
    );
    const contractor = group(groups, "contractor");
    expect(contractor.reasons.map((r) => r.key)).toEqual(["lump_sum", "no_price", "unknown_vat_base"]);
    expect(contractor.reasons[2]).toEqual({ key: "unknown_vat_base", lines: 3, amount: null });
    expect(contractor.lines).toBe(5);
    expect(contractor.amount).toEqual(pair("15"));
  });
});

/** Группы для полосы: заданные суммы по причинам-представителям. */
function groupsOf(amounts: { waiting?: string; catalog?: string; contractor?: string; object?: string; no_analog?: string }) {
  const states: Partial<Record<OurPriceLineState, Bucket>> = {};
  const reasons: Partial<Record<NoHistoryReason | "none", Bucket>> = {};
  if (amounts.waiting !== undefined) states.in_progress = bucket(1, amounts.waiting);
  if (amounts.catalog !== undefined) reasons.no_params = bucket(1, amounts.catalog);
  if (amounts.contractor !== undefined) states.lump_sum = bucket(1, amounts.contractor);
  if (amounts.object !== undefined) states.no_area = bucket(1, amounts.object);
  if (amounts.no_analog !== undefined) reasons.no_family = bucket(1, amounts.no_analog);
  return totals({ states, reasons, kp: "0" });
}

function modes(
  tot: OurPriceTotals,
  kp: string
): { parts: ReturnType<typeof stripParts>; groups: BreakdownGroup[]; mode: ReturnType<typeof stripShareMode> } {
  const groups = breakdownGroups(tot);
  const parts = stripParts({ ...tot, kp_total: pair(kp) }, groups);
  return { parts, groups, mode: stripShareMode(pair(kp), parts, groups) };
}

describe("полоса: части и правило долей (критерий 10)", () => {
  it("части полосы: сравнила, не умеет, спросить, единицы, вне строк; kp_total null — пусто", () => {
    const tot = {
      ...groupsOf({ waiting: "300", contractor: "100", object: "50", no_analog: "25" }),
      comparable_amount: pair("1000"),
      comparable_lines: 7,
      unit_mismatch_amount: pair("40"),
      unit_mismatch_lines: 2,
      outside_lines: pair("485"),
    };
    const groups = breakdownGroups(tot);
    const parts = stripParts({ ...tot, kp_total: pair("2000") }, groups);
    expect(parts.map((p) => p.key)).toEqual(["compared", "cannot", "ask", "unit_mismatch", "outside"]);
    expect(parts[0]).toEqual({ key: "compared", amount: pair("1000"), lines: 7 });
    expect(parts[1]).toEqual({ key: "cannot", amount: pair("375"), lines: 3 });
    expect(parts[2]).toEqual({ key: "ask", amount: pair("100"), lines: 1 });
    expect(parts[3]).toEqual({ key: "unit_mismatch", amount: pair("40"), lines: 2 });
    expect(parts[4]).toEqual({ key: "outside", amount: pair("485"), lines: null });

    expect(stripParts({ ...tot, kp_total: null }, groups)).toEqual([]);
    const noOutside = stripParts({ ...tot, kp_total: pair("2000"), outside_lines: pair("0.00") }, groups);
    expect(noOutside.map((p) => p.key)).not.toContain("outside");
    const nullOutside = stripParts({ ...tot, kp_total: pair("2000"), outside_lines: null }, groups);
    expect(nullOutside.map((p) => p.key)).not.toContain("outside");
  });

  it("всё положительное — доли; kp_total = 0 — список, нулевая сумма", () => {
    const tot = { ...groupsOf({ waiting: "300" }), comparable_amount: pair("700") };
    expect(modes(tot, "1000").mode).toEqual({ kind: "shares" });
    expect(modes({ ...tot, comparable_amount: pair("0") }, "0").mode).toEqual({ kind: "list", why: "zero_total" });
  });

  it("отрицательные kp_total, часть и вне строк — список, отрицательные суммы", () => {
    const tot = { ...groupsOf({ waiting: "300" }), comparable_amount: pair("700") };
    expect(modes(tot, "-5").mode).toEqual({ kind: "list", why: "negative" });
    expect(modes({ ...tot, comparable_amount: pair("-100") }, "200").mode).toEqual({ kind: "list", why: "negative" });
    expect(modes({ ...tot, outside_lines: pair("-0.01") }, "1000").mode).toEqual({ kind: "list", why: "negative" });
  });

  it("пример «1 000 / +2 000 / −1 000»: части внешне положительны, подсегмент отрицателен — список", () => {
    const tot = { ...groupsOf({ waiting: "2000", catalog: "-1000" }), comparable_amount: pair("1000") };
    const { parts, mode } = modes(tot, "2000");
    expect(parts.every((p) => compareNet(p.amount.net) >= 0)).toBe(true);
    expect(mode).toEqual({ kind: "list", why: "negative" });
  });
});

function compareNet(net: string): number {
  return Number(net);
}

describe("плитка и группы: правило долей (критерий 10)", () => {
  it("плитка <= 0 — список; отрицательная группа — список; всё положительное — доли", () => {
    const groups = breakdownGroups(groupsOf({ waiting: "50", object: "50" }));
    expect(groupShareMode(pair("100"), groups)).toEqual({ kind: "shares" });
    // Плитка <= 0 (ноль и минус) — одна причина: экран рисует по ней плашку плитки (задача 4).
    expect(groupShareMode(pair("0"), groups)).toEqual({ kind: "list", why: "zero_total" });
    expect(groupShareMode(pair("-10"), groups)).toEqual({ kind: "list", why: "zero_total" });
    expect(groupShareMode(pair("-0.00"), groups)).toEqual({ kind: "list", why: "zero_total" });
    const negative = breakdownGroups(groupsOf({ waiting: "150", object: "-50" }));
    expect(groupShareMode(pair("100"), negative)).toEqual({ kind: "list", why: "negative" });
  });

  it("отрицательная причина при положительных группах — list/negative", () => {
    const groups = breakdownGroups(
      totals({ states: { lump_sum: bucket(1, "200"), no_price: bucket(1, "-150"), in_progress: bucket(1, "50") } })
    );
    expect(group(groups, "contractor").amount).toEqual(pair("50"));
    expect(group(groups, "waiting").amount).toEqual(pair("50"));
    expect(groupShareMode(pair("100"), groups)).toEqual({ kind: "list", why: "negative" });
  });
});

describe("shareOf", () => {
  it("доля по net в процентах; целое <= 0 и часть null дают 0, NaN не бывает", () => {
    expect(shareOf(pair("250", "999"), pair("1000", "1"))).toBe(25);
    expect(shareOf(pair("1000"), pair("1000"))).toBe(100);
    expect(shareOf(null, pair("1000"))).toBe(0);
    expect(shareOf(pair("5"), pair("0"))).toBe(0);
    expect(shareOf(pair("5"), pair("-3"))).toBe(0);
    expect(shareOf(pair("abc"), pair("10"))).toBe(0);
    expect(shareOf(pair("5"), pair("abc"))).toBe(0);
    expect(Number.isNaN(shareOf(pair("0"), pair("0")))).toBe(false);
  });

  it("нечётные входы: «-0.00», пустая строка, пробелы — 0, не NaN", () => {
    expect(shareOf(pair("5"), pair("-0.00"))).toBe(0);
    expect(shareOf(pair(""), pair("10"))).toBe(0);
    expect(shareOf(pair("5"), pair(""))).toBe(0);
    // Часть «-0.00» даёт -0: в ширине и подписи это «0», поэтому сравнение по ===, а не Object.is.
    expect(shareOf(pair("-0.00"), pair("10")) === 0).toBe(true);
    expect(shareOf(pair(" 5 "), pair("10"))).toBe(50);
    for (const [p, w] of [["", ""], ["-0.00", "-0.00"], ["1e3", "10"], ["5", "1e3"], ["NaN", "NaN"]]) {
      expect(Number.isNaN(shareOf(pair(p), pair(w)))).toBe(false);
    }
  });
});

describe("no_price с ненулевой и нулевой суммой (критерий 11)", () => {
  it("ненулевая — своя доля, нулевая — shareOf 0 («без доли»)", () => {
    const groups = breakdownGroups(totals({ states: { no_price: bucket(2, "300"), lump_sum: bucket(1, "0") } }));
    const reasons = group(groups, "contractor").reasons;
    const tile = pair("300");
    const noPrice = reasons.find((r) => r.key === "no_price");
    const lump = reasons.find((r) => r.key === "lump_sum");
    expect(shareOf(noPrice?.amount ?? null, tile)).toBe(100);
    expect(shareOf(lump?.amount ?? null, tile)).toBe(0);
    expect(lump?.lines).toBe(1);
  });
});

function line(over: Partial<OurPriceLine> & { total?: string | null }): OurPriceLine {
  const { total, ...rest } = over;
  return ourPriceLineFixture({
    state: "no_history",
    no_history_reason: "no_params",
    kp: { unit_price: null, total: total === undefined || total === null ? null : pair(total) },
    ...rest,
  });
}

describe("lineReasonKey", () => {
  it("состояние, у no_history — причина или none; сравнимая и разные единицы — null", () => {
    expect(lineReasonKey(line({ state: "lump_sum" }))).toBe("lump_sum");
    expect(lineReasonKey(line({ no_history_reason: "composite" }))).toBe("no_history:composite");
    expect(lineReasonKey(line({ no_history_reason: null }))).toBe("no_history:none");
    expect(lineReasonKey(line({ state: "comparable" }))).toBeNull();
    expect(lineReasonKey(line({ state: "unit_mismatch" }))).toBeNull();
  });
});

describe("familyTree (критерий 12)", () => {
  const REASON: ReasonKey = "no_history:no_params";

  it("две семьи с одним названием и id 11 и 21 — два узла", () => {
    const tree = familyTree(
      [
        line({ position_item_id: 1, total: "100", breakdown_family: { id: 11, title: "Утеплитель" }, variant_id: 101 }),
        line({ position_item_id: 2, total: "200", breakdown_family: { id: 21, title: "Утеплитель" }, variant_id: 201 }),
      ],
      REASON
    );
    expect(tree.map((f) => f.id)).toEqual([21, 11]);
    expect(tree.map((f) => f.title)).toEqual(["Утеплитель", "Утеплитель"]);
  });

  it("подпись узла — breakdown_family.title, а не поле family; строка без варианта — в своей семье, вариант id null", () => {
    const tree = familyTree(
      [
        line({ position_item_id: 1, total: "300", breakdown_family: { id: 11, title: "Семья 11" }, family: "Семья 12", variant_id: 101 }),
        line({ position_item_id: 2, total: "50", breakdown_family: { id: 11, title: "Семья 11" }, family: "Иная", variant_id: 101 }),
        line({ position_item_id: 3, total: "70", breakdown_family: { id: 11, title: "Семья 11" }, variant_id: null }),
        line({ position_item_id: 4, total: "10", breakdown_family: null, variant_id: null }),
      ],
      REASON
    );
    expect(tree).toHaveLength(2);
    const [f11, none] = tree;
    expect(f11.id).toBe(11);
    expect(f11.title).toBe("Семья 11");
    expect(f11.lines).toBe(3);
    expect(f11.amount).toEqual(pair("420"));
    expect(f11.variants.map((v) => v.id)).toEqual([101, null]);
    expect(f11.variants[1].labelParts).toBeNull();
    expect(f11.variants[1].fallbackLabel).toBeNull();
    expect(none.id).toBeNull();
    expect(none.title).toBeNull();
    expect(none.variants[0].id).toBeNull();
  });

  it("порядок: по убыванию суммы, при равных — по подписи, затем по ключу", () => {
    const fam = (id: number, title: string) => ({ id, title });
    const tree = familyTree(
      [
        line({ position_item_id: 1, total: "100", breakdown_family: fam(3, "Б") }),
        line({ position_item_id: 2, total: "100", breakdown_family: fam(2, "Б") }),
        // Ключ «А» больше ключей «Б»: порядок по подписи не совпадает с порядком по ключу.
        line({ position_item_id: 3, total: "100", breakdown_family: fam(7, "А") }),
        line({ position_item_id: 4, total: "500", breakdown_family: fam(9, "Я") }),
      ],
      REASON
    );
    expect(tree.map((f) => f.id)).toEqual([9, 7, 2, 3]);
  });

  it("порядок вариантов: по убыванию суммы, при равных — по подписи, затем по ключу", () => {
    const fam = { id: 1, title: "С" };
    const row = (id: number, variant: number, total: string, label: string) =>
      line({ position_item_id: id, total, breakdown_family: fam, variant_id: variant, params: [], variant_label: label });
    const tree = familyTree(
      [row(1, 30, "10", "Альфа"), row(2, 20, "50", "Вега"), row(3, 10, "50", "Вега"), row(4, 40, "50", "Бета")],
      REASON
    );
    expect(tree[0].variants.map((v) => v.id)).toEqual([40, 10, 20, 30]);
  });

  it("подпись варианта — главные параметры самой дорогой строки; без главных — variant_label", () => {
    const mainA = ourPriceParamFixture({ parameter_id: 1, name: "Тип", role: "main", value: "минвата" });
    const mainB = ourPriceParamFixture({ parameter_id: 2, name: "Толщина", role: "main", value: "50 мм", source: "stale" });
    const minor = ourPriceParamFixture({ parameter_id: 3, name: "Цвет", role: "secondary", value: "серый" });
    const tree = familyTree(
      [
        line({ position_item_id: 1, total: "10", breakdown_family: { id: 1, title: "С" }, variant_id: 5, params: [minor], variant_label: "дешёвая" }),
        line({ position_item_id: 2, total: "90", breakdown_family: { id: 1, title: "С" }, variant_id: 5, params: [mainA, mainB, minor], variant_label: "дорогая", context_id: 777 }),
        line({ position_item_id: 3, total: "5", breakdown_family: { id: 1, title: "С" }, variant_id: 6, params: [minor], variant_label: "Вариант 6", context_id: 888 }),
      ],
      REASON
    );
    const [v5, v6] = tree[0].variants;
    expect(v5.labelParts).toEqual([
      { name: "Тип", text: "минвата", warn: false },
      { name: "Толщина", text: "50 мм — прежнее", warn: true },
    ]);
    expect(v5.fallbackLabel).toBeNull();
    expect(v5.contextId).toBe(777);
    expect(v5.rows.map((r) => r.position_item_id)).toEqual([2, 1]);
    expect(v6.labelParts).toBeNull();
    expect(v6.fallbackLabel).toBe("Вариант 6");
    expect(v6.contextId).toBe(888);
  });

  it("строки с другой причиной отбрасываются", () => {
    const tree = familyTree(
      [line({ total: "10", no_history_reason: "composite", breakdown_family: { id: 1, title: "С" } })],
      REASON
    );
    expect(tree).toEqual([]);
  });
});

describe("строки без суммы (Review Focus 3)", () => {
  it("в узле — ноль, в конце варианта; порядок не ломается", () => {
    const fam = { id: 1, title: "С" };
    const tree = familyTree(
      [
        line({ position_item_id: 1, total: null, breakdown_family: fam, variant_id: 5 }),
        line({ position_item_id: 2, total: "40", breakdown_family: fam, variant_id: 5 }),
        line({ position_item_id: 3, total: "0", breakdown_family: fam, variant_id: 5 }),
        line({ position_item_id: 4, total: null, breakdown_family: { id: 2, title: "Пустая" }, variant_id: 6 }),
      ],
      "no_history:no_params"
    );
    expect(tree.map((f) => f.id)).toEqual([1, 2]);
    expect(tree[0].amount.net).toBe("40");
    expect(tree[1].amount).toEqual(pair("0", "0"));
    expect(tree[0].variants[0].rows.map((r) => r.position_item_id)).toEqual([2, 3, 1]);
  });
});

describe("порядок корзин без ключа при равных суммах", () => {
  it("семья null сортируется по «семья не назначена», а не по пустой строке", () => {
    const tree = familyTree(
      [
        line({ position_item_id: 1, total: "10", breakdown_family: { id: 1, title: "Яя" }, variant_id: 5 }),
        line({ position_item_id: 2, total: "10", breakdown_family: null, variant_id: null }),
        line({ position_item_id: 3, total: "10", breakdown_family: { id: 2, title: "Аа" }, variant_id: 6 }),
      ],
      "no_history:no_params"
    );
    expect(tree.map((f) => f.id)).toEqual([2, null, 1]);
  });

  it("вариант null сортируется по «вариант не определён»", () => {
    const fam = { id: 1, title: "С" };
    const tree = familyTree(
      [
        line({ position_item_id: 1, total: "10", breakdown_family: fam, variant_id: 5, variant_label: "Яя", params: [] }),
        line({ position_item_id: 2, total: "10", breakdown_family: fam, variant_id: null, params: [] }),
        line({ position_item_id: 3, total: "10", breakdown_family: fam, variant_id: 6, variant_label: "Аа", params: [] }),
      ],
      "no_history:no_params"
    );
    expect(tree[0].variants.map((v) => v.id)).toEqual([6, null, 5]);
  });
});

describe("rowNeedsParams", () => {
  const mainOf = (value: string, source: "name" | "stale" | "path_conflict" = "name") =>
    ourPriceParamFixture({ parameter_id: 1, name: "Тип", role: "main", value, source });

  function variantOf(top: OurPriceLine) {
    const node = familyTree(
      [top],
      "no_history:no_params"
    )[0]?.variants[0];
    if (node === undefined) throw new Error("нет варианта");
    return node;
  }

  it("прежнее значение или конфликт при иной подписи — true; совпадающая строка — false", () => {
    const fam = { id: 1, title: "С" };
    const top = line({ position_item_id: 1, total: "100", breakdown_family: fam, variant_id: 5, params: [mainOf("минвата")] });
    const variant = variantOf(top);
    const same = line({ position_item_id: 2, total: "1", breakdown_family: fam, variant_id: 5, params: [mainOf("минвата")] });
    const stale = line({ position_item_id: 3, total: "1", breakdown_family: fam, variant_id: 5, params: [mainOf("пенопласт", "stale")] });
    const conflict = line({ position_item_id: 4, total: "1", breakdown_family: fam, variant_id: 5, params: [mainOf("", "path_conflict")] });
    expect(rowNeedsParams(same, variant)).toBe(false);
    expect(rowNeedsParams(stale, variant)).toBe(true);
    expect(rowNeedsParams(conflict, variant)).toBe(true);
    expect(rowNeedsParams(top, variant)).toBe(false);
  });

  it("у варианта без подписи по параметрам (id null, fallback) ячейка не нужна", () => {
    const row = line({ position_item_id: 1, total: "5", breakdown_family: null, variant_id: null, params: [mainOf("а", "stale")] });
    expect(rowNeedsParams(row, variantOf(row))).toBe(false);
  });
});

describe("flatLines", () => {
  it("по убыванию kp.total.net, при равных — порядок входа; чужая причина отбрасывается; без суммы — в конце", () => {
    const rows = [
      // Равные суммы («10» и «10.00») идут во входе против порядка id: проверяется именно порядок входа.
      line({ position_item_id: 3, state: "no_price", no_history_reason: null, total: "10" }),
      line({ position_item_id: 2, state: "no_price", no_history_reason: null, total: "30" }),
      line({ position_item_id: 1, state: "no_price", no_history_reason: null, total: "10.00" }),
      line({ position_item_id: 4, state: "no_price", no_history_reason: null, total: null }),
      line({ position_item_id: 5, state: "lump_sum", no_history_reason: null, total: "999" }),
      line({ position_item_id: 6, state: "no_price", no_history_reason: null, total: "-5" }),
      line({ position_item_id: 7, state: "no_price", no_history_reason: null, total: "9.99" }),
    ];
    expect(flatLines(rows, "no_price").map((r) => r.position_item_id)).toEqual([2, 3, 1, 7, 6, 4]);
  });
});

describe("строки сравнённых разделов в разборе", () => {
  const family = { id: 1, title: "Семья 1" };
  const inSection = (id: number, compared: boolean) =>
    ourPriceLineFixture({
      position_item_id: id,
      state: "no_price",
      breakdown_family: family,
      section: { kind_id: 1, compared },
    });

  it("причины не имеют и в список и дерево причины не входят", () => {
    const lines = [inSection(1, true), inSection(2, false)];
    expect(lineReasonKey(lines[0])).toBeNull();
    expect(flatLines(lines, "no_price").map((l) => l.position_item_id)).toEqual([2]);
    expect(familyTree(lines, "no_price")[0].lines).toBe(1);
  });

  it("части полосы вместе с суммой разделов в «сравнено» дают сумму КП", () => {
    // 700 — строки и разделы в «сравнено», 200 — не с чем, 100 — разные единицы.
    const found = totals({
      comparable: "700.00",
      unitMismatch: "100.00",
      states: { no_price: { lines: 1, amount: pair("200.00") } },
      kp: "1000.00",
    });
    const parts = stripParts(found, breakdownGroups(found));
    expect(parts.reduce((sum, part) => sum + Number(part.amount.net), 0)).toBe(1000);
    expect(parts.find((part) => part.key === "compared")?.amount.net).toBe("700.00");
  });
});

describe("not_by_area", () => {
  it("в группе «нет аналога» со своим текстом; группы вместе дают «Не с чем сравнить»", () => {
    const totals = sectionTotalsFixture({
      not_comparable: {
        total: pair("170"),
        by_state: {
          not_by_area: { lines: 2, amount: pair("20") },
          no_history: { lines: 1, amount: pair("100"), by_reason: { no_family: { lines: 1, amount: pair("100") } } },
          no_price: { lines: 1, amount: pair("50") },
        },
      },
    });
    const groups = breakdownGroups(totals);
    const none = group(groups, "no_analog");
    expect(none.reasons.map((r) => r.key)).toEqual(["no_history:no_family", "not_by_area"]);
    expect(none.amount.net).toBe("120");
    expect(group(groups, "contractor").amount.net).toBe("50");
    expect(groups.map((g) => g.amount.net).reduce((a, b) => String(Number(a) + Number(b)))).toBe("170");
    expect(LINE_STATE_LABEL.not_by_area).toBe("комплект: в нулевом цикле цена на м² здания не сравнивается");
  });
});
