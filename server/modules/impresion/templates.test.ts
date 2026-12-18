import { describe, expect, it } from "vitest";
import { encodeText } from "./escpos/codepage";
import { docToText, encodeDocument } from "./escpos/encoder";
import { render } from "./templates";
import { renderDeliveryTicket } from "./templates/deliveryTicket";
import { renderExpoTicket } from "./templates/expoTicket";
import { renderOrderDelta } from "./templates/orderDelta";
import { renderSaleTicket } from "./templates/saleTicket";
import { renderTestPrint } from "./templates/testPrint";
import { renderVoidTicket } from "./templates/voidTicket";

const COLS = 48;

function lines(text: string): string[] {
  return text.split("\n");
}

function expectFits(text: string, cols = COLS): void {
  for (const line of lines(text)) {
    expect(line.length).toBeLessThanOrEqual(cols);
  }
}

describe("plantilla order_delta", () => {
  const data = {
    station: "kitchen" as const,
    orderId: "ORD-00042",
    tableLabel: "Mesa 4",
    waiterName: "Ana",
    sentAt: "14:32",
    sendNumber: 2,
    items: [
      { qty: 2, name: "Hamburguesa Clásica", modifiers: ["Sin cebolla", "Término medio"] },
      { qty: 1, name: "Papas fritas", note: "extra" },
    ],
    orderNote: "Sin picante",
  };

  it("imprime estación, delta, modificadores y envío sin precios", () => {
    const text = docToText(renderOrderDelta(data));
    expect(text).toContain("** COCINA **");
    expect(text).toContain("ORD-00042");
    expect(text).toContain("Mesa 4 · Mesero: Ana");
    expect(text).toContain("2x Hamburguesa Clásica");
    expect(text).toContain("   + Sin cebolla");
    expect(text).toContain("   + Término medio");
    expect(text).toContain("   + extra");
    expect(text).toContain("ENVÍO #2 · 14:32");
    expect(text).toContain("NOTA: Sin picante");
    expect(text).not.toContain("$");
    expectFits(text);
  });

  it("marca reimpresión y usa encabezado de barra", () => {
    const text = docToText(renderOrderDelta({ ...data, station: "bar", reprint: true }));
    expect(lines(text)[0]).toBe("*** REIMPRESIÓN / COPIA ***");
    expect(text).toContain("** BARRA **");
  });

  it("muestra canal delivery y hora prometida", () => {
    const text = docToText(
      renderOrderDelta({
        ...data,
        channel: { id: "DEL-00023", customerName: "Juan Pérez", channel: "delivery", promisedAt: "15:40" },
      }),
    );
    expect(text).toContain("DEL-00023 · Juan Pérez");
    expect(text).toContain("Delivery · 15:40");
  });

  it("conserva acentos y ñ al codificar con bytes PC858 reales", () => {
    const bytes = encodeDocument(renderOrderDelta(data), { codepage: "PC858", paperWidthMm: 80 });
    expect(bytes.includes(encodeText("Hamburguesa Clásica", "PC858"))).toBe(true);
    expect(bytes.includes(encodeText("Término medio", "PC858"))).toBe(true);
  });
});

describe("plantilla void_ticket", () => {
  it("imprime motivo, actor, ítems cancelados y aviso", () => {
    const text = docToText(
      renderVoidTicket({
        orderId: "ORD-00042",
        station: "kitchen",
        tableLabel: "Mesa 4",
        occurredAt: "14:40",
        reason: "Error de captura",
        cancelledBy: { name: "Ana", role: "admin" },
        items: [{ qty: 2, name: "Hamburguesa Clásica", note: "Sin cebolla" }],
      }),
    );
    expect(text).toContain("** ANULACIÓN **");
    expect(text).toContain("ORD-00042 · COCINA");
    expect(text).toContain("MOTIVO: Error de captura");
    expect(text).toContain("CANCELÓ: Ana (Admin)");
    expect(text).toContain("[CANCELADO]");
    expect(text).toContain("NO PREPARAR · Avisar a cocina");
    expectFits(text);
  });

  it("cambia el aviso si ya estaba preparado", () => {
    const text = docToText(
      renderVoidTicket({
        orderId: "ORD-1",
        station: "bar",
        occurredAt: "10:00",
        cancelledBy: { name: "Luis", role: "cashier" },
        items: [],
        alreadyPrepared: true,
      }),
    );
    expect(text).toContain("YA PREPARADO · Descartar y avisar a cocina");
    expect(text).toContain("CANCELÓ: Luis (Cajero)");
  });
});

describe("plantilla expo_ticket", () => {
  it("consolida por estación en orden COCINA y BARRA", () => {
    const text = docToText(
      renderExpoTicket({
        orderId: "ORD-00042",
        tableLabel: "Mesa 4",
        createdAt: "14:32",
        waiterName: "Ana",
        groups: [
          { station: "bar", items: [{ qty: 1, name: "Limonada" }] },
          { station: "kitchen", items: [{ qty: 2, name: "Hamburguesa Clásica", note: "Sin cebolla" }] },
        ],
        totalItems: 3,
        sentAt: "14:32",
        groupId: "3f2a",
      }),
    );
    expect(text).toContain("** EXPO · PEDIDO COMPLETO **");
    expect(text).toContain("Cliente: Mesa 4 · Mesero: Ana");
    expect(text.indexOf("[COCINA]")).toBeLessThan(text.indexOf("[BARRA]"));
    expect(text).toContain("TOTAL ARTÍCULOS: 3");
    expect(text).toContain("Envío: 14:32 · Grupo: 3f2a");
    expectFits(text);
  });
});

describe("plantilla sale_ticket", () => {
  const data = {
    business: { name: "La Recaída Bar", rfc: "XAXX010101000", address: "Calle 1 #23, Col. Centro" },
    saleId: "VTA-00017",
    date: new Date(2026, 11, 18, 14, 55),
    context: "Mesa 4 · Cajero: María",
    items: [
      { qty: 2, name: "Hamburguesa Clásica", totalCents: 24000 },
      { qty: 1, name: "Limonada", totalCents: 3000 },
    ],
    subtotalCents: 27000,
    taxCents: 4320,
    taxRatePct: 16,
    totalCents: 31320,
    payments: [
      { label: "Efectivo", amountCents: 20000 },
      { label: "Tarjeta", amountCents: 11320 },
    ],
  };

  it("usa leyenda operativa no fiscal, importes y desglose de pago", () => {
    const text = docToText(renderSaleTicket(data));
    expect(text).toContain("LA RECAÍDA BAR");
    expect(text).toContain("Comprobante operativo no fiscal");
    expect(text).toContain("RFC: XAXX010101000");
    expect(text).toContain("VTA-00017");
    expect(text).toContain("18/12/26 14:55");
    expect(text).toContain("Mesa 4 · Cajero: María");
    expect(text).toContain("$240.00");
    expect(text).toContain("IVA (16%)");
    expect(text).toContain("$313.20");
    expect(text).toContain("Pago: Mixto");
    expect(text).toContain("Efectivo");
    expect(text).toContain("¡Gracias por su visita!");
    expect(text.toLowerCase()).not.toContain("factura");
    expectFits(text);
  });

  it("omite el porcentaje de IVA cuando hay tasas distintas", () => {
    const text = docToText(renderSaleTicket({ ...data, taxRatePct: undefined }));
    expect(text).toContain("IVA");
    expect(text).not.toContain("IVA (");
  });

  it("marca reimpresión", () => {
    const text = docToText(renderSaleTicket({ ...data, reprint: true }));
    expect(lines(text)[0]).toBe("*** REIMPRESIÓN / COPIA ***");
  });
});

describe("plantilla delivery_ticket", () => {
  const base = {
    channel: "delivery" as const,
    deliveryId: "DEL-00023",
    createdAt: new Date(2026, 11, 18, 15, 10),
    promisedAt: new Date(2026, 11, 18, 15, 40),
    promisedMinutes: 30,
    customer: { name: "Juan Pérez", phone: "555-000-0000", address: "Calle 1 #23, Col. Centro" },
    items: [
      { qty: 2, name: "Hamburguesa Clásica", note: "Sin cebolla" },
      { qty: 1, name: "Limonada" },
    ],
    shippingCents: 5000,
    subtotalCents: 32000,
    taxCents: 5120,
    taxRatePct: 16,
    totalCents: 37120,
    payments: [{ label: "Efectivo", amountCents: 37120 }],
    paid: false,
  };

  it("imprime canal, hora prometida, conteo y nota de empaque", () => {
    const text = docToText(renderDeliveryTicket(base));
    expect(text).toContain("** DELIVERY **");
    expect(text).toContain("Hora prometida: 15:40 (30 min)");
    expect(text).toContain("Tel: 555-000-0000");
    expect(text).toContain("Dir: Calle 1 #23, Col. Centro");
    expect(text).toContain("ARTÍCULOS: 3");
    expect(text).toContain("$371.20");
    expect(text).toContain("Pago: Efectivo (por cobrar)");
    expect(text).toContain("EMPACAR: bolsa sellada · cubiertos");
    expectFits(text);
  });

  it("para pickup sustituye la dirección por retiro en local", () => {
    const text = docToText(
      renderDeliveryTicket({ ...base, channel: "pickup", paid: true, promisedAt: undefined, promisedMinutes: undefined }),
    );
    expect(text).toContain("** PICKUP **");
    expect(text).toContain("Retiro en local");
    expect(text).not.toContain("Dir:");
    expect(text).toContain("Hora prometida: Lo antes posible");
    expect(text).toContain("Pago: Efectivo (Pagado)");
  });
});

describe("plantilla test_print", () => {
  const data = {
    printerName: "Caja 1",
    ip: "192.168.1.53",
    port: 9100,
    station: "cashier",
    paperWidthMm: 80,
    codepage: "PC858",
    date: new Date(2026, 11, 18, 15, 2, 11),
    columns: 48,
    supportsDleEot: true,
    dleStatus: "online",
  };

  it("incluye acentos, ñ y símbolos de verificación", () => {
    const text = docToText(renderTestPrint(data));
    expect(text).toContain("** TEST DE IMPRESORA **");
    expect(text).toContain("Ñandú áéíóú üñ ¿¡ €");
    expect(text).toContain("Ancho: 48 columnas");
    expect(text).toContain("DLE EOT: soportado (online)");
    expect(text).toContain("Prueba de corte parcial");
    expectFits(text);
  });

  it("degrada cuando no hay DLE EOT y opcionalmente abre cajón", () => {
    const text = docToText(renderTestPrint({ ...data, supportsDleEot: false, openDrawer: true }));
    expect(text).toContain("DLE EOT: no soportado (degradación TCP)");
    expect(text).toContain("Pulso de cajón enviado");
  });
});

describe("dispatcher render", () => {
  it("despacha por tipo de documento", () => {
    const data = {
      printerName: "Caja 1",
      ip: "10.0.0.2",
      port: 9100,
      station: "cashier",
      paperWidthMm: 80,
      codepage: "PC858",
      date: new Date(2026, 0, 2, 3, 4, 5),
      columns: 48,
      supportsDleEot: false,
    };
    expect(docToText(render("test_print", data))).toBe(docToText(renderTestPrint(data)));
  });
});
