export type CompositionTone =
  | "our"
  | "group-catalog"
  | "group-contractor"
  | "group-outside"
  | "catalog-wait"
  | "object-data"
  | "muted"
  | "hatch";

// Классы целиком: Tailwind не видит имя, собранное из частей.
const TONE_CLASS: Record<CompositionTone, string> = {
  our: "bg-our",
  "group-catalog": "bg-group-catalog",
  "group-contractor": "bg-group-contractor",
  "group-outside": "bg-group-outside",
  "catalog-wait": "bg-catalog-wait",
  "object-data": "bg-object-data",
  muted: "bg-neutral-dot",
  hatch:
    "bg-surface-sunken bg-[repeating-linear-gradient(-45deg,var(--group-outside)_0_4px,transparent_4px_8px)]",
};

export function compositionToneClass(tone: CompositionTone): string {
  return TONE_CLASS[tone];
}
