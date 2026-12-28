// Классы целиком: Tailwind не видит имя, собранное из частей.
const BG = ["bg-kp-1", "bg-kp-2", "bg-kp-3", "bg-kp-4", "bg-kp-5", "bg-kp-6", "bg-kp-7"];
const BORDER = [
  "border-kp-1",
  "border-kp-2",
  "border-kp-3",
  "border-kp-4",
  "border-kp-5",
  "border-kp-6",
  "border-kp-7",
];

const STROKE = [
  "stroke-kp-1",
  "stroke-kp-2",
  "stroke-kp-3",
  "stroke-kp-4",
  "stroke-kp-5",
  "stroke-kp-6",
  "stroke-kp-7",
];
const FILL = ["fill-kp-1", "fill-kp-2", "fill-kp-3", "fill-kp-4", "fill-kp-5", "fill-kp-6", "fill-kp-7"];

/** Цветов семь, участников может быть больше: восьмой берёт цвет первого, номер остаётся своим. */
function colorIndex(no: number): number {
  return (no - 1) % BG.length;
}

export function participantBgClass(no: number): string {
  return BG[colorIndex(no)];
}

export function participantBorderClass(no: number): string {
  return BORDER[colorIndex(no)];
}

export function participantStrokeClass(no: number): string {
  return STROKE[colorIndex(no)];
}

export function participantFillClass(no: number): string {
  return FILL[colorIndex(no)];
}
