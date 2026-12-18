import { X } from "lucide-react";
import { useState } from "react";
import { formatMoney, fromCents, sumCents } from "@shared/money";
import type { PaymentAllocation, PaymentMethod } from "@shared/types";
import { parsePesosToCents } from "@/lib/posFormat";

type AllocationMethod = Exclude<PaymentMethod, "mixed">;

type PaymentRow = {
  method: AllocationMethod;
  amount: string;
  label: string;
};

export default function SplitPaymentDialog({
  title,
  totalCents,
  busy = false,
  onClose,
  onConfirm,
}: {
  title: string;
  totalCents: number;
  busy?: boolean;
  onClose: () => void;
  onConfirm: (payments: PaymentAllocation[]) => void;
}) {
  const [rows, setRows] = useState<PaymentRow[]>([
    { method: "cash", amount: String(fromCents(totalCents)), label: "Persona 1" },
  ]);

  const rowCents = rows.map(row => parsePesosToCents(row.amount) ?? 0);
  const paidCents = sumCents(rowCents);
  const remainingCents = totalCents - paidCents;

  const change = (index: number, field: keyof PaymentRow, value: string) =>
    setRows(current =>
      current.map((row, rowIndex) => (rowIndex === index ? { ...row, [field]: value } : row)),
    );

  const addRow = () =>
    setRows(current => [
      ...current,
      {
        method: "card",
        amount: String(fromCents(Math.max(0, remainingCents))),
        label: `Persona ${current.length + 1}`,
      },
    ]);

  const removeRow = (index: number) =>
    setRows(current => (current.length > 1 ? current.filter((_, rowIndex) => rowIndex !== index) : current));

  const valid =
    rows.length > 0 &&
    rows.every((row, index) => row.label.trim().length > 0 && rowCents[index] > 0) &&
    remainingCents === 0;

  const confirm = () =>
    onConfirm(
      rows.map((row, index) => ({
        method: row.method,
        amountCents: rowCents[index]!,
        label: row.label.trim(),
      })),
    );

  return (
    <div className="payment-dialog-backdrop" role="dialog" aria-modal="true" aria-label={title}>
      <section className="payment-dialog">
        <div className="payment-dialog-head">
          <div>
            <p className="eyebrow">Cobro seguro</p>
            <h2>{title}</h2>
            <span>
              Total a cobrar <b>{formatMoney(totalCents)}</b>
            </span>
          </div>
          <button className="clear-cart" onClick={onClose} aria-label="Cerrar cobro dividido">
            <X size={18} />
          </button>
        </div>
        <div className="payment-rows">
          {rows.map((row, index) => (
            <div className="payment-row" key={index}>
              <input
                className="field-control"
                value={row.label}
                onChange={event => change(index, "label", event.target.value)}
                placeholder={`Persona ${index + 1}`}
              />
              <select
                className="field-control"
                value={row.method}
                onChange={event =>
                  change(index, "method", event.target.value as AllocationMethod)
                }
              >
                <option value="cash">Efectivo</option>
                <option value="card">Tarjeta</option>
                <option value="transfer">Transferencia</option>
              </select>
              <input
                className="field-control"
                value={row.amount}
                onChange={event => change(index, "amount", event.target.value)}
                inputMode="decimal"
              />
              <button
                className="tiny-button danger"
                disabled={rows.length === 1}
                onClick={() => removeRow(index)}
              >
                Quitar
              </button>
            </div>
          ))}
        </div>
        <div className="payment-balance">
          <span>
            Registrado <b>{formatMoney(paidCents)}</b>
          </span>
          <strong className={remainingCents === 0 ? "balanced" : "pending"}>
            {remainingCents === 0 ? "Total cuadrado" : `Faltan ${formatMoney(remainingCents)}`}
          </strong>
        </div>
        <div className="dialog-actions">
          <button className="outline-button" onClick={addRow}>
            Añadir aportación
          </button>
          <button className="primary-button" disabled={!valid || busy} onClick={confirm}>
            Confirmar cobro
          </button>
        </div>
      </section>
    </div>
  );
}
