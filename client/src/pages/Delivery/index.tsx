import { ChevronRight, MapPinned, Truck, WalletCards } from "lucide-react";
import { useMemo, useState } from "react";
import { formatMoney, fromCents, sumCents } from "@shared/money";
import type { Delivery, DeliveryStatus, Role } from "@shared/types";
import SplitPaymentDialog from "@/components/pos/SplitPaymentDialog";
import { Metric, SectionIntro } from "@/components/pos/Primitives";
import { PAYMENT_LABELS, DELIVERY_STATUS_LABELS, minutesSince } from "@/lib/posFormat";
import { countOrderItems, orderTotalsCents } from "@/lib/posTotals";
import {
  deliveriesFromSnapshot,
  employeesFromSnapshot,
  ordersFromSnapshot,
  type PosSnapshot,
} from "@/lib/posSnapshot";
import { requestPos } from "@/lib/posSocket";
import { trpc } from "@/lib/trpc";

const NEXT_DELIVERY_STATUS: Partial<Record<DeliveryStatus, DeliveryStatus>> = {
  received: "preparing",
  preparing: "ready",
  ready: "on_route",
  on_route: "delivered",
};

export default function DeliveryView({
  session,
  snapshot,
  notify,
  refreshSnapshot,
}: {
  session: { token: string; employee: { id: string; name: string; role: Role; active: boolean } };
  snapshot: PosSnapshot | null;
  notify: (message: string) => void;
  refreshSnapshot: () => void;
}) {
  const role = session.employee.role;
  const isAdmin = role === "admin";
  const isCourier = role === "courier";
  const zonesQuery = trpc.delivery.deliveryZones.list.useQuery(undefined, {
    enabled: isAdmin,
    retry: false,
  });
  const utils = trpc.useUtils();

  const deliveries = useMemo(() => deliveriesFromSnapshot(snapshot), [snapshot]);
  const orders = useMemo(() => ordersFromSnapshot(snapshot), [snapshot]);
  const couriers = useMemo(
    () =>
      employeesFromSnapshot(snapshot).filter(
        employee => employee.role === "courier" && employee.active,
      ),
    [snapshot],
  );
  const visibleDeliveries = isCourier
    ? deliveries.filter(delivery => delivery.courierId === session.employee.id)
    : deliveries;

  const [methods, setMethods] = useState<Record<string, "cash" | "card" | "transfer">>({});
  const [dialog, setDialog] = useState<{ deliveryId: string; totalCents: number } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const deliveryOrders = (delivery: Delivery) =>
    orders.filter(
      order =>
        order.deliveryId === delivery.id &&
        order.paymentStatus === "unpaid" &&
        order.status !== "cancelled",
    );
  const deliveryTotalCents = (delivery: Delivery) =>
    orderTotalsCents(deliveryOrders(delivery)).totalCents + delivery.feeCents;

  const active = visibleDeliveries.filter(
    delivery => !["delivered", "cancelled"].includes(delivery.status),
  );
  const pendingTotalCents = sumCents(
    visibleDeliveries
      .filter(delivery => delivery.paymentStatus === "unpaid")
      .map(deliveryTotalCents),
  );

  async function updateDelivery(
    deliveryId: string,
    update: { status?: DeliveryStatus; courierId?: string | null },
  ) {
    setBusyId(deliveryId);
    try {
      await requestPos("delivery:update", { deliveryId, update });
      refreshSnapshot();
      await utils.invalidate();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "No se pudo actualizar el reparto.");
    } finally {
      setBusyId(null);
    }
  }

  async function checkoutDelivery(
    deliveryId: string,
    method: "cash" | "card" | "transfer" | "mixed",
    payments?: Array<{ method: "cash" | "card" | "transfer"; amountCents: number; label?: string }>,
  ) {
    setBusyId(deliveryId);
    try {
      const legacyPayments = payments?.map(payment => ({
        method: payment.method,
        amount: fromCents(payment.amountCents),
        label: payment.label,
      }));
      await requestPos("delivery:checkout", {
        deliveryId,
        paymentMethod: method,
        ...(method === "mixed" ? { payments: legacyPayments } : {}),
      });
      setDialog(null);
      refreshSnapshot();
      await utils.invalidate();
      notify("Pedido cobrado.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "No se pudo cobrar el pedido.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="section-stack">
      <SectionIntro
        eyebrow="Despacho"
        title="Delivery y retiro"
        description="Monitorea desde la recepción del pedido hasta la entrega o el retiro en local. Los tickets se encolan en el servidor."
      />
      <div className="metric-grid">
        <Metric label="Activos" value={String(active.length)} icon={<Truck />} />
        <Metric
          label="En ruta"
          value={String(
            visibleDeliveries.filter(delivery => delivery.status === "on_route").length,
          )}
          icon={<MapPinned />}
        />
        <Metric
          label="Entregados"
          value={String(
            visibleDeliveries.filter(delivery => delivery.status === "delivered").length,
          )}
          icon={<ChevronRight />}
        />
        <Metric label="Por cobrar" value={formatMoney(pendingTotalCents)} icon={<WalletCards />} />
      </div>
      {isAdmin && (
        <p className="muted-copy">
          Zonas de reparto configuradas:{" "}
          {zonesQuery.data?.length
            ? zonesQuery.data
                .map(zone => `${zone.name} (${formatMoney(zone.feeCents)})`)
                .join(" · ")
            : "sin zonas activas"}
        </p>
      )}
      <div className="delivery-list">
        {visibleDeliveries.map(delivery => {
          const courier = couriers.find(employee => employee.id === delivery.courierId);
          const next = NEXT_DELIVERY_STATUS[delivery.status];
          const ordersForDelivery = deliveryOrders(delivery);
          const totalCents = deliveryTotalCents(delivery);
          const itemCount = countOrderItems(ordersForDelivery);
          return (
            <article className="delivery-card" key={delivery.id}>
              <div className="delivery-main">
                <div className="delivery-code">
                  <span className={`delivery-status ${delivery.status}`}>
                    {DELIVERY_STATUS_LABELS[delivery.status]}
                  </span>
                  <h3>{delivery.code}</h3>
                </div>
                <div>
                  <b>{delivery.customerName}</b>
                  <p>
                    {delivery.type === "delivery" ? delivery.address : "Retiro en local"} ·{" "}
                    {delivery.phone}
                  </p>
                </div>
              </div>
              <div className="delivery-meta">
                <span>Creado {minutesSince(delivery.createdAt)}</span>
                <span>Envío {formatMoney(delivery.feeCents)}</span>
                <span>
                  {delivery.promisedAt
                    ? `Prometido ${minutesSince(delivery.promisedAt)}`
                    : "Hora prometida al confirmar"}
                </span>
                <span>
                  {itemCount} artículo{itemCount === 1 ? "" : "s"} · Total {formatMoney(totalCents)}
                </span>
                <span>
                  {delivery.paymentStatus === "paid"
                    ? `Pagado · ${delivery.paymentMethod ? PAYMENT_LABELS[delivery.paymentMethod] : ""}`
                    : "Pendiente de cobro"}
                </span>
              </div>
              <div className="delivery-actions">
                {!isCourier && (
                  <select
                    value={delivery.courierId ?? ""}
                    disabled={busyId === delivery.id}
                    onChange={event =>
                      void updateDelivery(delivery.id, { courierId: event.target.value || null })
                    }
                  >
                    <option value="">Asignar repartidor</option>
                    {couriers.map(courierOption => (
                      <option key={courierOption.id} value={courierOption.id}>
                        {courierOption.name}
                      </option>
                    ))}
                  </select>
                )}
                {courier && <span className="assigned-courier">Asignado: {courier.name}</span>}
                {next && (
                  <button
                    className="outline-button"
                    disabled={busyId === delivery.id}
                    onClick={() => void updateDelivery(delivery.id, { status: next })}
                  >
                    {next === "on_route" ? "Despachar" : DELIVERY_STATUS_LABELS[next]}
                  </button>
                )}
                {delivery.paymentStatus === "unpaid" &&
                  !isCourier &&
                  ordersForDelivery.length > 0 && (
                    <>
                      <select
                        value={methods[delivery.id] ?? "cash"}
                        onChange={event =>
                          setMethods({
                            ...methods,
                            [delivery.id]: event.target.value as "cash" | "card" | "transfer",
                          })
                        }
                      >
                        {(["cash", "card", "transfer"] as const).map(method => (
                          <option key={method} value={method}>
                            {PAYMENT_LABELS[method]}
                          </option>
                        ))}
                      </select>
                      <button
                        className="primary-button compact"
                        disabled={busyId === delivery.id}
                        onClick={() =>
                          void checkoutDelivery(delivery.id, methods[delivery.id] ?? "cash")
                        }
                      >
                        Cobrar
                      </button>
                      <button
                        className="tiny-button"
                        disabled={busyId === delivery.id}
                        onClick={() => setDialog({ deliveryId: delivery.id, totalCents })}
                      >
                        Pago mixto
                      </button>
                    </>
                  )}
              </div>
            </article>
          );
        })}
        {!visibleDeliveries.length && (
          <div className="empty-note">
            No existen pedidos de delivery o retiro para esta estación.
          </div>
        )}
      </div>
      <p className="muted-copy">
        La impresión de tickets la realiza el servidor local al cobrar; esta vista no abre impresión del
        navegador.
      </p>
      {dialog && (
        <SplitPaymentDialog
          title="Cobro dividido de delivery"
          totalCents={dialog.totalCents}
          busy={busyId === dialog.deliveryId}
          onClose={() => setDialog(null)}
          onConfirm={payments => void checkoutDelivery(dialog.deliveryId, "mixed", payments)}
        />
      )}
    </div>
  );
}
