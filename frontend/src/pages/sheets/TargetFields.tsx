import { useState } from "react";

import { EntityCombobox } from "@/components/domain/EntityCombobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useDebounce } from "@/lib/useDebounce";
import { useObjects } from "@/services/queries";

import { formatArea } from "./sheetCopy";
import type { TargetValue } from "./targetValue";

/** Объект из базы или площадь числом: выбор одного стирает другое. */
export function TargetFields({ value, onChange }: { value: TargetValue; onChange: (value: TargetValue) => void }) {
  const [query, setQuery] = useState("");
  const search = useDebounce(query, 300);
  const objects = useObjects({ q: search.trim() || undefined, page: 1, page_size: 20 }, { keepPrevious: true });
  const label = (o: { title: string; area_total_sp: string | null }) =>
    o.area_total_sp ? `${o.title}, ${formatArea(o.area_total_sp)}` : o.title;

  return (
    <div className="flex flex-wrap items-end gap-x-3.5 gap-y-3">
      <div className="w-full sm:w-80">
        <Label htmlFor="sheet-object" className="mb-1.5">Объект из базы</Label>
        <EntityCombobox
          id="sheet-object"
          items={objects.data?.items ?? []}
          value={value.object?.id ?? null}
          selectedLabel={value.object?.label}
          onChange={(o) => onChange({ object: o ? { id: o.id, label: label(o) } : null, area: "" })}
          getLabel={label}
          placeholder="Не выбран"
          searchPlaceholder="Название объекта"
          emptyText="Объект не найден"
          onQueryChange={setQuery}
          loading={objects.isFetching}
        />
      </div>
      <span className="pb-1.5 text-fg-secondary">или</span>
      <div className="w-full sm:w-60">
        <Label htmlFor="sheet-area" className="mb-1.5">Общая площадь, м²</Label>
        <Input
          id="sheet-area"
          inputMode="decimal"
          placeholder="Например, 25 000"
          className="bg-surface"
          value={value.area}
          onChange={(e) => onChange({ object: e.target.value ? null : value.object, area: e.target.value })}
        />
      </div>
    </div>
  );
}
