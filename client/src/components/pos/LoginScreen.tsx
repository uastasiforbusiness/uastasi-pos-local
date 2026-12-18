import { ChevronRight, Soup } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";

export default function LoginScreen({
  connected,
  message,
  onSubmit,
}: {
  connected: boolean;
  message?: string;
  onSubmit: (pin: string) => Promise<void>;
}) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await onSubmit(pin);
      setPin("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo iniciar sesión.");
      setPin("");
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (pin.length === 4 && !busy) void submit();
    // El PIN de cuatro dígitos dispara el login automático; `submit` se recrea con el estado actual.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pin]);

  const pad = (value: string) => {
    if (value === "clear") return setPin("");
    if (value === "back") return setPin(current => current.slice(0, -1));
    setPin(current => `${current}${value}`.slice(0, 4));
  };

  const shownMessage = error || message;

  return (
    <div className="login-layout">
      <div className="login-art">
        <div className="soft-orb orb-a" />
        <div className="soft-orb orb-b" />
        <div className="login-copy">
          <div className="brand-mark large">
            <Soup size={30} />
          </div>
          <p className="eyebrow light">UastasiProject POS</p>
          <h1>El restaurante, conectado en una sola red.</h1>
          <p>Operación local para caja, mesas, cocina, bar y delivery. Sin depender de Internet.</p>
          <div className="login-connect">
            <span className={connected ? "signal on" : "signal"} />
            {connected ? "Servidor local disponible" : "Conectando al servidor local"}
          </div>
        </div>
      </div>
      <section className="pin-card">
        <div className="pin-heading">
          <span>ACCESO DE PERSONAL</span>
          <h2>Ingresa tu PIN</h2>
          <p>Tu asistencia inicia automáticamente al acceder.</p>
        </div>
        <form onSubmit={submit}>
          <input
            className="pin-input"
            type="password"
            inputMode="numeric"
            maxLength={4}
            value={pin}
            onChange={event => setPin(event.target.value.replace(/\D/g, "").slice(0, 4))}
            aria-label="PIN de cuatro dígitos"
            autoFocus
          />
          <div className="pin-dots">
            {[0, 1, 2, 3].map(index => (
              <i key={index} className={pin.length > index ? "filled" : ""} />
            ))}
          </div>
          <div className="pin-pad">
            {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map(number => (
              <button type="button" key={number} onClick={() => pad(number)}>
                {number}
              </button>
            ))}
            <button type="button" className="alt" onClick={() => pad("clear")}>
              C
            </button>
            <button type="button" onClick={() => pad("0")}>
              0
            </button>
            <button type="button" className="alt" onClick={() => pad("back")}>
              ←
            </button>
          </div>
          <button type="submit" className="primary-button full" disabled={busy}>
            Entrar al sistema <ChevronRight size={18} />
          </button>
        </form>
        {shownMessage && <p className="form-error">{shownMessage}</p>}
        <p className="login-help">
          Si es una instalación nueva, el administrador debe configurar y resguardar los PINes del personal antes de
          iniciar operación.
        </p>
      </section>
    </div>
  );
}
