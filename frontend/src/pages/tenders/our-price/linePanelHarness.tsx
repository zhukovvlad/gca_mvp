import { LinePanel, type LinePanelProps } from "./LinePanel";
import { useLineDrafts } from "./useLineDrafts";

export type HarnessProps = Omit<LinePanelProps, "drafts">;

/** Панель строки с черновиками, как их держит страница: для тестов панели без самой страницы. */
export function LineSheet(props: HarnessProps) {
  const drafts = useLineDrafts(props.tenderId, props.roundId, props.offerId, props.positionItemId);
  return <LinePanel {...props} drafts={drafts} />;
}
