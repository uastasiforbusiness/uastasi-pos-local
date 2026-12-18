import { Banknote, ClipboardList, DoorOpen, ReceiptText } from "lucide-react";
import { useState } from "react";
import { formatMoney, sumCents } from "@shared/money";
import type { Shift } from "@shared/types";
import { SectionIntro } from "@/components/pos/Primitives";
import { newCommandId } from "@/lib/commandId";
import { formatDateTime, parsePesosToCents, PAYMENT_LABELS } from "@/lib/posFormat";
import { trpc } from "@/lib/trpc";

export default function CashView({ notify }: { notify: (message: string) => void }) {
  const currentQuery = trpc.cash.current.useQuery(undefined, { retry: false });
  const shiftsQuery = trpc.cash.shifts.useQuery({ limit: 50 }, { retry: false });
  const salesQuery = trpc.sales.list.useQuery({ limit: 12 }, { retry: false });
  const openShift = trpc.cash.open.useMutation();
  const utils = trpc.useUtils();

  const [opening, setOpening] = useState("0");
  const [busy, setBusy] = useState(false);
  const shift = currentQuery.data ?? null;
  const shifts = shiftsQuery.data ?? [];
  const closedShifts = shifts.filter(item => item.status === "closed");
  const sales = salesQuery.data ?? [];

  async function openCash() {
    const cents = parsePesosToCents(opening);
    if (cents === null || cents < 0) return notify("Fondo inicial inválido.");
    setBusy(true);
    try {
      await openShift.mutateAsync({ commandId: newCommandId(), openingFloatCents: cents });
      await utils.invalidate();
      notify("Caja abierta.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "No se pudo abrir la caja.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="section-stack">
      <SectionIntro
        eyebrow="Control de efectivo"
        title="Caja y turnos"
        description="El corte lo calcula el servidor con las ventas en efectivo y los movimientos registrados durante el turno."
      />
      {!shift ? (
        <section className="cash-open-card">
          <DoorOpen size={30} />
          <div>
            <h3>No hay una caja abierta</h3>
            <p>Abre el turno con el fondo inicial para comenzar a cobrar.</p>
          </div>
          <div className="inline-form">
            <input
              className="field-control"
              value={opening}
              onChange={event => setOpening(event.target.value)}
              inputMode="decimal"
              aria-label="Fondo inicial en pesos"
            />
            <button className="primary-button compact" disabled={busy} onClick={() => void openCash()}>
              Abrir turno
            </button>
          </div>
        </section>
      ) : (
        <OpenShiftPanel shift={shift} notify={notify} />
      )}

      <section className="panel-card cash-history">
        <h3>
          <ReceiptText size={18} /> Tickets recientes
        </h3>
        <div className="sales-list">
          {sales.map(sale => (
            <div key={sale.id}>
              <p>
                <b>{sale.code}</b>
                <small>
                  {formatDateTime(sale.createdAt)} · {PAYMENT_LABELS[sale.paymentMethod]}
                </small>
              </p>
              <div className="sale-actions">
                <b>{formatMoney(sale.totalCents)}</b>
                <span className="soft-label">Impresión en cola del servidor</span>
              </div>
            </div>
          ))}
          {!sales.length && <p className="muted-copy">Aún no hay tickets cobrados en esta caja.</p>}
        </div>
      </section>

      <section className="panel-card cash-history">
        <h3>
          <ClipboardList size={18} /> Historial de cortes
        </h3>
        <div className="cut-list">
          {closedShifts.map(item => {
            const expected = item.expectedCashCents;
            const difference = item.differenceCents;
            return (
              <div key={item.id}>
                <p>
                  <b>{item.code}</b>
                  <small>
                    Apertura {formatDateTime(item.openedAt)} · Cierre{" "}
                    {item.closedAt ? formatDateTime(item.closedAt) : "—"}
                  </small>
                </p>
                <span>
                  Esperado {expected === null ? "—" : formatMoney(expected)} · Contado{" "}
                  {item.countedCashCents === null ? "—" : formatMoney(item.countedCashCents)}
                </span>
                <strong className={difference === 0 ? "cut-balanced" : "cut-difference"}>
                  {difference === null
                    ? "—"
                    : difference === 0
                      ? "Cuadrada"
                      : `Diferencia ${formatMoney(difference)}`}
                </strong>
              </div>
            );
          })}
          {!closedShifts.length && (
            <p className="muted-copy">
              Aún no hay cortes cerrados. Al cerrar un turno aparecerá aquí.
            </p>
          )}
        </div>
      </section>
    </div>
  );
}

function OpenShiftPanel({
  shift,
  notify,
}: {
  shift: Shift;
  notify: (message: string) => void;
}) {
  const movementsQuery = trpc.cash.movements.useQuery({ shiftId: shift.id }, { retry: false });
  const expectedQuery = trpc.cash.expected.useQuery({ shiftId: shift.id }, { retry: false });
  const shiftSalesQuery = trpc.sales.list.useQuery(
    { shiftId: shift.id, limit: 1000 },
    { retry: false },
  );
  const addMovement = trpc.cash.addMovement.useMutation();
  const closeShift = trpc.cash.close.useMutation();
  const utils = trpc.useUtils();

  const [move, setMove] = useState<{ type: "in" | "out"; amount: string; reason: string }>({
    type: "out",
    amount: "",
    reason: "",
  });
  const [counted, setCounted] = useState("");
  const [busy, setBusy] = useState(false);

  const movements = movementsQuery.data ?? [];
  const sales = shiftSalesQuery.data ?? [];
  const cashSalesCents = sumCents(
    sales.flatMap(sale =>
      sale.payments.filter(payment => payment.method === "cash").map(payment => payment.amountCents),
    ),
  );
  const expectedCents = expectedQuery.data?.expectedCents ?? null;

  async function registerMovement() {
    const amountCents = parsePesosToCents(move.amount);
    if (amountCents === null || amountCents <= 0) return notify("Monto de movimiento inválido.");
    if (!move.reason.trim()) return notify("El motivo del movimiento es obligatorio.");
    setBusy(true);
    try {
      await addMovement.mutateAsync({
        commandId: newCommandId(),
        type: move.type,
        amountCents,
        reason: move.reason.trim(),
      });
      setMove({ type: "out", amount: "", reason: "" });
      await utils.invalidate();
      notify("Movimiento registrado.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "No se pudo registrar el movimiento.");
    } finally {
      setBusy(false);
    }
  }

  async function closeCash() {
    const countedCents = parsePesosToCents(counted);
    if (countedCents === null || countedCents < 0) return notify("Efectivo contado inválido.");
    setBusy(true);
    try {
      await closeShift.mutateAsync({ commandId: newCommandId(), countedCashCents: countedCents });
      setCounted("");
      await utils.invalidate();
      notify("Turno cerrado y diferencia registrada.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "No se pudo cerrar el turno.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="cash-summary">
        <article>
          <span>Turno</span>
          <b>{shift.code}</b>
          <small>Abierto {formatDateTime(shift.openedAt)}</small>
        </article>
        <article>
          <span>Fondo inicial</span>
          <b>{formatMoney(shift.openingFloatCents)}</b>
          <small>Registrado al abrir</small>
        </article>
        <article>
          <span>Ventas en efectivo</span>
          <b>{formatMoney(cashSalesCents)}</b>
          <small>{sales.length} tickets en el turno</small>
        </article>
        <article className="highlight">
          <span>Efectivo esperado</span>
          <b>{expectedCents === null ? "…" : formatMoney(expectedCents)}</b>
          <small>Calculado por el servidor</small>
        </article>
      </div>
      <div className="cash-columns">
        <section className="panel-card">
          <h3>
            <Banknote size={18} /> Movimiento de caja
          </h3>
          <div className="movement-form">
            <select
              className="field-control"
              value={move.type}
              onChange={event => setMove({ ...move, type: event.target.value as "in" | "out" })}
            >
              <option value="out">Salida de caja</option>
              <option value="in">Entrada de caja</option>
            </select>
            <input
              className="field-control"
              value={move.amount}
              onChange={event => setMove({ ...move, amount: event.target.value })}
              placeholder="Monto"
              inputMode="decimal"
            />
            <input
              className="field-control"
              value={move.reason}
              onChange={event => setMove({ ...move, reason: event.target.value })}
              placeholder="Motivo"
            />
            <button
              className="outline-button"
              disabled={busy}
              onClick={() => void registerMovement()}
            >
              Registrar
            </button>
          </div>
          <div className="movement-list">
            {movements.map(item => (
              <div key={item.id}>
                <span className={`movement-type ${item.type}`}>
                  {item.type === "in" ? "Entrada" : "Salida"}
                </span>
                <p>
                  {item.reason}
                  <small>{formatDateTime(item.createdAt)}</small>
                </p>
                <b>
                  {item.type === "in" ? "+" : "−"}
                  {formatMoney(item.amountCents)}
                </b>
              </div>
            ))}
            {!movements.length && <p className="muted-copy">Aún no hay movimientos en este turno.</p>}
          </div>
        </section>
        <section className="panel-card close-shift">
          <h3>
            <ReceiptText size={18} /> Corte de caja
          </h3>
          <p>
            El esperado es{" "}
            <b>{expectedCents === null ? "…" : formatMoney(expectedCents)}</b>. Cuenta el efectivo físico
            y registra el cierre.
          </p>
          <input
            className="field-control"
            value={counted}
            onChange={event => setCounted(event.target.value)}
            placeholder="Efectivo contado"
            inputMode="decimal"
          />
          <button
            className="primary-button full"
            disabled={busy}
            onClick={() => void closeCash()}
          >
            Cerrar turno
          </button>
        </section>
      </div>
    </>
  );
}
