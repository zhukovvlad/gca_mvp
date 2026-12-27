import { compareDecimalStrings } from "@/lib/decimal";
import { cn } from "@/lib/utils";

export interface DiffTrackProps {
  pct: string;
  /** Подпись для чтения с экрана; точное число стоит рядом текстом. */
  text: string;
}

/** Наша цена — точка на 30 % ширины; дальше этого отклонения кольцо стоит у края со стрелкой. */
const FAR_PCT = 105;
const OUR_AT = 30;
const PER_PCT = 0.59;
const FAR_AT = 92;
const MIN_AT = 3;

export function DiffTrack({ pct, text }: DiffTrackProps) {
  const sign = compareDecimalStrings(pct, "0") ?? 0;
  const value = Number(pct);
  const far = value > FAR_PCT;
  const x = far ? FAR_AT : Math.max(MIN_AT, OUR_AT + (Number.isFinite(value) ? value : 0) * PER_PCT);
  const bar = sign > 0 ? "bg-delta-up-bar" : sign < 0 ? "bg-delta-down-bar" : "bg-our";
  const ring = sign > 0 ? "border-delta-up-bar" : sign < 0 ? "border-delta-down-bar" : "border-our";
  return (
    <div
      role="img"
      aria-label={text}
      data-far={far ? "true" : undefined}
      className="relative h-[18px] min-w-[120px] max-[1340px]:min-w-24"
    >
      <span className="absolute inset-x-0 top-2 h-0.5 bg-line-track" />
      <span
        data-part="segment"
        className={cn("absolute top-[7px] h-1", bar)}
        style={{ left: `${Math.min(OUR_AT, x)}%`, width: `${Math.abs(x - OUR_AT)}%` }}
      />
      <span
        className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-our bg-surface"
        style={{ left: `${OUR_AT}%` }}
      />
      <span
        data-part="ring"
        className={cn("absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-4 bg-surface", ring)}
        style={{ left: far ? "calc(100% - 16px)" : `${x}%` }}
      />
      {far && (
        <span
          data-part="arrow"
          className={cn("absolute top-1 right-0 h-2.5 w-1.5 [clip-path:polygon(0_0,100%_50%,0_100%)]", bar)}
        />
      )}
    </div>
  );
}
