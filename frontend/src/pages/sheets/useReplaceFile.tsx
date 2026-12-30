import { useRef, useState } from "react";
import { Upload } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useReplaceSheet } from "@/services/queries";
import type { SheetCheck, SheetReplaceReport } from "@/types/sheets";

import { SheetNameChoice } from "./SheetNameChoice";
import { sheetChoices, uploadErrorText } from "./sheetCopy";
import { XLSX_ACCEPT } from "./targetValue";

/** Замена файла: выбор, при нескольких листах — вопрос, затем сколько решений перешло. */
export function useReplaceFile(sheet: SheetCheck | undefined, id: number) {
  const replace = useReplaceSheet(id);
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [choices, setChoices] = useState<string[] | null>(null);
  const [sheetName, setSheetName] = useState<string | null>(null);
  const [report, setReport] = useState<SheetReplaceReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  const send = (chosen: File, name?: string) => {
    if (!sheet) return;
    setError(null);
    setReport(null);
    setChoices(null);
    replace.mutate(
      { file: chosen, revision: sheet.revision, sheetName: name },
      {
        onSuccess: setReport,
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

  const controls = (
    <>
      <input
        ref={input}
        type="file"
        accept={XLSX_ACCEPT}
        className="hidden"
        onChange={(e) => {
          const chosen = e.target.files?.[0];
          // Тот же файл должен выбираться повторно.
          e.target.value = "";
          if (!chosen) return;
          setFile(chosen);
          send(chosen);
        }}
      />
      <Button variant="outline" onClick={() => input.current?.click()}>
        <Upload /> Другой файл
      </Button>
      <Dialog open={choices !== null} onOpenChange={(open) => !open && setChoices(null)}>
        <DialogContent showCloseButton={false}>
          <DialogTitle className="break-words">{file?.name}</DialogTitle>
          {choices && <SheetNameChoice sheets={choices} value={sheetName} onChange={setSheetName} />}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setChoices(null)}>Отмена</Button>
            <Button onClick={() => file && send(file, sheetName ?? undefined)}>Проверить</Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );

  return { controls, report, error, pending: replace.isPending };
}
