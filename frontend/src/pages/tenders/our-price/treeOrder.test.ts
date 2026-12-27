import { describe, expect, it } from "vitest";

import { ourPriceLineFixture } from "@/test/fixtures";
import type { OurPriceNodeTotals } from "@/types/domain";

import type { OfferTreeNode } from "./offerTreeModel";
import { treeOrder } from "./treeOrder";

describe("порядок строк дерева", () => {
  it("статья без строк, но с деньгами, разделяет строки: порядок стрелок — как в таблице", () => {
    const totals = (lines: number): OurPriceNodeTotals => ({ lines, no_price: 0, kp_total: { net: "1", shown: "1" } });
    const row = (id: number, diff: string): OfferTreeNode => ({
      kind: "line",
      depth: 2,
      line: ourPriceLineFixture({ position_item_id: id, to_lowest: { net: diff, shown: diff } }),
    });
    const category = (id: number, children: OfferTreeNode[]): OfferTreeNode => ({
      kind: "category",
      id,
      depth: 1,
      title: `Статья ${id}`,
      code: null,
      totals: totals(children.length),
      children,
    });
    const nodes = [category(21, [row(1, "100")]), category(22, []), row(2, "900")];
    const order = treeOrder(nodes, { filter: "all", mode: "hide", closed: new Set(), sort: null, vat: "net" });
    expect(order.all).toEqual([1, 2]);
  });
});
