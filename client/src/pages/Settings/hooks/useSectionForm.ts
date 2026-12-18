import { useEffect, useState, type FormEvent, type InvalidEvent } from "react";
import { toast } from "sonner";

import type { SettingsMutation } from "../contracts";

interface UseSectionFormOptions {
  successMessage: string;
  externalPending?: boolean;
}

/**
 * Borrador efímero de formulario. No valida reglas de negocio: sólo refleja
 * validación HTML y errores del adaptador; Zod y dominio permanecen fuera.
 */
export function useSectionForm<T extends object>(
  initialValue: T,
  onSave: SettingsMutation<T>,
  { successMessage, externalPending = false }: UseSectionFormOptions,
) {
  const [draft, setDraft] = useState(initialValue);
  const [dirty, setDirty] = useState(false);
  const [isValid, setIsValid] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string | undefined>>({});

  useEffect(() => {
    setDraft(initialValue);
    setDirty(false);
    setError(null);
    setFieldErrors({});
    setIsValid(true);
  }, [initialValue]);

  function update(patch: Partial<T>) {
    setDraft(current => ({ ...current, ...patch }));
    setDirty(true);
    setError(null);
    const changedKeys = Object.keys(patch);
    if (changedKeys.length > 0) {
      setFieldErrors(current => {
        const next = { ...current };
        for (const key of changedKeys) next[key] = undefined;
        return next;
      });
    }
  }

  function reset() {
    setDraft(initialValue);
    setDirty(false);
    setError(null);
    setFieldErrors({});
    setIsValid(true);
  }

  function handleInvalid(event: InvalidEvent<HTMLFormElement>) {
    event.preventDefault();
    const field = event.target as unknown as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    if (field.name) {
      setFieldErrors(current => ({ ...current, [field.name]: field.validationMessage }));
    }
    setIsValid(false);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!event.currentTarget.checkValidity() || pending || externalPending) return;

    setPending(true);
    setError(null);
    try {
      await onSave(draft, { commandId: crypto.randomUUID() });
      setDirty(false);
      toast.success(successMessage);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "No se pudo guardar la configuración.";
      setError(message);
      toast.error(message);
    } finally {
      setPending(false);
    }
  }

  return {
    draft,
    update,
    reset,
    dirty,
    pending: pending || externalPending,
    error,
    fieldErrors,
    formProps: {
      onSubmit: submit,
      onInvalid: handleInvalid,
      onInput: (event: FormEvent<HTMLFormElement>) => {
        setIsValid(event.currentTarget.checkValidity());
      },
    },
    isValid,
  };
}
