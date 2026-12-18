import { useTrpcPrintersAdapter } from "../adapters";
import { PrintersSection, type PrintersSectionProps } from "./PrintersSection";

export type { PrintersSectionProps };

/**
 * Contenedor de la sección 7: consulta impresoras/rutas/cola por tRPC y
 * conserva el árbol presentacional de `PrintersSection`.
 */
export function PrintersSectionConnected(props: PrintersSectionProps) {
  const adapter = useTrpcPrintersAdapter(props);
  return <PrintersSection {...adapter} />;
}
