/**
 * Tipos compartidos del módulo Impresión.
 *
 * Impresión es un ejecutor tonto (`RT-15`): recibe trabajos ya resueltos y los
 * entrega por TCP:9100. No decide ruteo ni calcula dinero.
 */

export type Align = "left" | "center" | "right";
export type CutMode = "partial" | "full" | "none";

export type PrintBlock = {
  text: string;
  align?: Align;
  bold?: boolean;
  doubleHeight?: boolean;
  doubleWidth?: boolean;
  /** Líneas extra después del bloque (0..8). */
  feedAfter?: number;
};

export type PrintDoc = {
  blocks: PrintBlock[];
  cut?: CutMode;
  openDrawer?: boolean;
};

export const DOCUMENT_TYPES = [
  "order_delta",
  "void_ticket",
  "expo_ticket",
  "sale_ticket",
  "delivery_ticket",
  "test_print",
] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export const JOB_STATUSES = [
  "queued",
  "printing",
  "done",
  "failed",
  "retry",
  "dead_letter",
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const CODEPAGES = ["PC858", "CP850", "WPC1252"] as const;
export type Codepage = (typeof CODEPAGES)[number];

export const PRINTER_STATIONS = ["kitchen", "bar", "cashier", "expo"] as const;
export type PrinterStation = (typeof PRINTER_STATIONS)[number];

/**
 * Proyección de solo lectura de `printers` (propiedad de Configuración,
 * `RT-11`). Impresión nunca escribe esta tabla salvo `last_seen_at` mediante el
 * puerto `PrinterRegistry` que Configuración exponga.
 */
export type PrinterConfig = {
  id: string;
  name: string;
  ip: string;
  port: number;
  station: PrinterStation;
  paperWidthMm: number;
  codepage: Codepage;
  supportsDleEot: boolean;
  isDefaultFallback: boolean;
  active: boolean;
  lastSeenAt?: string | null;
};

export type PrinterStatusValue =
  | "online"
  | "offline"
  | "no_paper"
  | "open_cover"
  | "cutter_error"
  | "unknown";

export type PrinterStatus = {
  printerId: string;
  status: PrinterStatusValue;
  /** TCP:9100 aceptó conexión en el último sondeo. */
  tcpReachable: boolean;
  dleEotSupported: boolean;
  paperNearEnd?: boolean;
  drawerOpen?: boolean;
  error?: string;
  checkedAt: number;
  /** true si el resultado vino de la caché en memoria (TTL 30 s). */
  cached: boolean;
};

export type PrintJobPayload = {
  /** Bytes ESC/POS ya renderizados. */
  bytesBase64: string;
  /** Vista de texto para depuración / UI. */
  textPreview: string;
  meta?: Record<string, unknown>;
};

export type PrintJob = {
  id: string;
  printerId: string;
  documentType: DocumentType;
  documentId: string;
  payload: PrintJobPayload;
  status: JobStatus;
  attempts: number;
  nextAttemptAt: string | null;
  lastError: string | null;
  commandId: string;
  createdAt: string;
  updatedAt: string;
};
