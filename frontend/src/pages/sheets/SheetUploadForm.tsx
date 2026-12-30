import { useState, type ReactNode } from "react";
import { useDropzone } from "react-dropzone";
import { useNavigate } from "react-router-dom";
import { Upload } from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useUploadSheet } from "@/services/queries";
import { RecalcOverlay } from "@/pages/tenders/our-price/RecalcOverlay";

import { SheetNameChoice } from "./SheetNameChoice";
import { sheetChoices, uploadErrorText } from "./sheetCopy";
import { TargetFields } from "./TargetFields";
import { EMPTY_TARGET, XLSX_ACCEPT, type TargetValue } from "./targetValue";

interface SheetUploadFormProps {
  /** Загрузка с карточки объекта: объект известен, файл уходит сразу после выбора. */
  objectId?: number;
  /** Первый вход в раздел: крупная зона с пояснением. */
  first?: boolean;
  /** Своя кнопка выбора вместо зоны перетаскивания. */
  trigger?: (open: () => void, busy: boolean) => ReactNode;
}

export function SheetUploadForm({ objectId, first = false, trigger }: SheetUploadFormProps) {
  const navigate = useNavigate();
  const upload = useUploadSheet();
  const [file, setFile] = useState<File | null>(null);
  const [target, setTarget] = useState<TargetValue>(EMPTY_TARGET);
  const [sheetName, setSheetName] = useState<string | null>(null);
  const [choices, setChoices] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setFile(null);
    setTarget(EMPTY_TARGET);
    setSheetName(null);
    setChoices(null);
    setError(null);
  };

  const submit = (chosen: File, sheet: string | null) => {
    setError(null);
    upload.mutate(
      {
        file: chosen,
        objectId: objectId ?? target.object?.id,
        area: target.area,
        sheetName: sheet ?? undefined,
      },
      {
        onSuccess: (created) => navigate(`/sheets/${created.id}`),
        onError: (e) => {
          const sheets = sheetChoices(e);
          if (sheets) {
            setChoices(sheets);
            setSheetName(sheets[0]);
          } else {
            setError(uploadErrorText(e));
          }
        },
      }
    );
  };

  const pick = (files: File[]) => {
    const chosen = files[0];
    if (!chosen) return;
    reset();
    setFile(chosen);
    if (objectId !== undefined) submit(chosen, null);
  };

  const { getRootProps, getInputProps, isDragActive, open } = useDropzone({
    onDrop: pick,
    multiple: false,
    // Кнопка сама открывает выбор: клик по блоку не должен делать это второй раз.
    noClick: trigger !== undefined,
    noKeyboard: trigger !== undefined,
  });
  const input = <input {...getInputProps({ accept: XLSX_ACCEPT })} />;
  // На карточке объекта форма нужна только для листа и отказа.
  const showForm = file !== null && (objectId === undefined || choices !== null || error !== null);

  return (
    <div>
      {trigger ? (
        <div {...getRootProps()}>
          {input}
          {trigger(open, upload.isPending)}
        </div>
      ) : (
        file === null && (
          <div
            {...getRootProps({ role: "button" })}
            className={cn(
              "flex w-full cursor-pointer items-center justify-center gap-3.5 rounded-lg border border-dashed border-border-default bg-surface px-5 text-left focus-ring hover:bg-surface-hover",
              first ? "py-14" : "py-5",
              isDragActive && "border-accent bg-accent-soft"
            )}
          >
            {input}
            <Upload className="size-4 shrink-0" aria-hidden />
            <span>
              <span className="block font-semibold">Перетащите ведомость или нажмите для выбора</span>
              <span className="block max-w-[60ch] text-sm text-fg-secondary">
                {first && "Найдём опечатки, спорные объёмы и разделы без статьи, прикинем стоимость по нашим договорам. "}
                XLSX без цен участников. Исходный файл не изменится.
              </span>
            </span>
          </div>
        )
      )}

      {error && (
        <Alert variant="destructive" className="mt-3">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {showForm && (
        <RecalcOverlay active={upload.isPending} label="Разбираем ведомость…">
          <form
            aria-label="Новая ведомость"
            className="mt-3 grid gap-3.5 rounded-lg border border-border-subtle bg-surface px-5 py-4"
            onSubmit={(e) => {
              e.preventDefault();
              submit(file, sheetName);
            }}
          >
            <p className="font-semibold break-words">{file.name}</p>
            {choices && <SheetNameChoice sheets={choices} value={sheetName} onChange={setSheetName} />}
            {objectId === undefined && (
              <>
                <TargetFields value={target} onChange={setTarget} />
                <p className="text-fg-secondary">
                  По площади посчитаем ориентир стоимости. Замечания найдём и без неё, указать можно позже.
                </p>
              </>
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" loading={upload.isPending}>Проверить</Button>
              <Button type="button" variant="outline" onClick={reset}>Отмена</Button>
            </div>
          </form>
        </RecalcOverlay>
      )}
    </div>
  );
}
