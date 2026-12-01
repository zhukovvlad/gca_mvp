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
import { useDeleteObject } from "@/services/queries";

/**
 * Подтверждение удаления пустого объекта (спека «Объект первым» §4.2, §5). Объекта с тендерами или
 * договорами сюда не приводят: кнопка недоступна, а сервер всё равно отвечает 409.
 */
export function ObjectDeleteDialog({
  object,
  onOpenChange,
  onDeleted,
}: {
  object: { id: number; title: string } | null;
  onOpenChange: (open: boolean) => void;
  onDeleted?: () => void;
}) {
  const remove = useDeleteObject();

  return (
    <AlertDialog open={object !== null} onOpenChange={(open) => !open && onOpenChange(false)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Удалить объект «{object?.title}»?</AlertDialogTitle>
          <AlertDialogDescription>
            Действие необратимо. Картинка останется в библиотеке.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel render={<Button variant="outline">Отмена</Button>} />
          <AlertDialogAction
            render={
              <Button
                variant="destructive"
                disabled={remove.isPending}
                onClick={() => {
                  if (!object) return;
                  remove.mutate(object.id, {
                    onSuccess: () => {
                      onOpenChange(false);
                      onDeleted?.();
                    },
                  });
                }}
              >
                Удалить
              </Button>
            }
          />
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
