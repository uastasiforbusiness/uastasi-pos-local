import { useId, useState, type ReactElement } from "react";
import { LoaderCircle } from "lucide-react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";

import type { CommandContext, SettingsAction } from "../contracts";
import { useSettingsAction } from "../hooks/useSettingsAction";
import { controlClassName } from "./FormField";

interface ConfirmActionProps {
  trigger: ReactElement;
  title: string;
  description: string;
  confirmLabel: string;
  successMessage: string;
  onConfirm: SettingsAction;
  /** Variante que recibe el motivo capturado y obligatorio (p. ej. restore). */
  onConfirmWithReason?: (reason: string, context: CommandContext) => void | Promise<void>;
  destructive?: boolean;
  requireText?: string;
  requireReason?: boolean;
  reasonLabel?: string;
}

/** AlertDialog conserva foco, Enter y Escape; la promesa evita cierres optimistas. */
export function ConfirmAction({
  trigger,
  title,
  description,
  confirmLabel,
  successMessage,
  onConfirm,
  onConfirmWithReason,
  destructive = true,
  requireText,
  requireReason = false,
  reasonLabel = "Motivo (obligatorio)",
}: ConfirmActionProps) {
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [reason, setReason] = useState("");
  const reasonId = useId();
  const action = useSettingsAction();
  const canConfirm =
    (!requireText || confirmation === requireText) &&
    (!requireReason || reason.trim().length > 0);

  return (
    <AlertDialog
      open={open}
      onOpenChange={nextOpen => {
        if (action.hasPending) return;
        setOpen(nextOpen);
        if (!nextOpen) {
          setConfirmation("");
          setReason("");
          action.clearError();
        }
      }}
    >
      <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
      <AlertDialogContent className="border-[var(--line)] bg-white">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {requireText ? (
          <label className="grid gap-2 text-sm font-medium">
            Escribe {requireText} para confirmar
            <Input
              value={confirmation}
              onChange={event => setConfirmation(event.target.value)}
              className={controlClassName}
              autoComplete="off"
              aria-label={`Escribe ${requireText} para confirmar`}
            />
          </label>
        ) : null}
        {requireReason ? (
          <label htmlFor={reasonId} className="grid gap-2 text-sm font-medium">
            {reasonLabel}
            <Input
              id={reasonId}
              value={reason}
              onChange={event => setReason(event.target.value)}
              className={controlClassName}
              maxLength={300}
              autoComplete="off"
              required
              aria-required="true"
            />
          </label>
        ) : null}
        {action.error ? <p role="alert" className="text-sm text-[var(--accent-dark)]">{action.error}</p> : null}
        <AlertDialogFooter>
          <AlertDialogCancel className="border-[var(--line)] bg-white" disabled={action.hasPending}>
            Cancelar
          </AlertDialogCancel>
          <AlertDialogAction
            className={destructive ? "bg-[var(--accent-dark)] text-white hover:bg-[var(--accent)]" : "bg-[var(--pine)] text-white"}
            disabled={!canConfirm || action.hasPending}
            onClick={async event => {
              event.preventDefault();
              const run: SettingsAction = context =>
                requireReason && onConfirmWithReason
                  ? onConfirmWithReason(reason.trim(), context)
                  : onConfirm(context);
              if (await action.execute("confirm", run, successMessage)) setOpen(false);
            }}
          >
            {action.hasPending ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
