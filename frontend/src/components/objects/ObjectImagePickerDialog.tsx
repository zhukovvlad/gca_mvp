import { useState } from "react";
import { Loader2, Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Dropzone } from "@/components/ui-domain/Dropzone";
import { useCurrentUser } from "@/hooks/useAuth";
import { cn } from "@/lib/utils";
import { pluralRu } from "@/pages/families/labels";
import { objectImageUrl } from "@/services/api/domain";
import { apiErrorDetail, useObjectImages, useUploadObjectImage } from "@/services/queries";
import type { ObjectImage, ObjectImageRef } from "@/types/domain";

/** Правила загрузки — тексты экрана, спека «Объект первым» §5. */
const UPLOAD_RULES =
  "JPG, PNG или WebP, до 15 МБ, не меньше 600 × 300 px. Картинка уменьшится и пересохранится автоматически.";
const NOT_AN_IMAGE = "Это не картинка JPG, PNG или WebP.";
const ALREADY_IN_LIBRARY = "Такая картинка уже есть в библиотеке";

const IMAGE_ACCEPT = {
  "image/jpeg": [".jpg", ".jpeg"],
  "image/png": [".png"],
  "image/webp": [".webp"],
};

interface ObjectImagePickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Картинка, выбранная в форме сейчас: в окне она сразу помечена. */
  selectedId: number | null;
  onPick: (image: ObjectImageRef) => void;
}

/**
 * Окно библиотеки картинок (спека «Объект первым» §4.5, макет, экран 9): поиск по
 * названию, сетка карточек, первая ячейка — загрузка (только `admin`: запись в
 * библиотеку — его право). Загруженная картинка попадает в сетку и выбирается;
 * повтор того же файла выбирает существующую и говорит об этом; отказ сервера
 * печатается над сеткой его же текстом.
 *
 * Тело — отдельный компонент, и в дереве его нет, пока окно закрыто: на каждое
 * открытие поиск, выбор и сообщения начинаются заново.
 */
export function ObjectImagePickerDialog({
  open,
  onOpenChange,
  selectedId,
  onPick,
}: ObjectImagePickerDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[860px]">
        {open && (
          <PickerBody selectedId={selectedId} onPick={onPick} onOpenChange={onOpenChange} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function usageText(image: ObjectImage): string {
  const count = image.objects.length;
  if (count === 0) return "не используется";
  return `у ${count} ${pluralRu(count, "объекта", "объектов", "объектов")}`;
}

function PickerBody({
  selectedId,
  onPick,
  onOpenChange,
}: {
  selectedId: number | null;
  onPick: (image: ObjectImageRef) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const { data: user } = useCurrentUser();
  const isAdmin = user?.role === "admin";
  const imagesQ = useObjectImages();
  const upload = useUploadObjectImage();

  const [query, setQuery] = useState("");
  const [chosenId, setChosenId] = useState<number | null>(selectedId);
  // Только что загруженная запись: список библиотеки перечитывается позже ответа
  // загрузки, а «Выбрать» должна работать сразу.
  const [uploaded, setUploaded] = useState<ObjectImage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const images = imagesQ.data ?? [];
  const needle = query.trim().toLowerCase();
  const shown = images.filter((image) => !needle || image.title.toLowerCase().includes(needle));
  const chosen =
    images.find((image) => image.id === chosenId) ??
    (uploaded !== null && uploaded.id === chosenId ? uploaded : undefined);

  async function handleFiles(files: File[]) {
    const file = files[0];
    if (!file) return;
    setError(null);
    setNotice(null);
    try {
      const result = await upload.mutateAsync(file);
      setUploaded(result.image);
      setChosenId(result.image.id);
      setNotice(result.existing ? ALREADY_IN_LIBRARY : null);
    } catch (err) {
      setError(`«${file.name}» не загружен: ${apiErrorDetail(err) ?? "ошибка загрузки"}`);
    }
  }

  function handleReject(files: File[]) {
    setNotice(null);
    setError(`«${files[0]?.name ?? "Файл"}» не загружен: ${NOT_AN_IMAGE}`);
  }

  function handlePick() {
    if (!chosen) return;
    onPick({ id: chosen.id, title: chosen.title, width: chosen.width, height: chosen.height });
    onOpenChange(false);
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Картинка объекта</DialogTitle>
        <DialogDescription>
          Выберите из библиотеки или загрузите новую. Одну картинку могут использовать несколько
          объектов.
        </DialogDescription>
      </DialogHeader>

      <div className="grid gap-3">
        <div className="relative">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-tertiary"
          />
          <Input
            aria-label="Название картинки"
            placeholder="Название картинки"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="pl-9"
          />
        </div>

        {error && (
          <p
            role="alert"
            className="rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-sm text-danger-text"
          >
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="text-sm text-fg-secondary">
            {notice}
          </p>
        )}

        <div className="grid max-h-[55vh] grid-cols-2 gap-3 overflow-y-auto sm:grid-cols-3">
          {isAdmin && (
            <div className="col-span-2 sm:col-span-1">
              <Dropzone
                onDrop={handleFiles}
                onReject={handleReject}
                accept={IMAGE_ACCEPT}
                multiple={false}
                disabled={upload.isPending}
                hint={UPLOAD_RULES}
              />
            </div>
          )}

          {imagesQ.isPending && (
            <p role="status" className="flex items-center gap-2 text-sm text-fg-secondary">
              <Loader2 className="size-4 animate-spin" /> Загрузка библиотеки…
            </p>
          )}
          {imagesQ.isError && (
            <p className="text-sm text-danger-text">Не удалось загрузить библиотеку картинок.</p>
          )}

          {shown.map((image) => {
            const selected = image.id === chosenId;
            return (
              <button
                key={image.id}
                type="button"
                aria-pressed={selected}
                onClick={() => setChosenId(image.id)}
                className={cn(
                  "grid content-start gap-1.5 rounded-xl border p-1.5 text-left text-[12.5px] transition-colors",
                  selected
                    ? "border-accent-primary bg-accent-soft"
                    : "border-transparent hover:bg-surface-hover"
                )}
              >
                <img
                  src={objectImageUrl(image.id, "preview")}
                  alt=""
                  loading="lazy"
                  className="h-24 w-full rounded-md border border-border-subtle bg-neutral-soft object-cover"
                />
                <span className="font-medium leading-snug">{image.title}</span>
                <span className="text-fg-tertiary">{usageText(image)}</span>
              </button>
            );
          })}
        </div>

        {imagesQ.isSuccess && shown.length === 0 && (
          <p className="text-sm text-fg-secondary">
            {images.length === 0 ? "В библиотеке пока нет картинок" : "Ничего не найдено"}
          </p>
        )}
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
          Отмена
        </Button>
        <Button type="button" onClick={handlePick} disabled={!chosen}>
          Выбрать
        </Button>
      </DialogFooter>
    </>
  );
}
