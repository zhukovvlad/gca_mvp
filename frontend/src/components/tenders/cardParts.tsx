/** Общие части карточки тендера: точная сумма, изменение, тег, меню с причиной запрета. */
import { useId, type ComponentProps, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatNumberInUnit, type MoneyUnit } from "@/lib/moneyUnit";
import { cn } from "@/lib/utils";
import type { Decimal } from "@/types/domain";

import { exactMoney, TONE_CLASS, type ShownChange, type VatView } from "./biddingModel";

/** Первый столбец таблицы торга: на узком экране остаётся на месте при прокрутке. */
export const FIRST_COLUMN =
  "text-left max-[1000px]:sticky max-[1000px]:left-0 max-[1000px]:z-[2] max-[1000px]:bg-surface max-[700px]:max-w-[170px] max-[700px]:min-w-[150px]";

/** Подсказка с точной суммой: открывается и наведением, и фокусом. */
export function ExactTip({ exact, className, children }: { exact: string; className?: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span tabIndex={0} />} className={cn("rounded-[3px]", className)}>
        {children}
      </TooltipTrigger>
      <TooltipContent>{exact}</TooltipContent>
    </Tooltip>
  );
}

/** Сумма в единице карточки: число и мелкая единица, точная величина — в подсказке. */
export function Sum({ amount, unit, view }: { amount: Decimal; unit: MoneyUnit; view?: VatView }) {
  return (
    <ExactTip exact={exactMoney(amount, view)} className="whitespace-nowrap">
      {formatNumberInUnit(amount, unit)}
      <Unit unit={unit} />
    </ExactTip>
  );
}

export function Unit({ unit }: { unit: MoneyUnit }) {
  return <small className="ml-1 text-xs font-normal whitespace-nowrap text-fg-secondary">{`\u00a0${unit.suffix.replace(" ", "\u00a0")}`}</small>;
}

/** Процент или рубли изменения; цвет дублирует знак, причина замены процента доступна и без наведения. */
export function ChangeValue({ change, plain, className }: { change: ShownChange; plain?: boolean; className?: string }) {
  const tone = !plain && change.tone ? TONE_CLASS[change.tone] : undefined;
  const hint = [change.exact === null ? null : exactMoney(change.exact), change.reason].filter(Boolean).join(". ");
  if (hint === "") return <span className={cn(tone, className)}>{change.text}</span>;
  return (
    <ExactTip exact={hint} className={cn(tone, className)}>
      {change.text}
      <span className="sr-only">. {hint}</span>
    </ExactTip>
  );
}

export function Tag({ tone = "neutral", className, ...props }: ComponentProps<"span"> & { tone?: "neutral" | "warn" | "key" }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-md px-[7px] py-px text-sm font-medium whitespace-nowrap",
        tone === "neutral" && "bg-surface-sunken text-fg-secondary",
        tone === "warn" && "bg-warning-soft text-warning-text",
        tone === "key" && "bg-key text-key-fg",
        className,
      )}
      {...props}
    />
  );
}

export function MenuTrigger({ label, className }: { label: string; className?: string }) {
  return (
    <DropdownMenuTrigger
      render={
        <Button
          type="button"
          variant="ghost"
          aria-label={label}
          title={label}
          className={cn("size-8 rounded-md border-transparent p-0 hover:border-border-default", className)}
        />
      }
    >
      <MoreHorizontal aria-hidden />
    </DropdownMenuTrigger>
  );
}

/** Переключатель из сегментов: одна рамка у группы, между сегментами одна черта. */
export const SEGMENTS_CLASS = "overflow-hidden rounded-md border border-border-default bg-surface";
export const SEGMENT_CLASS =
  "h-[30px] border-r border-border-subtle text-base text-fg-secondary last:border-r-0 group-data-[spacing=0]/toggle-group:rounded-none group-data-[spacing=0]/toggle-group:px-[11px] group-data-horizontal/toggle-group:data-[spacing=0]:first:rounded-l-none group-data-horizontal/toggle-group:data-[spacing=0]:last:rounded-r-none aria-pressed:bg-action aria-pressed:text-action-text dark:aria-pressed:hover:bg-action";

export const MENU_CLASS = "w-[300px] p-1.5 text-left font-normal normal-case";

/** Пункт меню; запрещённый остаётся виден, причина написана под названием. */
export function MenuAction({
  label,
  reason = null,
  danger,
  ...props
}: Omit<ComponentProps<typeof DropdownMenuItem>, "children" | "disabled"> & {
  label: string;
  reason?: string | null;
  danger?: boolean;
}) {
  const id = useId();
  return (
    <DropdownMenuItem
      disabled={reason !== null}
      aria-labelledby={`${id}-label`}
      aria-describedby={reason === null ? undefined : `${id}-reason`}
      variant={danger ? "destructive" : "default"}
      className={cn(
        "block w-full px-2.5 py-[7px] text-base whitespace-normal data-disabled:text-fg-tertiary data-disabled:opacity-100",
        danger && "data-[variant=destructive]:text-delta-up data-[variant=destructive]:focus:text-delta-up",
      )}
      {...props}
      // Недоступный пункт — не ссылка: выключенный элемент меню `href` не теряет сам.
      {...(reason === null ? {} : { render: undefined })}
    >
      <span id={`${id}-label`} className="block">
        {label}
      </span>
      {reason !== null && (
        <small id={`${id}-reason`} className="block text-sm text-fg-tertiary">
          {reason}
        </small>
      )}
    </DropdownMenuItem>
  );
}

export const LOCKED_CLASS =
  "cursor-not-allowed border-dashed bg-transparent text-fg-tertiary hover:bg-transparent hover:text-fg-tertiary dark:hover:bg-transparent";

/**
 * Кнопка шапки. Недоступная — `aria-disabled`, а не `disabled`: она остаётся в порядке Tab, причина видна
 * подсказкой при наведении и фокусе и читается скринридером.
 */
export function HeaderButton({ reason, className, children, onClick, ...props }: ComponentProps<typeof Button> & { reason: string | null }) {
  const id = useId();
  if (reason === null) {
    return (
      <Button className={cn("rounded-md px-3 text-base", className)} onClick={onClick} {...props}>
        {children}
      </Button>
    );
  }
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="outline"
              aria-disabled="true"
              aria-describedby={id}
              className={cn("rounded-md px-3 text-base", LOCKED_CLASS)}
            >
              {children}
            </Button>
          }
        />
        <TooltipContent>{reason}</TooltipContent>
      </Tooltip>
      <span id={id} className="sr-only">
        {reason}
      </span>
    </>
  );
}
