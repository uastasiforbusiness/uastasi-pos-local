import { ArrowRightLeft, ChevronRight, MapPinned, X } from "lucide-react";
import { useMemo, useState } from "react";
import { formatMoney } from "@shared/money";
import type { PaymentAllocation, PaymentMethod, Role } from "@shared/types";
import SplitPaymentDialog from "@/components/pos/SplitPaymentDialog";
import { SectionIntro } from "@/components/pos/Primitives";
import { newCommandId } from "@/lib/commandId";
import { PAYMENT_LABELS, ORDER_STATUS_LABELS } from "@/lib/posFormat";
import { orderTotalsCents } from "@/lib/posTotals";
import { trpc } from "@/lib/trpc";

function readableError(cause: unknown, fallback: string): string {
  if (!(cause instanceof Error)) return fallback;
  const stripped = cause.message.replace(/^[A-Z_]+:\s*/, "").trim();
  return stripped || cause.message || fallback;
}

export default function TablesView({
  role,
  notify,
  onOpenTable,
}: {
  role: Role;
  notify: (message: string) => void;
  onOpenTable: (tableId: string) => void;
}) {
  const tablesQuery = trpc.tables.tables.list.useQuery({ activeOnly: true }, { retry: false });
  const zonesQuery = trpc.tables.zones.list.useQuery({}, { retry: false });
  const ordersQuery = trpc.orders.list.useQuery({ openOnly: true, limit: 500 }, { retry: false });
  const registerSale = trpc.sales.register.useMutation();
  const transferMutation = trpc.tables.transfer.useMutation();
  const utils = trpc.useUtils();

  const [methods, setMethods] = useState<Record<string, PaymentMethod>>({});
  const [dialog, setDialog] = useState<{ tableId: string; totalCents: number } | null>(null);
  const [detailTableId, setDetailTableId] = useState<string | null>(null);
  const [transferFromId, setTransferFromId] = useState<string | null>(null);
  const [transferTargetId, setTransferTargetId] = useState("");
  const [transferError, setTransferError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const tables = tablesQuery.data ?? [];
  const zones = zonesQuery.data ?? [];
  const openOrders = ordersQuery.data ?? [];
  const zoneName = useMemo(
    () => new Map(zones.map(zone => [zone.id, zone.name])),
    [zones],
  );
  const tableLabel = (table: { name: string | null; number: string }) =>
    table.name?.trim() || `Mesa ${table.number}`;
  const statusOf = (table: (typeof tables)[number]) =>
    table.status ?? (openOrders.some(order => order.tableId === table.id) ? "occupied" : "free");

  const canCheckout = role === "admin" || role === "cashier";
  const canTransfer = role === "admin" || role === "cashier" || role === "waiter";

  const zoneGroups = useMemo(() => {
    const ids: string[] = [];
    for (const zone of zones) if (!ids.includes(zone.id)) ids.push(zone.id);
    for (const table of tables) if (!ids.includes(table.zoneId)) ids.push(table.zoneId);
    return ids
      .map(zoneId => ({
        zoneId,
        name: zoneName.get(zoneId) ?? zoneId,
        tables: tables.filter(table => table.zoneId === zoneId),
      }))
      .filter(group => group.tables.length > 0);
  }, [tables, zones, zoneName]);

  const detailTable = detailTableId ? tables.find(table => table.id === detailTableId) ?? null : null;
  const transferSource = transferFromId ? tables.find(table => table.id === transferFromId) ?? null : null;
  const freeTargets = transferSource
    ? tables.filter(table => table.id !== transferSource.id && statusOf(table) === "free")
    : [];

  function openTransfer(tableId: string) {
    setDetailTableId(null);
    setTransferFromId(tableId);
    setTransferTargetId("");
    setTransferError(null);
  }

  async function settleTable(
    tableId: string,
    method: PaymentMethod,
    payments?: PaymentAllocation[],
  ) {
    const tableOrders = openOrders.filter(order => order.tableId === tableId);
    if (!tableOrders.length) return notify("Esta mesa no tiene comandas pendientes de cobro.");
    setBusy(true);
    try {
      await registerSale.mutateAsync({
        commandId: newCommandId(),
        orderIds: tableOrders.map(order => order.id),
        paymentMethod: method,
        ...(method === "mixed" ? { payments } : {}),
      });
      setDialog(null);
      setDetailTableId(null);
      await utils.invalidate();
      notify("Mesa cobrada y cerrada.");
    } catch (cause) {
      notify(readableError(cause, "No se pudo cobrar la mesa."));
    } finally {
      setBusy(false);
    }
  }

  async function transfer() {
    if (!transferSource || !transferTargetId) return;
    setBusy(true);
    setTransferError(null);
    try {
      await transferMutation.mutateAsync({
        commandId: newCommandId(),
        fromTableId: transferSource.id,
        toTableId: transferTargetId,
      });
      await utils.invalidate();
      notify("Comandas transferidas a la mesa seleccionada.");
      setTransferFromId(null);
      setTransferTargetId("");
    } catch (cause) {
      const message = readableError(cause, "No se pudo transferir la comanda.");
      setTransferError(message);
      notify(message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="section-stack">
      <SectionIntro
        eyebrow="Mapa de planta"
        title="Mesas y comandas"
        description="Consulta la ocupación derivada de las comandas, abre una mesa, transfiere comandas a una mesa libre y cobra; el pago mixto conserva el desglose en centavos."
      />
      {zoneGroups.length === 0 ? (
        <div className="empty-note">No hay mesas activas configuradas.</div>
      ) : (
        <div className="table-zones">
          {zoneGroups.map(group => (
            <section key={group.zoneId} className="zone-block">
              <div className="zone-heading">
                <MapPinned size={18} />
                <h3>{group.name}</h3>
              </div>
              <div className="table-grid">
                {group.tables.map(table => {
                  const tableOrders = openOrders.filter(order => order.tableId === table.id);
                  const totals = orderTotalsCents(tableOrders);
                  const status = statusOf(table);
                  const selectedMethod = methods[table.id] ?? "cash";
                  const occupied = status === "occupied";
                  return (
                    <article
                      className={`table-card ${status}`}
                      key={table.id}
                      role={occupied ? "button" : undefined}
                      tabIndex={occupied ? 0 : undefined}
                      style={occupied ? { cursor: "pointer" } : undefined}
                      onClick={occupied ? () => setDetailTableId(table.id) : undefined}
                      onKeyDown={
                        occupied
                          ? event => {
                              if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                setDetailTableId(table.id);
                              }
                            }
                          : undefined
                      }
                    >
                      <div className="table-card-head">
                        <span className="table-state" />
                        <div>
                          <p>{occupied ? "En servicio" : "Disponible"}</p>
                          <h4>{tableLabel(table)}</h4>
                        </div>
                        <span>{table.capacity} pax</span>
                      </div>
                      {tableOrders.length ? (
                        <>
                          <div className="table-orders">
                            {tableOrders.map(order => (
                              <span key={order.id}>
                                {order.code} · {order.station === "bar" ? "Bar" : "Cocina"} ·{" "}
                                {ORDER_STATUS_LABELS[order.status]}
                              </span>
                            ))}
                          </div>
                          <div className="table-consumption">
                            <span>Consumo pendiente</span>
                            <b>{formatMoney(totals.totalCents)}</b>
                          </div>
                          {canCheckout && (
                            <div className="table-actions" onClick={event => event.stopPropagation()}>
                              <select
                                value={selectedMethod}
                                onChange={event =>
                                  setMethods({
                                    ...methods,
                                    [table.id]: event.target.value as PaymentMethod,
                                  })
                                }
                              >
                                {(["cash", "card", "transfer", "mixed"] as PaymentMethod[]).map(
                                  method => (
                                    <option key={method} value={method}>
                                      {PAYMENT_LABELS[method]}
                                    </option>
                                  ),
                                )}
                              </select>
                              <button
                                className="outline-button"
                                disabled={busy}
                                onClick={() => {
                                  if (selectedMethod === "mixed") {
                                    setDialog({ tableId: table.id, totalCents: totals.totalCents });
                                  } else {
                                    void settleTable(table.id, selectedMethod);
                                  }
                                }}
                              >
                                Cobrar
                              </button>
                            </div>
                          )}
                          {canTransfer && (
                            <div className="table-transfer" onClick={event => event.stopPropagation()}>
                              <button
                                className="tiny-button"
                                disabled={busy}
                                onClick={() => openTransfer(table.id)}
                              >
                                <ArrowRightLeft size={13} /> Transferir mesa
                              </button>
                            </div>
                          )}
                        </>
                      ) : (
                        <div className="table-empty">Sin comandas activas</div>
                      )}
                      <button
                        className="table-open-button"
                        onClick={event => {
                          event.stopPropagation();
                          onOpenTable(table.id);
                        }}
                      >
                        {occupied ? "Añadir a comanda" : "Abrir mesa"}
                        <ChevronRight size={16} />
                      </button>
                    </article>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      {detailTable && (() => {
        const tableOrders = openOrders.filter(order => order.tableId === detailTable.id);
        const totals = orderTotalsCents(tableOrders);
        const label = tableLabel(detailTable);
        return (
          <div
            className="payment-dialog-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={`Comanda de ${label}`}
          >
            <section className="payment-dialog">
              <div className="payment-dialog-head">
                <div>
                  <p className="eyebrow">Comanda abierta</p>
                  <h2>{label}</h2>
                  <span>
                    {zoneName.get(detailTable.zoneId) ?? detailTable.zoneId} · Consumo pendiente{" "}
                    <b>{formatMoney(totals.totalCents)}</b>
                  </span>
                </div>
                <button
                  className="clear-cart"
                  onClick={() => setDetailTableId(null)}
                  aria-label="Cerrar comanda de mesa"
                >
                  <X size={18} />
                </button>
              </div>
              <div className="payment-rows">
                {tableOrders.length === 0 ? (
                  <p className="empty-note">La mesa no tiene comandas abiertas.</p>
                ) : (
                  tableOrders.map(order => (
                    <div key={order.id} className="rounded-lg border border-[var(--line)] p-3">
                      <div className="flex items-center justify-between gap-2">
                        <b>{order.code}</b>
                        <span className="text-xs text-[var(--muted)]">
                          {order.station === "bar" ? "Barra" : "Cocina"} ·{" "}
                          {ORDER_STATUS_LABELS[order.status]}
                        </span>
                      </div>
                      <ul className="mt-2 space-y-1 text-xs text-[var(--muted)]">
                        {order.items.map(item => (
                          <li key={item.id}>
                            {item.qty} × {item.name}
                            {item.note ? ` · ${item.note}` : ""}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))
                )}
              </div>
              <div className="dialog-actions">
                <button
                  className="outline-button"
                  onClick={() => {
                    const tableId = detailTable.id;
                    setDetailTableId(null);
                    onOpenTable(tableId);
                  }}
                >
                  Añadir a comanda
                </button>
                {canTransfer ? (
                  <button
                    className="primary-button"
                    disabled={busy}
                    onClick={() => openTransfer(detailTable.id)}
                  >
                    <ArrowRightLeft size={15} /> Transferir mesa
                  </button>
                ) : null}
              </div>
            </section>
          </div>
        );
      })()}

      {transferSource && (
        <div
          className="payment-dialog-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`Transferir mesa ${tableLabel(transferSource)}`}
        >
          <section className="payment-dialog" style={{ width: "min(520px, 100%)" }}>
            <div className="payment-dialog-head">
              <div>
                <p className="eyebrow">Transferencia de comandas</p>
                <h2>Transferir {tableLabel(transferSource)}</h2>
                <span>Solo se muestran mesas libres activas como destino.</span>
              </div>
              <button
                className="clear-cart"
                onClick={() => {
                  setTransferFromId(null);
                  setTransferTargetId("");
                  setTransferError(null);
                }}
                aria-label="Cerrar transferencia"
              >
                <X size={18} />
              </button>
            </div>
            <div className="mt-4 space-y-3">
              {freeTargets.length === 0 ? (
                <p className="empty-note">No hay mesas libres disponibles para recibir la comanda.</p>
              ) : (
                <label className="block space-y-1 text-xs">
                  <span className="text-[var(--muted)]">Mesa destino</span>
                  <select
                    className="field-control"
                    value={transferTargetId}
                    onChange={event => {
                      setTransferTargetId(event.target.value);
                      setTransferError(null);
                    }}
                  >
                    <option value="">Selecciona una mesa libre</option>
                    {freeTargets.map(candidate => (
                      <option key={candidate.id} value={candidate.id}>
                        {tableLabel(candidate)} · {zoneName.get(candidate.zoneId) ?? candidate.zoneId} ·{" "}
                        {candidate.capacity} pax
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {transferError ? (
                <p
                  role="alert"
                  className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700"
                >
                  {transferError}
                </p>
              ) : null}
            </div>
            <div className="dialog-actions mt-5">
              <button
                className="outline-button"
                disabled={busy}
                onClick={() => {
                  setTransferFromId(null);
                  setTransferTargetId("");
                  setTransferError(null);
                }}
              >
                Cancelar
              </button>
              <button
                className="primary-button"
                disabled={busy || !transferTargetId || freeTargets.length === 0}
                onClick={() => void transfer()}
              >
                {busy ? "Transfiriendo…" : "Transferir"}
              </button>
            </div>
          </section>
        </div>
      )}

      {dialog && (
        <SplitPaymentDialog
          title="Cobro dividido de mesa"
          totalCents={dialog.totalCents}
          busy={busy}
          onClose={() => setDialog(null)}
          onConfirm={payments => void settleTable(dialog.tableId, "mixed", payments)}
        />
      )}
    </div>
  );
}
