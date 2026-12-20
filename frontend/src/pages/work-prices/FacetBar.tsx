import { useState } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { WorkPriceFacet, WorkPriceFacetValue } from "@/types/domain";

import { facetToken, nameOf, parseFacetSelection, valueText } from "./facetModel";
import { count } from "./workPriceFormat";
import { FACET_ALL, FACET_LESS, FACET_CONFLICT, FACET_CONFLICT_HINT, FACET_NONE } from "./workPricesCopy";

/** Чип фасета по макету `.chip`: рамка, круглый, нажатый — цвет основного действия. */
const CHIP =
  "h-[26px] cursor-pointer gap-[5px] rounded-full border-border-subtle bg-surface px-2.5 text-xs font-normal text-fg " +
  "hover:border-border-strong hover:bg-surface dark:bg-surface dark:hover:bg-surface " +
  "aria-pressed:border-action aria-pressed:bg-action aria-pressed:text-action-text dark:aria-pressed:bg-action";
const MAX_SHOWN = 14;

function formatSelection(selection: Map<number, Set<string>>, order: number[]): string | null {
  const tokens = order.flatMap((parameter) => [...(selection.get(parameter) ?? [])]);
  return tokens.length === 0 ? null : tokens.join(",");
}

const NUMERIC = /^[\d.,]+$/;

/** Значения по макету: по убыванию числа строк, а если все числа — по возрастанию числа; «не уточнено» выводится отдельно. */
function ordered(values: WorkPriceFacetValue[]): WorkPriceFacetValue[] {
  const known = values
    .filter((v) => v.key !== "none" && v.key !== "conflict")
    .sort((a, b) => b.lines - a.lines || (a.text ?? "").localeCompare(b.text ?? "", "ru", { numeric: true }));
  if (known.length > 0 && known.every((v) => v.text !== null && NUMERIC.test(v.text))) {
    known.sort((a, b) => parseFloat((a.text as string).replace(",", ".")) - parseFloat((b.text as string).replace(",", ".")));
  }
  return known;
}

/**
 * Фасеты по главным параметрам семьи (дизайн §6.4): значения с числом строк, «не уточнено» — отдельным
 * значением, конфликт — не выбирается. Внутри параметра выбор — ИЛИ, между параметрами — И; выбор пишется в
 * адрес (`values`) и пересчитывает плиту, облако и обе вкладки. Счётчики приходят с сервера (без фильтра по
 * самому параметру).
 */
export function FacetBar({
  facets,
  values,
  onChange,
}: {
  facets: WorkPriceFacet[];
  /** Выбор из адреса (`values`); `null` — нет. */
  values: string | null;
  onChange: (values: string | null) => void;
}) {
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  const selection = parseFacetSelection(values);
  const order = facets.map((f) => f.parameter_id);
  const rows = facets.filter((f) => f.values.length > 0);
  if (rows.length === 0) return null;

  function toggle(parameterId: number, token: string) {
    const next = new Map([...selection].map(([k, v]) => [k, new Set(v)]));
    const set = next.get(parameterId) ?? new Set<string>();
    if (set.has(token)) set.delete(token);
    else set.add(token);
    if (set.size === 0) next.delete(parameterId);
    else next.set(parameterId, set);
    onChange(formatSelection(next, order));
  }
  function clear(parameterId: number) {
    const next = new Map(selection);
    next.delete(parameterId);
    onChange(formatSelection(next, order));
  }

  return (
    <div data-testid="facet-bar" className="flex flex-col gap-2 border-b border-border-subtle px-6 pt-3.5 pb-3.5">
      {rows.map((facet) => {
        const chosen = selection.get(facet.parameter_id) ?? new Set<string>();
        const known = ordered(facet.values);
        const open = expanded.has(facet.parameter_id);
        // Выбранное значение из свёрнутой части видно всегда.
        const shown = open
          ? known
          : known.filter((v, i) => {
              const token = facetToken(facet.parameter_id, v);
              return i < MAX_SHOWN || (token !== null && chosen.has(token));
            });
        const hidden = known.length - shown.length;
        const none = facet.values.find((v) => v.key === "none");
        const conflict = facet.values.find((v) => v.key === "conflict");
        return (
          <div
            key={facet.parameter_id}
            role="group"
            aria-label={nameOf(facet.name)}
            data-testid="facet-row"
            className="flex flex-wrap items-center gap-1.5 text-xs"
          >
            <span className="w-[150px] flex-none text-fg-secondary">{nameOf(facet.name)}</span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              aria-pressed={chosen.size === 0}
              className={CHIP}
              onClick={() => clear(facet.parameter_id)}
            >
              {FACET_ALL}
            </Button>
            {shown.map((value) => {
              const token = facetToken(facet.parameter_id, value);
              return (
                <Button
                  key={value.key}
                  type="button"
                  variant="outline"
                  size="xs"
                  aria-pressed={token !== null && chosen.has(token)}
                  className={CHIP}
                  onClick={() => token !== null && toggle(facet.parameter_id, token)}
                >
                  {valueText(facet.name, value.text ?? "")}{" "}
                  <span className="font-normal tabular-nums opacity-70">{count(value.lines)}</span>
                </Button>
              );
            })}
            {(hidden > 0 || (open && known.length > MAX_SHOWN)) && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-expanded={open}
                data-testid="facet-more"
                className="h-[26px] px-1.5 text-xs font-normal text-fg-tertiary hover:bg-transparent hover:text-fg"
                onClick={() =>
                  setExpanded((prev) => {
                    const next = new Set(prev);
                    if (!next.delete(facet.parameter_id)) next.add(facet.parameter_id);
                    return next;
                  })
                }
              >
                {open ? FACET_LESS : `ещё ${hidden}`}
              </Button>
            )}
            {none !== undefined && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                aria-pressed={chosen.has(`${facet.parameter_id}:none`)}
                className={cn(CHIP, "border-dashed")}
                onClick={() => toggle(facet.parameter_id, `${facet.parameter_id}:none`)}
              >
                {FACET_NONE} <span className="font-normal tabular-nums opacity-70">{count(none.lines)}</span>
              </Button>
            )}
            {conflict !== undefined && (
              <span title={FACET_CONFLICT_HINT} className="text-fg-tertiary" data-testid="facet-conflict">
                {FACET_CONFLICT} {count(conflict.lines)}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
