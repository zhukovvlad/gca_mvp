import { ExportBlock, type ExportBlockProps } from "./ExportBlock";
import { useLineDrafts } from "./useLineDrafts";

/** Блок вместе с хранилищем черновиков, как его держит панель. */
export function ExportBlockWithDrafts(props: Omit<ExportBlockProps, "drafts">) {
  const drafts = useLineDrafts(props.tenderId, props.roundId, props.offerId, props.line.position_item_id);
  return <ExportBlock {...props} drafts={drafts} />;
}
