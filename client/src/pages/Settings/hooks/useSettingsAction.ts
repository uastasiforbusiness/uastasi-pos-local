import { useState } from "react";
import { toast } from "sonner";

import type { SettingsAction } from "../contracts";

/** Ejecuta comandos puntuales sin persistir resultado operativo en el cliente. */
export function useSettingsAction() {
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function execute(key: string, action: SettingsAction, successMessage: string) {
    if (pendingKey) return false;
    setPendingKey(key);
    setError(null);
    try {
      await action({ commandId: crypto.randomUUID() });
      toast.success(successMessage);
      return true;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "No se pudo completar la acción.";
      setError(message);
      toast.error(message);
      return false;
    } finally {
      setPendingKey(null);
    }
  }

  return {
    execute,
    error,
    clearError: () => setError(null),
    isPending: (key: string) => pendingKey === key,
    hasPending: pendingKey !== null,
  };
}
