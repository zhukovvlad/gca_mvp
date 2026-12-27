import { useIsMutating } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { Download, Loader2 } from "lucide-react";
import { Link, useParams } from "react-router-dom";

import { Breadcrumbs } from "@/components/ui-domain/Breadcrumbs";
import { EmptyState } from "@/components/ui-domain/EmptyState";
import { Skeleton } from "@/components/ui-domain/Skeleton";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { useCurrentUser } from "@/hooks/useAuth";
import {
  apiErrorDetail,
  kpDecisionMutationKey,
  useKpFileExport,
  useKpFilePreview,
} from "@/services/queries";

import { InflationRefusalSection } from "./InflationRefusalSection";
import { KpFileTable } from "./KpFileTable";
import {
  BACK_LABEL,
  BREADCRUMB_TENDERS,
  KP_FILE_DOWNLOAD_LABEL,
  KP_FILE_ERROR_TITLE,
  KP_FILE_TITLE,
  kpFileCrumbStage,
  kpFileErrorLabel,
  kpFileInProgressNote,
  kpFileSubtitle,
  kpFileVatPill,
  HINT_FILE_ALWAYS_OWN,
  NO_INFLATION_CAPTION,
  PRICES_CAPTION_FILE,
  RECALC_LABEL,
} from "./ourPriceCopy";
import {
  inflationRefusalCode,
  useKeptData,
  useTenderPriceSeries,
  useTenderPriceUrl,
  withNominalFallback,
} from "./ourPriceScreen";
import { PriceControls } from "./PriceControls";
import { RecalcOverlay } from "./RecalcOverlay";
import { SentFilesList } from "./SentFilesList";

/**
 * Страница файла подрядчику (спека 4б §2.9, §2.14): предпросмотр того, что ляжет в книгу,
 * кнопка «Скачать xlsx» и список уже отправленных файлов. Положение блока - в адресе, как у
 * разбора (спека tender-controls §3.1): ряд и режим приведения читаются отсюда, а режим НДС и
 * единая ставка файлу не нужны (он всегда в ставке КП), в адресе остаются как есть и едут в
 * крошку назад. При отказе приведения цифры берёт второй запрос без ряда, и выгрузка идёт
 * с тем же рядом, что показан. Страница пересоздаётся при смене участника, поэтому прежние
 * цифры соседа не остаются под новым заголовком.
 */
export default function KpFilePage() {
  const params = useParams();
  const tenderId = Number(params.tenderId);
  const roundId = Number(params.roundId);
  const offerId = Number(params.offerId);
  return <KpFileScreen key={`${tenderId}:${roundId}:${offerId}`} tenderId={tenderId} roundId={roundId} offerId={offerId} />;
}

function KpFileScreen({ tenderId, roundId, offerId }: { tenderId: number; roundId: number; offerId: number }) {
  const url = useTenderPriceUrl();
  const { data: currentUser } = useCurrentUser();
  const seriesState = useTenderPriceSeries(url);
  const { requestSeriesId: seriesId } = seriesState;

  const previewQ = useKpFilePreview(tenderId, roundId, offerId, seriesId, { enabled: !seriesState.pending });
  const refusalCode = inflationRefusalCode(previewQ.error);
  const refused = refusalCode !== undefined;
  // Номинальный запрос идёт вторым и только при отказе; ряд в адресе остаётся.
  const nominalQ = useKpFilePreview(tenderId, roundId, offerId, null, { enabled: refused });
  const { current, failure } = withNominalFallback(refused, previewQ, nominalQ);
  const preview = useKeptData(current, () => true);

  // Ряд, с которым запрошен показанный предпросмотр: выгрузка читает имя файла из его кеша.
  const shownSeries = refused ? null : seriesId;
  const exportFile = useKpFileExport(tenderId, roundId, offerId, shownSeries);
  const decisionsRunning = useIsMutating({ mutationKey: kpDecisionMutationKey(tenderId, roundId, offerId) }) > 0;
  const refetching = previewQ.isFetching || nominalQ.isFetching;
  const busy = current === undefined || refetching || decisionsRunning;

  const backLink = <Link to={`/tenders/${tenderId}`} className={buttonVariants()}>{BACK_LABEL}</Link>;

  if (failure !== null) {
    const status = isAxiosError(failure) ? failure.response?.status : undefined;
    return (
      <div data-testid="kp-file-error" className="container-wide py-8">
        <EmptyState
          title={KP_FILE_ERROR_TITLE}
          description={kpFileErrorLabel(status, url.position.adjust, apiErrorDetail(failure))}
          action={backLink}
        />
        {/* Без сметы предпросмотра нет, а отправленные файлы остаются: это единственное место списка. */}
        <div className="mt-8">
          <SentFilesList tenderId={tenderId} roundId={roundId} offerId={offerId} />
        </div>
      </div>
    );
  }

  if (preview === undefined) {
    return (
      <div className="container-wide py-8">
        <Skeleton className="h-96" />
      </div>
    );
  }

  const { header } = preview;
  const query = url.carry(new URLSearchParams()).toString();
  const search = query === "" ? "" : `?${query}`;
  const stagePath = `/tenders/${tenderId}/rounds/${roundId}/our-price`;
  // Подпись приведения — по показанному предпросмотру, а не по адресу.
  const inflationCaption = header.inflation_series === null ? NO_INFLATION_CAPTION : header.level_label;

  return (
    <div data-testid="kp-file-page" className="kp-screen container-wide space-y-3 py-5">
      <Breadcrumbs
        items={[
          { label: BREADCRUMB_TENDERS, to: "/tenders" },
          { label: header.tender, to: `/tenders/${tenderId}` },
          { label: kpFileCrumbStage(header.stage_no), to: `${stagePath}${search}` },
          { label: header.contractor, to: `${stagePath}/offers/${offerId}${search}` },
          { label: KP_FILE_TITLE },
        ]}
      />
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 pt-1">
        <div className="min-w-0">
          <h1 className="text-3xl font-semibold text-fg">{KP_FILE_TITLE}</h1>
          <p className="mt-[3px] text-base text-fg-secondary">{kpFileSubtitle(header.contractor, header.round)}</p>
        </div>
        <div className="flex flex-wrap items-start justify-end gap-2">
          <PriceControls
            variant="menus"
            align="end"
            // Ставка названа на пилюле, приведение — в карточке итогов.
            captionHidden
            vatPillText={kpFileVatPill(header.vat_rate)}
            inflationRefused={refused}
            adjustedMonth={header.inflation_target_month}
            shown={{ vatMode: "own", singleRate: null, adjusted: header.inflation_series !== null }}
            position={{ vatMode: "own", singleRate: null, seriesId: seriesState.selectedSeriesId, adjust: seriesState.adjustOn }}
            rateOptions={[]}
            unavailable={{ single: HINT_FILE_ALWAYS_OWN, net: HINT_FILE_ALWAYS_OWN }}
            targetMonth={header.target_month}
            series={seriesState.list}
            seriesListFailed={seriesState.failed}
            selectedSeriesName={header.inflation_series ?? undefined}
            caption={{ vat: PRICES_CAPTION_FILE, inflation: inflationCaption }}
            // Вид НДС на файле не переключается: «Своя ставка» нажата, остальные недоступны, адрес не трогаем.
            onVatMode={() => {}}
            onSingleRate={() => {}}
            onSeries={url.setSeries}
            onAdjust={url.setAdjust}
          />
          <Button type="button" disabled={busy} loading={exportFile.isPending} onClick={() => exportFile.mutate()}>
            <Download aria-hidden />
            {KP_FILE_DOWNLOAD_LABEL}
          </Button>
        </div>
      </div>

      <InflationRefusalSection
        refusalCode={refusalCode}
        error={previewQ.error}
        seriesId={seriesState.selectedSeriesId}
        canEdit={currentUser?.role === "admin"}
        // Ряд мог измениться: отказ и предпросмотр перезапрашиваются.
        onSeriesEdited={() => void previewQ.refetch()}
      />

      {header.in_progress_lines > 0 && (
        <Alert data-testid="kp-file-in-progress" className="flex items-center gap-2 text-sm">
          <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
          <span>{kpFileInProgressNote(header.in_progress_lines)}</span>
        </Alert>
      )}

      <RecalcOverlay active={busy} label={RECALC_LABEL}>
        <KpFileTable
          tenderId={tenderId}
          roundId={roundId}
          offerId={offerId}
          preview={preview}
          canEdit={currentUser?.role === "admin"}
          sent={<SentFilesList tenderId={tenderId} roundId={roundId} offerId={offerId} />}
        />
      </RecalcOverlay>
    </div>
  );
}
