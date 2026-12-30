import { Upload } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useSheets } from "@/services/queries";
import { SheetUploadForm } from "@/pages/sheets/SheetUploadForm";
import { SheetsTable } from "@/pages/sheets/SheetsTable";

/** «Ведомости до рассылки» на карточке объекта: второй вход, объект уже выбран. */
export function ObjectSheetsSection({ objectId, primary }: { objectId: number; primary: boolean }) {
  const sheets = useSheets(objectId);
  const list = sheets.data ?? [];

  return (
    <section className="mt-6">
      <SheetUploadForm
        objectId={objectId}
        trigger={(open, busy) => (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-sm font-medium text-fg-secondary">Ведомости до рассылки</h2>
              {sheets.data && list.length === 0 && (
                <p className="mt-0.5 max-w-[75ch] text-fg-secondary">
                  Проверьте ведомость, пока она не ушла участникам. Площадь для ориентира стоимости возьмём отсюда.
                </p>
              )}
            </div>
            <Button variant={primary && list.length === 0 ? "default" : "outline"} loading={busy} onClick={open}>
              <Upload /> Проверить ведомость
            </Button>
          </div>
        )}
      />
      {sheets.isError && !sheets.data && <p className="mt-2 text-danger-text">Не удалось получить ведомости.</p>}
      {list.length > 0 && (
        <div className="mt-3">
          <SheetsTable sheets={list} showObject={false} />
        </div>
      )}
    </section>
  );
}
