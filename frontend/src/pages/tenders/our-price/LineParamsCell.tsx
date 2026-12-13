import { useState } from "react";

import { Button } from "@/components/ui/button";
import type { LineParam, ParamsBasis } from "@/types/domain";

import { FamilyLabel, ParamsList } from "./OfferMarks";
import { PARAMS_COPY, paramText, paramWarn, tableNote } from "./paramsCopy";

/** Сколько параметров видно до «подробнее» (спека параметров варианта §2.7). */
const VISIBLE_PARAMS = 3;

export interface LineParamsCellProps {
  family: string | null;
  params: LineParam[];
  basis: ParamsBasis | null;
}

/**
 * Семья отдельной строкой и под ней параметры строки КП «название: значение» столбиком
 * в порядке схемы (спека параметров варианта §2.7). Первые три видны сразу, остальные - под
 * «подробнее»; раскрытие у каждой строки своё.
 */
export function LineParamsCell({ family, params, basis }: LineParamsCellProps) {
  const [expanded, setExpanded] = useState(false);
  if (family === null && params.length === 0) return null;

  const hidden = Math.max(0, params.length - VISIBLE_PARAMS);
  const shown = expanded ? params : params.slice(0, VISIBLE_PARAMS);

  return (
    <div className="mt-1 text-[11.5px] leading-[1.45] text-fg-secondary">
      {family !== null && (
        <span data-testid="params-family" className="block">
          <FamilyLabel name={family} />
        </span>
      )}
      {shown.length > 0 && (
        <ParamsList
          params={shown.map((param) => ({
            name: param.name,
            value: paramText(param),
            released: paramWarn(param),
            note: tableNote(param, basis) ?? undefined,
          }))}
        />
      )}
      {hidden > 0 && (
        <Button
          type="button"
          variant="link"
          size="xs"
          className="mt-[3px] h-auto px-0 text-[11.5px] text-accent-text dark:text-accent"
          onClick={(event) => {
            event.stopPropagation();
            setExpanded((value) => !value);
          }}
        >
          {expanded ? PARAMS_COPY.collapse : PARAMS_COPY.more(hidden)}
        </Button>
      )}
    </div>
  );
}
