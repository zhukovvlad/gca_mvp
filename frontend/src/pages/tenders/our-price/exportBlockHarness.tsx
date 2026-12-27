import { ExportBlock, type ExportBlockProps } from "./ExportBlock";
import { useLineDrafts } from "./useLineDrafts";

/** Блок вместе с хранилищем черновиков, как его держит панель. */
export function ExportBlockWithDrafts({
  readAt = Number.POSITIVE_INFINITY,
  ...props
}: Omit<ExportBlockProps, "drafts" | "readAt"> & { readAt?: number }) {
  const drafts = useLineDrafts(props.tenderId, props.roundId, props.offerId, props.line.position_item_id);
  return <ExportBlock {...props} readAt={readAt} drafts={drafts} />;
}
