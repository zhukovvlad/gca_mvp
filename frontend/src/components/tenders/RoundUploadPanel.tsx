import { useId, useState, type ReactNode } from "react";
import { useDropzone } from "react-dropzone";
import { FileText, TriangleAlert, Upload } from "lucide-react";

import { isRunning, STATUS_LABEL, XLSX_ACCEPT } from "@/components/imports/jobStatus";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useCurrentUser } from "@/hooks/useAuth";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { apiErrorCode, apiErrorDetail, useImportJob, useUploadRound } from "@/services/queries";
import type { RoundImportJob, TenderRoundRow } from "@/types/domain";

import { LOCKED_CLASS } from "./cardParts";
import * as copy from "./tenderCopy";

export interface RoundUploadPanelProps {
  tenderId: number;
  roundId: number;
  round: TenderRoundRow;
  /** У этапа есть сметы: тогда загрузка — это замена, даже если задания-источника уже нет. */
  hasEstimates?: boolean;
  /** Почему файл этапа заменить нельзя; `null` — можно. */
  replaceLock?: string | null;
  /** Имя действующего файла и строка о нём под заголовком. */
  filename?: string;
  meta?: ReactNode;
  /** Кнопки строки файла перед «Заменить файл». */
  actions?: ReactNode;
  /** Раскрытие под строкой файла. */
  children?: ReactNode;
}

/**
 * Файл этапа: строка о действующем файле, загрузка и её ход, отказ и вопрос о замене. Замена — ЦЕЛИКОМ,
 * всех участников и расчётной стоимости разом; первый файл загружает любой сотрудник, замену — admin.
 */
export function RoundUploadPanel({
  tenderId,
  roundId,
  round,
  hasEstimates = false,
  replaceLock = null,
  filename,
  meta,
  actions,
  children,
}: RoundUploadPanelProps) {
  const { data: user } = useCurrentUser();
  const isAdmin = user?.role === "admin";
  // Поллинг стартует с ПОСЛЕДНЕГО задания этапа, а не с текущего: `current_job_id` есть только у полного
  // done-набора, и после перезагрузки страницы идущий импорт или его ошибка исчезли бы с панели.
  //
  // `useState` читает проп один раз, при монтировании: смена этапа обязана пересоздать панель по `key`.
  const [jobId, setJobId] = useState<number | undefined>(round.latest_job?.id);
  const [uploadedId, setUploadedId] = useState<number>();
  const [idempotent, setIdempotent] = useState(false);
  const [conflict, setConflict] = useState<{ file: File; detail: string } | null>(null);
  const [rejection, setRejection] = useState<string | null>(null);
  const upload = useUploadRound();
  const jobQ = useImportJob(jobId, { tenderId, roundId });
  // Задания здесь создаёт только `useUploadRound`, так что владелец — этап.
  const job = jobQ.data as RoundImportJob | undefined;
  const lockId = useId();

  const hasFile = round.current_job_id !== null || hasEstimates;
  // Пока задание не перечитано, о ходе говорит карточка: иначе мелькнула бы строка с кнопкой замены.
  const known = job ?? (jobId === round.latest_job?.id ? round.latest_job : undefined);
  const running = upload.isPending || (!!known && isRunning(known.status));
  const failed = !running && job?.status === "error";
  // Пока роль не пришла, чужой замене не открыться: сервер всё равно ответил бы отказом.
  const allowed = hasFile ? isAdmin && replaceLock === null : true;

  async function send(file: File, replace: boolean) {
    setRejection(null);
    setIdempotent(false);
    try {
      const created = await upload.mutateAsync({ file, tender_id: tenderId, round_id: roundId, replace });
      setJobId(created.id);
      setUploadedId(created.id);
      setIdempotent(created.status === "done");
      setConflict(null);
    } catch (error) {
      const detail = apiErrorDetail(error) ?? copy.UPLOAD_FAILED;
      // Вопрос о замене — только по коду `replace_required`: тем же 409 сервер отвечает и на чужой идущий
      // импорт этапа, а замена уничтожает сметы.
      if (apiErrorCode(error) === "replace_required" && isAdmin && !replace) {
        setConflict({ file, detail });
        return;
      }
      setRejection(detail);
    }
  }

  const { getRootProps, getInputProps, open, isDragActive, isDragReject } = useDropzone({
    onDrop: (files) => {
      if (files[0]) void send(files[0], false);
    },
    accept: XLSX_ACCEPT,
    multiple: false,
    disabled: !allowed || running,
    noClick: true,
    noKeyboard: true,
  });

  const showDrop = !running && allowed && (!hasFile || failed);
  const smallDrop = failed;
  const title = <h2 className="inline text-base font-semibold text-fg">{copy.stageFile(round.stage_no)}</h2>;

  return (
    <>
      <section
        {...getRootProps({ role: "region" })}
        aria-label={copy.stageFile(round.stage_no)}
        className={cn(
          "mt-[18px] rounded-lg border border-border-subtle bg-surface px-[18px] py-3",
          isDragActive && !isDragReject && "border-accent bg-accent-soft",
          isDragReject && "border-danger bg-danger-soft",
        )}
      >
        {allowed && <input {...getInputProps()} />}

        {running ? (
          <div data-testid="upload-progress">
            <div className="flex flex-wrap items-center gap-2">
              {title}
              <span className="text-fg-secondary">{!upload.isPending && known ? known.filename : null}</span>
            </div>
            <div role="progressbar" aria-label={copy.PARSING_LABEL} className="mt-2 h-1.5 overflow-hidden rounded-full bg-line-track">
              <div className="h-full w-2/5 rounded-full bg-our animate-indeterminate" />
            </div>
            <p className="mt-1.5 text-sm text-fg-secondary">
              <span>{upload.isPending || !known ? copy.UPLOAD_SENDING : STATUS_LABEL[known.status]}</span>
              {`. ${copy.PARSING_NOTE}`}
              {hasEstimates && ` ${copy.PARSING_OLD_SUMS}`}
            </p>
          </div>
        ) : (
          <>
            {failed && job && (
              <Note role="alert" title={copy.FILE_REJECTED}>
                {job.error_text && <p>{job.error_text}</p>}
                <p>
                  {copy.rejectedFile(job.filename, job.created_at ? formatDateTime(job.created_at) : null)}
                  {round.current_job_id !== null && ` ${copy.OLD_FILE_KEPT}`}
                </p>
                {job.warnings.length > 0 && (
                  <ul className="mt-1 list-disc pl-5 text-sm">
                    {job.warnings.map((warning, index) => (
                      <li key={index}>{warning}</li>
                    ))}
                  </ul>
                )}
              </Note>
            )}
            {round.current_job_id === null && hasEstimates && (
              <Note title={copy.FILE_PART_TITLE}>
                <p>
                  {copy.FILE_PART_TEXT}
                  {!isAdmin && ` ${copy.FILE_PART_MEMBER}`}
                </p>
              </Note>
            )}

            <div className={cn("flex flex-wrap items-center justify-between gap-2", !hasFile && !actions && "sr-only")}>
              <div className="flex min-w-0 flex-[1_1_380px] items-start gap-2">
                <FileText aria-hidden className="mt-0.5 size-4 flex-none text-fg-tertiary" />
                <div className="min-w-0">
                  {title} <span className="break-words text-fg-secondary">{filename}</span>
                  {meta && <span className="block text-sm text-fg-secondary">{meta}</span>}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {actions}
                {hasFile && isAdmin && !failed && (
                  <Button
                    type="button"
                    variant="outline"
                    aria-disabled={replaceLock !== null || undefined}
                    aria-describedby={replaceLock !== null ? lockId : undefined}
                    onClick={replaceLock === null ? open : undefined}
                    className={cn("rounded-md px-3 text-base max-[700px]:whitespace-normal", replaceLock !== null && LOCKED_CLASS)}
                  >
                    <Upload aria-hidden />
                    {copy.REPLACE_FILE}
                  </Button>
                )}
              </div>
            </div>
            {hasFile && isAdmin && replaceLock !== null && (
              <p id={lockId} className="mt-1.5 text-sm text-fg-secondary">
                {copy.replaceLocked(replaceLock)}
              </p>
            )}
          </>
        )}

        {showDrop && (
          <Button
            type="button"
            variant="ghost"
            onClick={open}
            aria-label={copy.dropLabel(round.stage_no)}
            className={cn(
              "h-auto w-full gap-3.5 rounded-md border-[1.5px] border-dashed border-border-default text-left text-base font-normal whitespace-normal",
              smallDrop ? "mt-3 p-3.5" : "px-5 py-11",
            )}
          >
            <Upload aria-hidden />
            <span>
              <b className="block font-semibold">
                {isDragActive ? (isDragReject ? copy.DROP_WRONG : copy.DROP_ACTIVE) : copy.dropTitle(round.stage_no)}
              </b>
              <span className="block text-sm text-fg-secondary">{copy.DROP_HINT}</span>
            </span>
          </Button>
        )}

        {rejection && (
          // `data-testid` рядом с ролью: открытый модальный вопрос прячет фон от запросов по роли.
          <p data-testid="upload-rejection" role="alert" className="mt-2 flex items-start gap-2 text-sm text-danger-text">
            <TriangleAlert aria-hidden className="mt-0.5 size-4 flex-none" />
            {rejection}
          </p>
        )}
        {idempotent && <p className="mt-2 text-sm text-fg-secondary">{copy.UPLOAD_SAME_FILE}</p>}
        {!idempotent && job?.status === "done" && jobId === uploadedId && (
          <p role="status" className="mt-2 text-sm text-fg-secondary">
            {copy.uploadDone(job.filename, copy.rowsCount(job.counters.positions_total))}
          </p>
        )}

        {!running && children}
      </section>

      <AlertDialog open={conflict !== null} onOpenChange={(next) => !next && setConflict(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{copy.replaceTitle(round.stage_no)}</AlertDialogTitle>
            <AlertDialogDescription>
              {conflict?.detail} {copy.REPLACE_TEXT}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel render={<Button variant="outline">{copy.CANCEL}</Button>} />
            <AlertDialogAction
              render={
                <Button
                  variant="destructive"
                  onClick={() => {
                    const pending = conflict;
                    setConflict(null);
                    if (pending) void send(pending.file, true);
                  }}
                >
                  {copy.REPLACE_FILE}
                </Button>
              }
            />
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function Note({ title, role, children }: { title: string; role?: "alert"; children: ReactNode }) {
  return (
    <div role={role} className="mb-3 flex gap-2 rounded-md bg-warning-soft px-3 py-2.5 text-fg">
      <TriangleAlert aria-hidden className="mt-0.5 size-4 flex-none text-warning-text" />
      <div className="min-w-0 break-words">
        <b className="font-semibold">{title}</b>
        {children}
      </div>
    </div>
  );
}
