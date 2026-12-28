/** Место участника по цене на одном этапе: знак в кружке и его текст словами. */
export interface StagePlace {
  stageNo: number;
  /** Сколько КП этапа получили место. */
  ranked: number;
  /** Место с сервера; `null` — КП нет или ставка НДС неизвестна. */
  rank: number | null;
  /** На этапе есть КП со сметой. */
  hasOffer: boolean;
}

export function placeSign({ rank, hasOffer }: StagePlace): string {
  if (rank !== null) return String(rank);
  return hasOffer ? "?" : "–";
}

export function placeText({ rank, hasOffer, ranked, stageNo }: StagePlace): string {
  if (rank !== null) return `${rank}-е место по цене из ${ranked} на этапе ${stageNo}`;
  return hasOffer ? "Место не определить: ставка НДС неизвестна" : `Нет КП на этапе ${stageNo}`;
}
