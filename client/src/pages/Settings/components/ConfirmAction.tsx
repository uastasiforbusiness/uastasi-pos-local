import { useState, type ReactElement } from "react";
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

import type { SettingsAction } from "../contracts";
import { useSettingsAction } from "../hooks/useSettingsAction";
import { controlClassName } from "./FormField";

interface ConfirmActionProps {
  trigger: ReactElement;
  title: string;
  description: string;
  confirmLabel: string;
  successMessage: string;
  onConfirm: SettingsAction;
  destructive?: boolean;
  requireText?: string;
}

/** AlertDialog conserva foco, Enter y Escape; la promesa evita cierres optimistas. */
export function ConfirmAction({
  trigger,
  title,
  description,
  confirmLabel,
  successMessage,
  onConfirm,
  destructive = true,
  requireText,
}: ConfirmActionProps) {
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const action = useSettingsAction();
  const canConfirm = !requireText || confirmation === requireText;

  return (
    <AlertDialog
      open={open}
      onOpenChange={nextOpen => {
        if (action.hasPending) return;
        setOpen(nextOpen);
        if (!nextOpen) {
          setConfirmation("");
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
              if (await action.execute("confirm", onConfirm, successMessage)) setOpen(false);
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
