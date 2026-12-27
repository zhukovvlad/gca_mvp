import { useSyncExternalStore } from "react";

const PANEL_ASIDE_QUERY = "(min-width: 1280px)";

function subscribeWidth(onChange: () => void) {
  const media = window.matchMedia(PANEL_ASIDE_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

/** Стоит ли панель колонкой при нынешней ширине окна. */
export function usePanelAside(): boolean {
  return useSyncExternalStore(subscribeWidth, () => window.matchMedia(PANEL_ASIDE_QUERY).matches);
}
