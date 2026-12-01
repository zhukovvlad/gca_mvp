import { useState } from "react";

import { ObjectImagePickerDialog } from "@/components/objects/ObjectImagePickerDialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { objectImageUrl } from "@/services/api/domain";
import type { ObjectImageRef } from "@/types/domain";

interface ObjectImageFieldProps {
  value: ObjectImageRef | null;
  onChange: (image: ObjectImageRef | null) => void;
  disabled?: boolean;
}

/**
 * Поле «Картинка (необязательно)» формы объекта (спека «Объект первым» §4.4, макет,
 * экран 8): превью 240 × 135, название и размер, «Выбрать другую» / «Выбрать или
 * загрузить», «Убрать». Выбор идёт через окно библиотеки; «Убрать» снимает картинку
 * только с объекта — в библиотеке она остаётся.
 */
export function ObjectImageField({ value, onChange, disabled }: ObjectImageFieldProps) {
  const [pickerOpen, setPickerOpen] = useState(false);

  return (
    <div className="grid gap-2">
      <Label id="object-image-label">Картинка (необязательно)</Label>
      <div
        role="group"
        aria-labelledby="object-image-label"
        className="grid items-start gap-4 sm:grid-cols-[240px_1fr]"
      >
        <div className="h-[135px] w-60 max-w-full overflow-hidden rounded-lg border border-border-subtle bg-neutral-soft">
          {value ? (
            <img
              data-testid="object-image-preview"
              src={objectImageUrl(value.id, "preview")}
              alt=""
              className="size-full object-cover"
            />
          ) : (
            <div className="flex size-full items-center justify-center text-sm text-fg-tertiary">
              Картинки нет
            </div>
          )}
        </div>

        <div className="grid gap-2 text-sm">
          {value && (
            <>
              <div className="font-medium">{value.title}</div>
              <div className="text-fg-secondary">
                {value.width} × {value.height}
              </div>
            </>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => setPickerOpen(true)}
            >
              {value ? "Выбрать другую" : "Выбрать или загрузить"}
            </Button>
            {value && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={disabled}
                onClick={() => onChange(null)}
              >
                Убрать
              </Button>
            )}
          </div>
          {value && (
            <p className="text-xs text-fg-tertiary">
              «Убрать» снимает картинку только с этого объекта; в библиотеке она остаётся.
            </p>
          )}
        </div>
      </div>

      <ObjectImagePickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        selectedId={value?.id ?? null}
        onPick={onChange}
      />
    </div>
  );
}
