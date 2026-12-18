import { ChevronRight, MapPinned } from "lucide-react";
import { useMemo, useState } from "react";
import { formatMoney } from "@shared/money";
import type { PaymentAllocation, PaymentMethod, Role } from "@shared/types";
import SplitPaymentDialog from "@/components/pos/SplitPaymentDialog";
import { SectionIntro } from "@/components/pos/Primitives";
import { newCommandId } from "@/lib/commandId";
import { PAYMENT_LABELS, ORDER_STATUS_LABELS } from "@/lib/posFormat";
import { orderTotalsCents } from "@/lib/posTotals";
import { requestPos } from "@/lib/posSocket";
import { trpc } from "@/lib/trpc";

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
  const utils = trpc.useUtils();

  const [methods, setMethods] = useState<Record<string, PaymentMethod>>({});
  const [transferTargets, setTransferTargets] = useState<Record<string, string>>({});
  const [dialog, setDialog] = useState<{ tableId: string; totalCents: number } | null>(null);
  const [busy, setBusy] = useState(false);

  const tables = tablesQuery.data ?? [];
  const zones = zonesQuery.data ?? [];
  const openOrders = ordersQuery.data ?? [];
  const zoneName = useMemo(
    () => new Map(zones.map(zone => [zone.id, zone.name])),
    [zones],
  );

  const canCheckout = role === "admin" || role === "cashier";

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
      await utils.invalidate();
      notify("Mesa cobrada y cerrada.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "No se pudo cobrar la mesa.");
    } finally {
      setBusy(false);
    }
  }

  async function transfer(fromTableId: string, toTableId: string) {
    if (!toTableId) return;
    setBusy(true);
    try {
      await requestPos("table:transfer", { fromTableId, toTableId });
      await utils.invalidate();
      notify("Comandas transferidas a la mesa seleccionada.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "No se pudo transferir la comanda.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="section-stack">
      <SectionIntro
        eyebrow="Mapa de planta"
        title="Mesas y comandas"
        description="Abre, transfiere y cobra mesas; el pago mixto conserva el desglose en centavos de efectivo y tarjeta."
      />
      <div className="table-zones">
        {Array.from(new Set(tables.map(table => table.zoneId))).map(zoneId => (
          <section key={zoneId} className="zone-block">
            <div className="zone-heading">
              <MapPinned size={18} />
              <h3>{zoneName.get(zoneId) ?? zoneId}</h3>
            </div>
            <div className="table-grid">
              {tables
                .filter(table => table.zoneId === zoneId)
                .map(table => {
                  const tableOrders = openOrders.filter(order => order.tableId === table.id);
                  const totals = orderTotalsCents(tableOrders);
                  const status = table.status ?? (tableOrders.length ? "occupied" : "free");
                  const freeTables = tables.filter(
                    candidate =>
                      candidate.id !== table.id && (candidate.status ?? "free") === "free",
                  );
                  const selectedMethod = methods[table.id] ?? "cash";
                  return (
                    <article className={`table-card ${status}`} key={table.id}>
                      <div className="table-card-head">
                        <span className="table-state" />
                        <div>
                          <p>{status === "occupied" ? "En servicio" : "Disponible"}</p>
                          <h4>{table.name ?? `Mesa ${table.number}`}</h4>
                        </div>
                        <span>{table.capacity} pax</span>
                      </div>
                      {tableOrders.length ? (
                        <>
                          <div className="table-orders">
                            {tableOrders.map(order => (
                              <span key={order.id}>
                                {order.station === "bar" ? "Bar" : "Cocina"} ·{" "}
                                {ORDER_STATUS_LABELS[order.status]}
                              </span>
                            ))}
                          </div>
                          <div className="table-consumption">
                            <span>Consumo pendiente</span>
                            <b>{formatMoney(totals.totalCents)}</b>
                          </div>
                          {canCheckout && (
                            <div className="table-actions">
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
                          {freeTables.length > 0 && (
                            <div className="table-transfer">
                              <select
                                value={transferTargets[table.id] ?? ""}
                                onChange={event =>
                                  setTransferTargets({
                                    ...transferTargets,
                                    [table.id]: event.target.value,
                                  })
                                }
                              >
                                <option value="">Mover a mesa libre</option>
                                {freeTables.map(candidate => (
                                  <option key={candidate.id} value={candidate.id}>
                                    {candidate.name ?? `Mesa ${candidate.number}`} ·{" "}
                                    {zoneName.get(candidate.zoneId) ?? candidate.zoneId}
                                  </option>
                                ))}
                              </select>
                              <button
                                className="tiny-button"
                                disabled={!transferTargets[table.id] || busy}
                                onClick={() =>
                                  void transfer(table.id, transferTargets[table.id]!)
                                }
                              >
                                Transferir
                              </button>
                            </div>
                          )}
                        </>
                      ) : (
                        <div className="table-empty">Sin comandas activas</div>
                      )}
                      <button className="table-open-button" onClick={() => onOpenTable(table.id)}>
                        {status === "occupied" ? "Añadir a comanda" : "Abrir mesa"}
                        <ChevronRight size={16} />
                      </button>
                    </article>
                  );
                })}
            </div>
          </section>
        ))}
      </div>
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
