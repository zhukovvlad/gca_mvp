import { useState } from "react";

import { PageHeader } from "@/components/ui-domain/PageHeader";
import { Skeleton } from "@/components/ui-domain/Skeleton";
import { SEGMENTED_GROUP_CLASS, SEGMENTED_ITEM_ACTIVE_CLASS, SEGMENTED_ITEM_CLASS } from "@/components/ui-domain/controlStyles";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useSheets } from "@/services/queries";
import { RecalcOverlay } from "@/pages/tenders/our-price/RecalcOverlay";

import { SheetUploadForm } from "./SheetUploadForm";
import { SheetsTable } from "./SheetsTable";

const fold = (text: string) => text.toLowerCase().replace(/ё/g, "е");

/** Раздел «Ведомости»: загрузка и список прежних проверок (спека проверки ведомости §7). */
export default function SheetsPage() {
  const sheets = useSheets();
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [query, setQuery] = useState("");

  const all = sheets.data ?? [];
  const open = all.filter((s) => s.counts.open > 0);
  const needle = fold(query.trim());
  const shown = (onlyOpen ? open : all).filter((s) => fold(`${s.filename} ${s.object?.title ?? ""}`).includes(needle));
  const first = sheets.data !== undefined && all.length === 0;

  const filter = (label: string, value: boolean) => (
    <Button
      variant="ghost"
      data-label={label}
      aria-pressed={onlyOpen === value}
      className={cn(SEGMENTED_ITEM_CLASS, onlyOpen === value && SEGMENTED_ITEM_ACTIVE_CLASS)}
      onClick={() => setOnlyOpen(value)}
    >
      {label}
    </Button>
  );

  return (
    <div className="container-wide py-8">
      <PageHeader title="Ведомости" subtitle="Проверка перед рассылкой участникам" />
      <div className="mt-4">
        <SheetUploadForm first={first} />
      </div>

      {sheets.isPending && <Skeleton className="mt-5 h-48" />}
      {sheets.isError && !sheets.data && <p className="mt-5 text-danger-text">Не удалось получить ведомости.</p>}

      {sheets.data && !first && (
        <>
          <div className="mt-5 flex flex-wrap items-center gap-x-3.5 gap-y-2.5">
            <div role="group" aria-label="Какие показать" className={SEGMENTED_GROUP_CLASS}>
              {filter(`Все ${all.length}`, false)}
              {filter(`Не разобраны ${open.length}`, true)}
            </div>
            <Input
              type="search"
              aria-label="Поиск ведомостей"
              placeholder="Файл или объект"
              className="w-full bg-surface sm:w-64"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="mt-2.5">
            <RecalcOverlay active={sheets.isFetching} label="Обновляем список…">
              {shown.length > 0 ? (
                <SheetsTable sheets={shown} />
              ) : (
                <div className="grid justify-items-start gap-2 rounded-lg border border-border-subtle bg-surface px-6 py-9">
                  <p className="font-semibold">Ничего не нашлось</p>
                  <Button
                    variant="link"
                    className="h-auto p-0 text-fg underline"
                    onClick={() => {
                      setOnlyOpen(false);
                      setQuery("");
                    }}
                  >
                    Показать все
                  </Button>
                </div>
              )}
            </RecalcOverlay>
          </div>
        </>
      )}
    </div>
  );
}
