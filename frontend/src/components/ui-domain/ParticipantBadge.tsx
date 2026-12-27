import { cn } from "@/lib/utils";

import { participantBgClass, participantBorderClass } from "./participantColors";

export interface ParticipantBadgeProps {
  no: number;
  /** `ring` — кольцо на линии: тот же цвет обводкой, номер внутри. */
  as?: "dot" | "ring";
  className?: string;
  title?: string;
  style?: React.CSSProperties;
}

export function ParticipantBadge({ no, as = "dot", className, title, style }: ParticipantBadgeProps) {
  return (
    <span
      data-testid="participant-badge"
      data-as={as}
      title={title}
      style={style}
      className={cn(
        "inline-grid flex-none place-items-center rounded-full font-semibold leading-none",
        as === "dot"
          ? cn("size-6 text-sm text-kp-on", participantBgClass(no))
          : cn("size-[26px] border-[5px] bg-surface text-2xs text-fg", participantBorderClass(no)),
        className
      )}
    >
      {no}
    </span>
  );
}
