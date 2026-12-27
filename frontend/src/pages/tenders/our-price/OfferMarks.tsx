import type { ReactNode } from "react";
import { AlertTriangle, ChevronRight, Clock, Crosshair, ArrowDown, Diamond, Layers } from "lucide-react";
import { Link } from "react-router-dom";

import { cn } from "@/lib/utils";

import { FAMILY_LABEL_TITLE, PARAM_RELEASED_LABEL, paramsMoreLabel, TARGET_MARK_LABEL } from "./ourPriceCopy";

/**
 * Пять форм меток редизайна (дизайн §4.2, макет `badges.css`): положение цены, почему строка не
 * сравнивается, цель, контекст подбора, происхождение цифры; рядом семья и параметры строки. У каждой
 * метки есть текст или значок с подписью: цвет не единственный носитель смысла.
 */

export type ReasonTone = "wait" | "cat" | "con" | "obj" | "none" | "ref";
export type TargetKind = "lowest" | "freshest" | "contractor" | "target" | "pinned";

const TONE_CLASS: Record<ReasonTone, string> = {
  wait: "[--t-soft:var(--info-soft)] [--t-text:var(--info-text)] [--t-border:var(--info-border)]",
  cat: "[--t-soft:var(--warning-soft)] [--t-text:var(--warning-text)] [--t-border:var(--warning-border)]",
  con: "[--t-soft:color-mix(in_srgb,var(--group-contractor)_18%,transparent)] [--t-text:var(--text-secondary)] [--t-border:color-mix(in_srgb,var(--group-contractor)_55%,transparent)]",
  obj: "[--t-soft:var(--object-data-soft)] [--t-text:var(--object-data)] [--t-border:color-mix(in_srgb,var(--object-data)_40%,transparent)]",
  none: "[--t-soft:var(--neutral-soft)] [--t-text:var(--neutral-text)] [--t-border:var(--neutral-border)]",
  ref: "[--t-soft:var(--bg-surface-sunken)] [--t-text:var(--text-secondary)] [--t-border:var(--border-subtle)]",
};

/** Фигурки положения (макет `POS`): полоса вилки и точка цены. */
const POSITION_SHAPE = {
  above: { bar: { x: 1, width: 13 }, cx: 18 },
  inside: { bar: { x: 1, width: 20 }, cx: 11 },
  below: { bar: { x: 8, width: 13 }, cx: 4 },
} as const;

/** Положение цены КП против нашей: знак и цветной текст, без рамки. */
export function PricePosition({ position, label }: { position: "above" | "inside" | "below"; label: string }) {
  const shape = POSITION_SHAPE[position];
  return (
    <span
      data-position={position}
      className={cn(
        "inline-flex items-center gap-1.5 text-xs leading-4 font-medium whitespace-nowrap",
        position === "above" ? "text-delta-up" : position === "below" ? "text-delta-down" : "text-fg-secondary"
      )}
    >
      <svg width="22" height="10" viewBox="0 0 22 10" className="flex-none" aria-hidden="true">
        <rect x={shape.bar.x} y="3" width={shape.bar.width} height="4" rx="2" className="fill-fg-tertiary/40" />
        <circle cx={shape.cx} cy="5" r="3.2" className="fill-current stroke-surface stroke-2" />
      </svg>
      {label}
    </span>
  );
}

/** Почему строка не сравнивается: плашка в тоне группы разбора; со ссылкой — нажимается. */
export function ReasonTag({ tone, icon, text, href }: { tone: ReasonTone; icon: ReactNode; text: string; href?: string }) {
  const body = (
    <>
      <span className="mt-0.5 flex-none [&>svg]:size-3" aria-hidden="true">
        {icon}
      </span>
      <span>{text}</span>
      {href !== undefined && <ChevronRight className="ml-px size-3 flex-none opacity-80 mt-0.5" aria-hidden="true" />}
    </>
  );
  const base = cn(
    "inline-flex max-w-full items-start gap-[5px] rounded-md border border-transparent bg-[var(--t-soft)] py-0.5 pr-2 pl-1.5 text-left text-[11.5px] leading-4 font-medium whitespace-normal text-[var(--t-text)]",
    TONE_CLASS[tone]
  );
  if (href === undefined) return <span className={base}>{body}</span>;
  return (
    <Link
      to={href}
      onClick={(event) => event.stopPropagation()}
      className={cn(base, "cursor-pointer border-[var(--t-border)] no-underline hover:bg-[color-mix(in_srgb,var(--t-soft)_60%,var(--t-border))]")}
    >
      {body}
    </Link>
  );
}

const TARGET_ICON: Record<TargetKind, ReactNode> = {
  lowest: <ArrowDown className="size-3" strokeWidth={2} aria-hidden="true" />,
  freshest: <Clock className="size-3" strokeWidth={2} aria-hidden="true" />,
  contractor: <Diamond className="size-3 fill-current" strokeWidth={2} aria-hidden="true" />,
  target: <Crosshair className="size-3" strokeWidth={2} aria-hidden="true" />,
  pinned: <Crosshair className="size-3" strokeWidth={2} aria-hidden="true" />,
};

const TARGET_CLASS: Record<TargetKind, string> = {
  lowest: "bg-mark-lowest text-mark-on",
  freshest: "bg-mark-freshest text-mark-on",
  contractor: "bg-surface-sunken text-fg-secondary shadow-[inset_0_0_0_1px_var(--border-default)]",
  target: "bg-action text-action-text",
  pinned: "bg-action text-action-text",
};

/** Цель сравнения: заливка цвета стратегии со значком и подписью. */
export function TargetMark({ kind, label }: { kind: TargetKind; label?: string }) {
  return (
    <span
      data-target={kind}
      className={cn(
        "inline-flex items-center gap-[5px] rounded-full py-[3px] pr-[9px] pl-[7px] text-xs leading-4 font-semibold whitespace-nowrap",
        TARGET_CLASS[kind]
      )}
    >
      {TARGET_ICON[kind]}
      {label ?? TARGET_MARK_LABEL[kind]}
    </span>
  );
}

/** С чем сравнили: серый прямоугольный тег; необязательная приставка — тише основного текста. */
export function ContextTag({ text, caption }: { text: string; caption?: string }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded-sm bg-surface-sunken py-px px-1.5 text-left text-[11.5px] leading-4 font-normal text-fg-secondary shadow-[inset_0_0_0_1px_var(--border-subtle)]">
      {caption !== undefined && <span className="whitespace-nowrap text-fg-tertiary">{caption}</span>}
      <span>{text}</span>
    </span>
  );
}

/** Откуда взялась цифра: значок и текст. */
export function SourceMark({ icon, text }: { icon: ReactNode; text: string }) {
  return (
    <span className="inline-flex items-center gap-1 text-[11.5px] leading-4 font-normal text-fg-tertiary">
      <span className="flex-none [&>svg]:size-3" aria-hidden="true">
        {icon}
      </span>
      <span>{text}</span>
    </span>
  );
}

/** Семья каталога: значок слоёв и вес, серым. */
export function FamilyLabel({ name }: { name: string }) {
  return (
    <span title={FAMILY_LABEL_TITLE} className="inline-flex items-center gap-[5px] text-xs font-medium text-fg-secondary">
      <Layers className="size-3 flex-none text-fg-tertiary" aria-hidden="true" />
      <span>{name}</span>
    </span>
  );
}

/** Параметры строки: «название: значение» с тонкой линией слева; отпущенное при подборе — тоном предупреждения. */
export function ParamsList({
  params,
  more,
  inline = false,
}: {
  params: Array<{ name: string; value: string; released: boolean; note?: string }>;
  more?: number;
  inline?: boolean;
}) {
  const Item = inline ? "span" : "div";
  return (
    <div
      className={
        inline
          ? "inline"
          : "mt-1 grid gap-px border-l-2 border-border-default pl-[9px] text-[11.5px] leading-[1.45] text-fg-secondary"
      }
    >
      {params.map((param, index) => (
        <Item key={`${param.name}:${param.value}`} data-testid="params-row">
          {inline && index > 0 && "; "}
          <span className="text-fg-tertiary">{param.name}: </span>
          <span
            data-testid="params-value"
            className={cn(inline && "font-medium", param.released ? "text-warning" : "text-fg")}
            data-released={param.released || undefined}
          >
            {param.value}
          </span>
          {param.note !== undefined && <span className="text-fg-tertiary"> {param.note}</span>}
          {/* Цвет не единственный носитель: без пометки отпущенное значение несёт значок с подписью. */}
          {param.released && param.note === undefined && (
            <AlertTriangle
              role="img"
              aria-label={PARAM_RELEASED_LABEL}
              className="ml-1 inline size-3 align-[-1px] text-warning"
            >
              <title>{PARAM_RELEASED_LABEL}</title>
            </AlertTriangle>
          )}
        </Item>
      ))}
      {more !== undefined && more > 0 && <div className="text-fg-tertiary">{paramsMoreLabel(more)}</div>}
    </div>
  );
}
