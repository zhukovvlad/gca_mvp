import { useRef, useState } from "react";
import { Pencil, Trash2, Upload } from "lucide-react";

import { BlockedDeleteButton } from "@/components/standards/BlockedDeleteButton";
import { Dropzone } from "@/components/ui-domain/Dropzone";
import { EmptyState } from "@/components/ui-domain/EmptyState";
import { Skeleton } from "@/components/ui-domain/Skeleton";
import { Surface } from "@/components/ui-domain/Surface";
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
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCurrentUser } from "@/hooks/useAuth";
import { formatDate } from "@/lib/format";
import { objectImageUrl } from "@/services/api/domain";
import {
  apiErrorDetail,
  useDeleteObjectImage,
  useObjectImages,
  useRenameObjectImage,
  useUploadObjectImage,
} from "@/services/queries";
import type { ObjectImage } from "@/types/domain";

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
const IMAGE_TYPES = Object.keys(IMAGE_ACCEPT);

/**
 * Картинки объектов — вкладка «Справочников» (спека «Объект первым» §4.6): сетка
 * карточек библиотеки с загрузкой, переименованием на месте и удалением. Запись — только
 * `admin`. Отказ сервера на загрузке печатается над сеткой его же текстом (хук загрузки
 * тост не показывает), как в окне библиотеки.
 */
export function ObjectImagesTab() {
  const { data: user } = useCurrentUser();
  const isAdmin = user?.role === "admin";

  const imagesQ = useObjectImages();
  const upload = useUploadObjectImage();
  const rename = useRenameObjectImage();
  const remove = useDeleteObjectImage();

  const fileInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const [toDelete, setToDelete] = useState<ObjectImage | null>(null);

  async function handleFiles(files: File[]) {
    const file = files[0];
    if (!file) return;
    setError(null);
    setNotice(null);
    if (!IMAGE_TYPES.includes(file.type)) {
      setError(`«${file.name}» не загружен: ${NOT_AN_IMAGE}`);
      return;
    }
    try {
      const result = await upload.mutateAsync(file);
      setNotice(result.existing ? ALREADY_IN_LIBRARY : null);
    } catch (err) {
      setError(`«${file.name}» не загружен: ${apiErrorDetail(err) ?? "ошибка загрузки"}`);
    }
  }

  function handleReject(files: File[]) {
    setNotice(null);
    setError(`«${files[0]?.name ?? "Файл"}» не загружен: ${NOT_AN_IMAGE}`);
  }

  function startEdit(image: ObjectImage) {
    setEditingId(image.id);
    setDraft(image.title);
  }

  async function handleSave(image: ObjectImage) {
    const next = draft.trim();
    if (!next) return;
    if (next === image.title) {
      setEditingId(null);
      return;
    }
    try {
      await rename.mutateAsync({ id: image.id, title: next });
      setEditingId(null);
    } catch {
      // Причина в тосте; поле остаётся открытым для правки.
    }
  }

  const images = imagesQ.data ?? [];

  return (
    <div className="grid gap-4">
      {isAdmin && (
        <Surface className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            disabled={upload.isPending}
            onClick={() => fileInput.current?.click()}
          >
            <Upload className="size-4" /> Загрузить картинку
          </Button>
          <input
            ref={fileInput}
            type="file"
            aria-label="Файл картинки"
            accept={IMAGE_TYPES.join(",")}
            className="hidden"
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              event.target.value = "";
              void handleFiles(files);
            }}
          />
          <p className="text-xs text-fg-tertiary">{UPLOAD_RULES}</p>
        </Surface>
      )}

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

      {imagesQ.isPending && <Skeleton className="h-40 w-full" />}

      {imagesQ.isError && (
        <EmptyState
          title="Ошибка загрузки"
          description="Не удалось получить библиотеку картинок."
        />
      )}

      {imagesQ.isSuccess && images.length === 0 && !isAdmin && (
        <EmptyState title="Картинок нет" description="В библиотеке пока нет картинок объектов." />
      )}

      {imagesQ.isSuccess && (images.length > 0 || isAdmin) && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {isAdmin && (
            <Dropzone
              onDrop={handleFiles}
              onReject={handleReject}
              accept={IMAGE_ACCEPT}
              multiple={false}
              disabled={upload.isPending}
              hint={UPLOAD_RULES}
            />
          )}

          {images.map((image) => {
            const editing = editingId === image.id;
            const used = image.objects.length > 0;
            return (
              <article
                key={image.id}
                className="grid content-start gap-2 rounded-xl border border-border-subtle bg-surface p-2"
              >
                <img
                  src={objectImageUrl(image.id, "preview")}
                  alt=""
                  loading="lazy"
                  className="h-36 w-full rounded-md border border-border-subtle bg-neutral-soft object-cover"
                />
                {editing ? (
                  <Input
                    aria-label="Новое название картинки"
                    value={draft}
                    autoFocus
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleSave(image);
                      }
                      if (e.key === "Escape") setEditingId(null);
                    }}
                  />
                ) : (
                  <h3 className="text-sm font-medium leading-snug text-fg">{image.title}</h3>
                )}
                <p className="text-xs text-fg-secondary tabular-nums">
                  {`${image.width} × ${image.height} · ${Math.round(image.cover_bytes / 1024)} КБ`}
                </p>
                <p className="text-xs text-fg-secondary">
                  {used
                    ? `Используется: ${image.objects.map((o) => o.title).join(", ")}`
                    : "Не используется"}
                </p>
                <p className="text-xs text-fg-tertiary">
                  {`загрузил ${image.uploaded_by_email}, ${formatDate(image.created_at)}`}
                </p>
                {isAdmin &&
                  (editing ? (
                    <div className="flex gap-1">
                      <Button
                        size="xs"
                        disabled={!draft.trim() || rename.isPending}
                        onClick={() => void handleSave(image)}
                      >
                        Сохранить
                      </Button>
                      <Button size="xs" variant="outline" onClick={() => setEditingId(null)}>
                        Отмена
                      </Button>
                    </div>
                  ) : (
                    <div className="flex justify-end gap-1">
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`Переименовать картинку ${image.title}`}
                        onClick={() => startEdit(image)}
                      >
                        <Pencil className="size-4" />
                      </Button>
                      {used ? (
                        <BlockedDeleteButton
                          label={`Удалить картинку ${image.title}`}
                          reason={`используется: объектов — ${image.objects.length}`}
                        />
                      ) : (
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`Удалить картинку ${image.title}`}
                          onClick={() => setToDelete(image)}
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      )}
                    </div>
                  ))}
              </article>
            );
          })}
        </div>
      )}

      <AlertDialog open={toDelete !== null} onOpenChange={(open) => !open && setToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Удалить картинку «{toDelete?.title}»?</AlertDialogTitle>
            <AlertDialogDescription>
              Картинку не использует ни один объект, удаление необратимо.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel render={<Button variant="outline">Отмена</Button>} />
            <AlertDialogAction
              render={
                <Button
                  variant="destructive"
                  onClick={() => {
                    if (toDelete) remove.mutate(toDelete.id);
                    setToDelete(null);
                  }}
                >
                  Удалить
                </Button>
              }
            />
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
