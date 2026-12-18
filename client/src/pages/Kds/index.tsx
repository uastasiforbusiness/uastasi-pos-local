import { ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import type { OrderStatus, Station } from "@shared/types";
import { SectionIntro } from "@/components/pos/Primitives";
import { newCommandId } from "@/lib/commandId";
import { minutesSince } from "@/lib/posFormat";
import { acknowledgeKds, sendKdsHeartbeat } from "@/lib/posSocket";
import { snapshotSettings, type PosSnapshot } from "@/lib/posSnapshot";
import { trpc } from "@/lib/trpc";

const COLUMNS: Array<{ status: OrderStatus; title: string; icon: string }> = [
  { status: "pending", title: "Pendientes", icon: "⌛" },
  { status: "preparing", title: "En preparación", icon: "🔥" },
  { status: "ready", title: "Listas", icon: "🛎" },
];

const NEXT_STATUS: Partial<Record<OrderStatus, OrderStatus>> = {
  pending: "preparing",
  preparing: "ready",
  ready: "delivered",
};

const NEXT_LABEL: Partial<Record<OrderStatus, string>> = {
  pending: "Iniciar preparación",
  preparing: "Marcar listo",
  ready: "Entregar",
};

export default function KdsView({
  snapshot,
  notify,
}: {
  snapshot: PosSnapshot | null;
  notify: (message: string) => void;
}) {
  const kdsQuery = trpc.kds.list.useQuery({ limit: 200 }, { retry: false });
  const updateStatus = trpc.kds.updateStatus.useMutation();
  const utils = trpc.useUtils();
  const settings = snapshotSettings(snapshot);

  const [stationFilter, setStationFilter] = useState<"all" | Station>("all");
  const [clockTick, setClockTick] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setClockTick(tick => tick + 1), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // Heartbeat explícito cada 30 s para que Caja sepa que esta estación sigue viva (F3-03).
  useEffect(() => {
    const beat = () => {
      void sendKdsHeartbeat().catch(() => undefined);
    };
    beat();
    const timer = window.setInterval(beat, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const seq = snapshot?.seq;
    if (typeof seq !== "number" || !kdsQuery.isSuccess || kdsQuery.isFetching) return;
    void acknowledgeKds(seq).catch(() => undefined);
  }, [snapshot?.seq, kdsQuery.isSuccess, kdsQuery.isFetching, kdsQuery.dataUpdatedAt]);

  const stations = [
    settings.features.kitchenStation ? "kitchen" : null,
    settings.features.barStation ? "bar" : null,
  ].filter(Boolean) as Station[];

  const visible = (kdsQuery.data ?? []).filter(
    order =>
      stations.includes(order.station) &&
      ["pending", "preparing", "ready"].includes(order.status) &&
      (stationFilter === "all" || order.station === stationFilter),
  );

  const stationTitle =
    settings.features.kitchenStation && settings.features.barStation
      ? "Cocina y bar"
      : settings.features.barStation
        ? "Bar"
        : "Cocina";

  async function advance(orderId: string, next: OrderStatus) {
    setBusyId(orderId);
    try {
      await updateStatus.mutateAsync({ commandId: newCommandId(), orderId, status: next });
      await utils.invalidate();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "No se pudo actualizar la comanda.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="section-stack">
      <div className="kds-head">
        <SectionIntro
          eyebrow="Kitchen Display System"
          title={stationTitle}
          description="Cada cambio se comparte al instante con meseros, caja y reparto."
        />
        <div className="station-filter">
          <button
            className={stationFilter === "all" ? "selected" : ""}
            onClick={() => setStationFilter("all")}
          >
            Todo
          </button>
          {settings.features.kitchenStation && (
            <button
              className={stationFilter === "kitchen" ? "selected" : ""}
              onClick={() => setStationFilter("kitchen")}
            >
              Cocina
            </button>
          )}
          {settings.features.barStation && (
            <button
              className={stationFilter === "bar" ? "selected" : ""}
              onClick={() => setStationFilter("bar")}
            >
              Bar
            </button>
          )}
        </div>
      </div>
      <div className="kds-board" data-clock={clockTick}>
        {COLUMNS.map(column => {
          const columnOrders = visible.filter(order => order.status === column.status);
          return (
            <section className="kds-column" key={column.status}>
              <div className="kds-column-head">
                <span>{column.icon}</span>
                <h3>{column.title}</h3>
                <b>{columnOrders.length}</b>
              </div>
              <div className="kds-list">
                {columnOrders.map(order => {
                  const next = NEXT_STATUS[order.status];
                  return (
                    <article className={`kds-ticket ${order.station}`} key={order.id}>
                      <div className="ticket-top">
                        <div>
                          <span className="station-pill">
                            {order.station === "bar" ? "BAR" : "COCINA"}
                          </span>
                          <h4>{order.code}</h4>
                        </div>
                        <span className="timer">{minutesSince(order.createdAt)}</span>
                      </div>
                      <p className="ticket-context">
                        {order.origin === "table" ? order.tableName : order.customerName} ·{" "}
                        {order.origin === "delivery"
                          ? "Delivery"
                          : order.origin === "pickup"
                            ? "Retiro"
                            : order.origin === "direct"
                              ? "Mostrador"
                              : "Mesa"}
                      </p>
                      <ul>
                        {order.items.map(item => (
                          <li key={item.id}>
                            <b>{item.qty}×</b>
                            {item.name}
                            {item.note && <small>{item.note}</small>}
                          </li>
                        ))}
                      </ul>
                      {order.note && <p className="ticket-note">{order.note}</p>}
                      {next && (
                        <button
                          className="primary-button ticket-action"
                          disabled={busyId === order.id}
                          onClick={() => void advance(order.id, next)}
                        >
                          {NEXT_LABEL[order.status]}
                          <ChevronRight size={16} />
                        </button>
                      )}
                    </article>
                  );
                })}
                {!columnOrders.length && (
                  <div className="empty-column">No hay comandas en esta etapa.</div>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
