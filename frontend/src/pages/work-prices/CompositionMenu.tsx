import { MoreHorizontal } from "lucide-react";
import { useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { WorkPriceFamilyHead } from "@/types/domain";

import { ExcludeContextDialog } from "./ExcludeContextDialog";
import { MoveToFamilyDialog } from "./MoveToFamilyDialog";
import { MoveToNewFamilyDialog } from "./MoveToNewFamilyDialog";
import type { SessionChanges } from "./sessionState";
import { MENU_CREATE, MENU_EXCLUDE, MENU_EXCLUDE_HINT, MENU_LABEL, MENU_MOVE } from "./workPricesCopy";

type DialogKind = "move" | "create" | "exclude";

const ITEM = "cursor-pointer px-2 py-1.5 text-[13px] focus:bg-surface-hover focus:text-fg";
const ITEM_DANGER = "text-danger-text focus:text-danger-text dark:text-danger dark:focus:text-danger";

/**
 * Меню «⋯» контекста (дизайн §6.4): перенос в другую или новую семью, исключение. Только у администратора:
 * вызывающий рисует меню при `family.can_edit`. Клики внутри меню и окон не доходят до строки контекста
 * (React-события идут через портал вверх по дереву), иначе каждое нажатие раскрывало бы контекст.
 */
export function CompositionMenu({
  contextId,
  contextTitle,
  family,
  session,
}: {
  contextId: number;
  contextTitle: string;
  family: WorkPriceFamilyHead;
  session: SessionChanges;
}) {
  const [dialog, setDialog] = useState<DialogKind | null>(null);
  const [typed, setTyped] = useState("");
  const [presetFamily, setPresetFamily] = useState<number | null>(null);
  const close = (open: boolean) => {
    if (!open) setDialog(null);
  };
  const shared = { contextId, contextTitle, family, session };
  return (
    <span data-testid="composition-menu" onClick={(event) => event.stopPropagation()}>
      <DropdownMenu>
        <DropdownMenuTrigger
          type="button"
          aria-label={MENU_LABEL}
          className="inline-flex h-[26px] w-7 cursor-pointer items-center justify-center rounded-md border border-transparent text-fg-secondary hover:border-border-default hover:bg-surface hover:text-fg data-popup-open:border-border-default data-popup-open:bg-surface data-popup-open:text-fg"
        >
          <MoreHorizontal aria-hidden className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          sideOffset={6}
          className="w-[270px] max-w-[270px] rounded-lg border border-border-default bg-surface p-1.5 text-fg shadow-[var(--shadow-popover)] ring-0"
        >
          <DropdownMenuItem
            className={ITEM}
            onClick={() => {
              setPresetFamily(null);
              setDialog("move");
            }}
          >
            {MENU_MOVE}
          </DropdownMenuItem>
          <DropdownMenuItem
            className={ITEM}
            onClick={() => {
              setTyped("");
              setDialog("create");
            }}
          >
            {MENU_CREATE}
          </DropdownMenuItem>
          <DropdownMenuSeparator className="my-1 bg-border-subtle" />
          <DropdownMenuItem
            className={`${ITEM} ${ITEM_DANGER}`}
            onClick={() => setDialog("exclude")}
          >
            {MENU_EXCLUDE}
          </DropdownMenuItem>
          <div className="px-2 py-1.5 text-xs leading-[1.4] text-fg-tertiary">{MENU_EXCLUDE_HINT}</div>
        </DropdownMenuContent>
      </DropdownMenu>
      <MoveToFamilyDialog
        {...shared}
        open={dialog === "move"}
        onOpenChange={close}
        initialFamilyId={presetFamily}
        onCreateRequest={(query) => {
          setTyped(query);
          setDialog("create");
        }}
      />
      <MoveToNewFamilyDialog
        {...shared}
        open={dialog === "create"}
        onOpenChange={close}
        initialTitle={typed}
        onMoveToExisting={(familyId) => {
          setPresetFamily(familyId);
          setDialog("move");
        }}
      />
      <ExcludeContextDialog {...shared} open={dialog === "exclude"} onOpenChange={close} />
    </span>
  );
}
