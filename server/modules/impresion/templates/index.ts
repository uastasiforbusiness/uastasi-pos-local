/**
 * Punto de entrada de plantillas: `render(documentType, data) → PrintDoc`.
 */

import type { DocumentType, PrintDoc } from "../types";
import { renderDeliveryTicket, type DeliveryTicketData } from "./deliveryTicket";
import { renderExpoTicket, type ExpoTicketData } from "./expoTicket";
import { renderOrderDelta, type OrderDeltaData } from "./orderDelta";
import { renderSaleTicket, type SaleTicketData } from "./saleTicket";
import { renderTestPrint, type TestPrintData } from "./testPrint";
import { renderVoidTicket, type VoidTicketData } from "./voidTicket";

export type TemplateDataMap = {
  order_delta: OrderDeltaData;
  void_ticket: VoidTicketData;
  expo_ticket: ExpoTicketData;
  sale_ticket: SaleTicketData;
  delivery_ticket: DeliveryTicketData;
  test_print: TestPrintData;
};

export function render<K extends DocumentType>(
  documentType: K,
  data: TemplateDataMap[K],
  options: { columns?: number } = {},
): PrintDoc {
  const cols = options.columns ?? 48;
  switch (documentType) {
    case "order_delta":
      return renderOrderDelta(data as OrderDeltaData, cols);
    case "void_ticket":
      return renderVoidTicket(data as VoidTicketData, cols);
    case "expo_ticket":
      return renderExpoTicket(data as ExpoTicketData, cols);
    case "sale_ticket":
      return renderSaleTicket(data as SaleTicketData, cols);
    case "delivery_ticket":
      return renderDeliveryTicket(data as DeliveryTicketData, cols);
    case "test_print":
      return renderTestPrint(data as TestPrintData, cols);
    default: {
      const exhaustive: never = documentType;
      throw new Error(`Tipo de documento desconocido: ${String(exhaustive)}`);
    }
  }
}

export {
  renderDeliveryTicket,
  renderExpoTicket,
  renderOrderDelta,
  renderSaleTicket,
  renderTestPrint,
  renderVoidTicket,
};
export type { DeliveryTicketData, ExpoTicketData, OrderDeltaData, SaleTicketData, TestPrintData, VoidTicketData };
