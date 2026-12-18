import type { Role } from "./store";

type Snapshot = Record<string, any>;

function publicServer(server: Snapshot | undefined) {
  if (!server) return undefined;
  return {
    startedAt: server.startedAt,
    connectedStations: server.connectedStations,
    port: server.port,
    ticketDisclaimer: server.ticketDisclaimer,
  };
}

/**
 * Proyección pura del estado completo según el rol autenticado (RN-RT-03, ARQ-05).
 * Recibe un snapshot ya construido para que el llamador no lo recalcule por estación.
 */
export function projectStateForRole(state: Snapshot, role: Role, employeeId?: string): Snapshot {
  const base = {
    settings: state.settings,
    permissions: state.permissions,
    generatedAt: state.generatedAt,
    server: publicServer(state.server),
  };

  switch (role) {
    case "admin":
      return state;
    case "cashier": {
      // Caja opera el turno y consulta reportes operativos, pero no la auditoría de administración.
      const { audit: _audit, ...operational } = state;
      return { ...operational, server: publicServer(state.server) };
    }
    case "waiter":
      return {
        ...base,
        products: (state.products || []).filter((product: Snapshot) => product.active && product.type === "sellable"),
        tables: state.tables,
        orders: state.orders,
      };
    case "kitchen":
      // Cocina/Bar solo produce: comandas y configuración de estaciones. Sin dinero, caja ni auditoría.
      return {
        ...base,
        orders: state.orders,
      };
    case "courier": {
      const assigned = (state.deliveries || []).filter((delivery: Snapshot) => delivery.courierId === employeeId);
      const assignedIds = new Set(assigned.map((delivery: Snapshot) => delivery.id));
      return {
        ...base,
        // El cliente de reparto usa el directorio de repartidores para mostrar la estación; no incluye PINes.
        employees: state.employees,
        deliveries: assigned,
        orders: (state.orders || []).filter((order: Snapshot) => order.deliveryId && assignedIds.has(order.deliveryId)),
      };
    }
  }
}
