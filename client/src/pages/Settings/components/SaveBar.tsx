import { AlertCircle, LoaderCircle, RotateCcw, Save } from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

interface SaveBarProps {
  dirty: boolean;
  disabled?: boolean;
  isSaving: boolean;
  error?: string | null;
  onReset: () => void;
}

export function SaveBar({ dirty, disabled, isSaving, error, onReset }: SaveBarProps) {
  return (
    <div className="space-y-3 border-t border-[var(--line)] pt-4">
      {error ? (
        <Alert variant="destructive" className="border-[var(--rose)] bg-white">
          <AlertCircle aria-hidden="true" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-col-reverse items-stretch justify-between gap-3 sm:flex-row sm:items-center">
        <p aria-live="polite" className="text-xs text-[var(--muted)]">
          {dirty ? "Hay cambios sin guardar." : "No hay cambios pendientes."}
        </p>
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            className="border-[var(--line)] bg-white"
            onClick={onReset}
            disabled={!dirty || isSaving}
          >
            <RotateCcw aria-hidden="true" />
            Descartar
          </Button>
          <Button
            type="submit"
            className="bg-[var(--pine)] text-white hover:bg-[var(--pine)]/90"
            disabled={!dirty || disabled || isSaving}
          >
            {isSaving ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Save aria-hidden="true" />}
            {isSaving ? "Guardando…" : "Guardar cambios"}
          </Button>
        </div>
      </div>
    </div>
  );
}
