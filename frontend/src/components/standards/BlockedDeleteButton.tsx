import { useId } from "react";
import { Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/**
 * «Удалить» у используемой записи справочника: кнопка недоступна, причина — во
 * всплывающей подсказке и в скрытом тексте. Недоступность — `aria-disabled`, а не
 * `disabled`: у нативно отключённой кнопки нет наведения, и подсказка не показалась бы;
 * до `TooltipContent` клавиатура и скринридер не добираются, поэтому причина ещё и в
 * `aria-describedby`.
 */
export function BlockedDeleteButton({ label, reason }: { label: string; reason: string }) {
  const reasonId = useId();
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={label}
              aria-disabled="true"
              aria-describedby={reasonId}
              className="opacity-50"
              onClick={(event) => event.preventDefault()}
            >
              <Trash2 className="size-4" />
            </Button>
          }
        />
        <TooltipContent>{reason}</TooltipContent>
      </Tooltip>
      <span id={reasonId} className="sr-only">
        {reason}
      </span>
    </>
  );
}
