import { useCallback, useEffect, useRef, useState } from "react";

/** Aviso efímero para acciones de interfaz (no es auditoría ni log). */
export function usePosToast() {
  const [toast, setToast] = useState("");
  const timerRef = useRef<number | null>(null);

  const notify = useCallback((message: string) => {
    setToast(message);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setToast(current => (current === message ? "" : current));
    }, 3200);
  }, []);

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  return { toast, notify };
}
