import { ChevronRight } from "lucide-react";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { WorkPriceExcluded } from "@/types/domain";

import { count } from "./workPriceFormat";
import { EXCLUDED_HINT, EXCLUDED_REASONS, excludedHead } from "./workPricesCopy";

/**
 * «Не вошли в цены: N строк» под плитой (спека §5, §8.7): число — по семье, без фильтров карточки (фильтры
 * описывают цены, а не потери); раскрытие называет причины словами, самые частые первыми. Нет потерь — блока нет.
 */
export function ExcludedLines({ excluded }: { excluded: WorkPriceExcluded }) {
  if (excluded.total === 0) return null;
  const reasons = Object.entries(excluded.by_reason)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1]);
  return (
    <Collapsible data-testid="excluded-lines" className="rounded-lg border border-border-subtle bg-surface">
      <CollapsibleTrigger className="group/excluded flex w-full cursor-pointer items-center gap-2 px-4 py-2.5 text-left text-[13px] text-fg-secondary hover:text-fg">
        <ChevronRight aria-hidden className="size-3.5 text-fg-tertiary transition-transform group-aria-expanded/excluded:rotate-90" />
        {excludedHead(excluded.total)}
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t border-border-subtle px-4 py-3 text-[13px] text-fg-secondary">
        <p>{EXCLUDED_HINT}</p>
        <ul className="mt-1.5 flex flex-col gap-1">
          {reasons.map(([reason, n]) => (
            <li key={reason} data-testid="excluded-reason" className="flex gap-2">
              <span className="tabular-nums text-fg">{count(n)}</span>
              <span>{EXCLUDED_REASONS[reason] ?? reason}</span>
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}
