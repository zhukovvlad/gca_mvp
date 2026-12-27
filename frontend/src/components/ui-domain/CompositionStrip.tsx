import { cn } from "@/lib/utils";

import { compositionToneClass, type CompositionTone } from "./compositionTones";

export interface CompositionPart {
  key: string;
  /** Доля в процентах суммы КП: только ширина, деньги сюда не приходят. */
  share: number;
  tone: CompositionTone;
  label: string;
  /** Без действия — отрезок только подписан. */
  clickable?: boolean;
}

export interface CompositionStripProps {
  parts: CompositionPart[];
  selected: string | null;
  onSelect: (key: string) => void;
}

/** Полоса долей суммы КП. Ширина — вес во flex: нулевая часть отрезка и остановки Tab не получает. */
export function CompositionStrip({ parts, selected, onSelect }: CompositionStripProps) {
  return (
    <div data-testid="strip-bar" role="group" aria-label={parts.map((part) => part.label).join(", ")} className="flex h-3 gap-0.5">
      {parts.map((part) => {
        const share = Number.isFinite(part.share) && part.share > 0 ? part.share : 0;
        const shared = {
          "data-testid": `seg-${part.key}`,
          title: part.label,
          style: { flex: `${share} 1 0px` },
          className: cn(
            "block h-3 min-w-0 rounded-[2px]",
            share > 0 && "min-w-1",
            compositionToneClass(part.tone),
            selected === part.key && "outline-2 outline-offset-1 outline-fg"
          ),
        };
        return part.clickable === true ? (
          <button
            key={part.key}
            type="button"
            {...shared}
            aria-label={part.label}
            aria-pressed={selected === part.key}
            tabIndex={share > 0 ? undefined : -1}
            onClick={() => onSelect(part.key)}
            className={cn(shared.className, "cursor-pointer hover:brightness-[1.15]")}
          />
        ) : (
          <span key={part.key} {...shared} />
        );
      })}
    </div>
  );
}
