import { cn } from "@/lib/utils";

import { participantBgClass, participantBorderClass } from "./participantColors";
import { placeSign, placeText, type StagePlace } from "./stagePlace";

interface CommonProps {
  /** Порядок участника в тендере: задаёт цвет, один на всех экранах. */
  no: number;
  className?: string;
  title?: string;
  style?: React.CSSProperties;
}

/** `dot` — кружок с местом по цене на этапе; `ring` — кольцо КП на шкале наших договоров, без знака. */
export type ParticipantBadgeProps =
  | (CommonProps & { as?: "dot"; place: StagePlace })
  | (CommonProps & { as: "ring"; place?: undefined });

export function ParticipantBadge({ no, as = "dot", place, className, title, style }: ParticipantBadgeProps) {
  return (
    <span
      data-testid="participant-badge"
      data-as={as}
      title={title ?? (place && placeText(place))}
      style={style}
      className={cn(
        "inline-grid flex-none place-items-center rounded-full font-semibold leading-none",
        as === "dot"
          ? cn("size-6 text-sm text-kp-on", participantBgClass(no))
          : cn("size-[26px] border-[5px] bg-surface", participantBorderClass(no)),
        className
      )}
    >
      {place && (
        <>
          <span aria-hidden>{placeSign(place)}</span>
          <span className="sr-only">{placeText(place)}. </span>
        </>
      )}
    </span>
  );
}
