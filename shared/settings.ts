/**
 * Schemas Zod de la tabla `settings` por categoría (docs/modulo-configuracion.md §6.1,
 * docs/esquema-v2.md §1.1). Solo tipos y validación pura; sin lógica de negocio.
 *
 * Cada schema valida el objeto de la categoría con los campos sin el prefijo
 * de la clave (p. ej. categoría `tax` → `{ iva_rate, rounding }`, almacenado
 * en la clave `tax.iva_rate` y `tax.rounding`).
 */

import { z } from "zod";

const RFC_REGEX = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/;
const ISO_UTC_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const CASH_ROUNDING_CENTS = [50, 100, 500, 1000] as const;

function isIPv4(value: string): boolean {
  const parts = value.split(".");
  if (parts.length !== 4) return false;
  return parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

const isoUtcSchema = z
  .string()
  .regex(ISO_UTC_REGEX, "Timestamp ISO-8601 UTC inválido.")
  .refine(value => !Number.isNaN(Date.parse(value)), "Timestamp ISO-8601 UTC inválido.");

const nullableTrimmedString = (max: number) =>
  z.string().trim().max(max).nullable();

// --- Categoría `business` ---------------------------------------------------

export const BusinessSettingsSchema = z.object({
  name: z.string().trim().min(1).max(120),
  rfc: z
    .union([z.string().trim().regex(RFC_REGEX, "RFC mexicano inválido."), z.literal("")])
    .nullable()
    .default(null),
  address: nullableTrimmedString(300).default(null),
  phone: nullableTrimmedString(20).default(null),
  currency: z.literal("MXN").default("MXN"),
  ticket_legend: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine(value => !/\bfactura\b|cfdi/i.test(value), {
      message: 'La leyenda no debe contener "factura" ni referencias a CFDI.',
    })
    .default("Comprobante operativo no fiscal"),
});

// --- Categoría `tax` --------------------------------------------------------

export const TaxSettingsSchema = z.object({
  iva_rate: z.number().int().min(0).max(100).default(16),
  rounding: z.literal("half-up").default("half-up"),
});

// --- Categoría `session` ----------------------------------------------------

export const SessionSettingsSchema = z.object({
  idle_min_cashier: z.number().int().min(5).max(15).default(10),
  idle_min_waiter: z.number().int().min(5).max(15).default(10),
  idle_min_kitchen: z.number().int().min(5).max(15).default(15),
  idle_min_admin: z.number().int().min(5).max(15).default(10),
});

// --- Categoría `security` ---------------------------------------------------

export const SecuritySettingsSchema = z.object({
  pin_rate_socket: z.number().int().min(1).default(5),
  pin_rate_ip: z.number().int().min(1).default(20),
  audit_retention_days: z.number().int().min(365).default(365),
  next_account_review_date: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "La fecha de revisión debe tener formato YYYY-MM-DD.")
    .nullable()
    .default(null),
});

// --- Categoría `cash` -------------------------------------------------------

export const CashSettingsSchema = z.object({
  min_fund_cents: z.number().int().min(0).default(0),
  movement_types: z.array(z.string().trim().min(1)).default([]),
  rounding_cents: z
    .union([z.literal(50), z.literal(100), z.literal(500), z.literal(1000)])
    .default(50),
});

// --- Categoría `reports` ----------------------------------------------------

export const ReportsSettingsSchema = z
  .object({
    labor_target_pct_min: z.number().int().min(0).max(100).default(25),
    labor_target_pct_max: z.number().int().min(0).max(100).default(35),
    low_stock_default: z.number().int().min(0).default(5),
    cash_difference_percent: z.number().int().min(0).max(100).default(5),
    cash_difference_cents: z.number().int().min(0).default(10_000),
    max_discount_percent: z.number().int().min(0).max(100).default(20),
    max_discount_cents: z.number().int().min(0).default(5_000),
    fraud_signals_enabled: z.boolean().default(true),
  })
  .refine(value => value.labor_target_pct_min <= value.labor_target_pct_max, {
    message: "labor_target_pct_min no puede ser mayor que labor_target_pct_max.",
    path: ["labor_target_pct_max"],
  });

// --- Categoría `backups` ----------------------------------------------------

export const BackupsSettingsSchema = z.object({
  interval_minutes: z.number().int().min(1).default(15),
  external_path: z
    .union([z.literal(""), z.string().trim().min(1)])
    .nullable()
    .default(null)
    .transform(value => (value === "" ? null : value)),
  close_of_shift: z.boolean().default(true),
});

// --- Categoría `network` ----------------------------------------------------

export const NetworkSettingsSchema = z.object({
  host_ip: z
    .string()
    .trim()
    .refine(value => value === "" || isIPv4(value), "Dirección IPv4 inválida.")
    .default(""),
  port: z.number().int().min(1).max(65535).default(3000),
});

// --- Categoría `onboarding` -------------------------------------------------

export const OnboardingChecklistItemSchema = z.object({
  stepId: z.number().int().min(1).max(7),
  completed: z.boolean(),
  completedAt: isoUtcSchema.nullable().default(null),
});

export const OnboardingSettingsSchema = z.object({
  completed_at: isoUtcSchema.nullable().default(null),
  checklist: z.array(OnboardingChecklistItemSchema).default([]),
  no_printer_mode: z.boolean().default(false),
});

// --- Categoría `migration` --------------------------------------------------

export const MigrationSettingsSchema = z.object({
  v2_completed_at: isoUtcSchema.nullable().default(null),
  /** SHA-256 en hex del payload `pos_state` exacto que se migró (detección de divergencia). */
  v2_payload_sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/, "SHA-256 hex inválido.")
    .nullable()
    .default(null),
});

// --- Categoría `print` ------------------------------------------------------

export const PrintSettingsSchema = z.object({
  expo_always: z.boolean().default(false),
  packing_notes: z.string().trim().max(120).default("bolsa sellada · cubiertos"),
  beep: z.boolean().default(false),
  cut_mode: z.enum(["partial", "full"]).default("partial"),
});

// --- Categoría `kds` -------------------------------------------------------

export const KdsSettingsSchema = z.object({
  /** Segundos sin heartbeat/ack tras los que una estación KDS se considera offline. */
  offline_threshold_seconds: z.number().int().min(0).max(3600).default(90),
});

// --- Categoría `https` (F3-07, opcional) ------------------------------------
export const HttpsSettingsSchema = z.object({
  /** HTTPS local opcional con certificado autofirmado (default false: HTTP LAN). */
  enabled: z.boolean().default(false),
  port: z.number().int().min(1).max(65535).default(3443),
});

// --- Catálogo de categorías -------------------------------------------------

export const SETTINGS_CATEGORIES = [
  "business",
  "tax",
  "session",
  "security",
  "cash",
  "reports",
  "backups",
  "network",
  "onboarding",
  "migration",
  "print",
  "kds",
  "https",
] as const;

export type SettingsCategory = (typeof SETTINGS_CATEGORIES)[number];
export const SettingsCategorySchema = z.enum(SETTINGS_CATEGORIES);

export const SETTINGS_SCHEMAS = {
  business: BusinessSettingsSchema,
  tax: TaxSettingsSchema,
  session: SessionSettingsSchema,
  security: SecuritySettingsSchema,
  cash: CashSettingsSchema,
  reports: ReportsSettingsSchema,
  backups: BackupsSettingsSchema,
  network: NetworkSettingsSchema,
  onboarding: OnboardingSettingsSchema,
  migration: MigrationSettingsSchema,
  print: PrintSettingsSchema,
  kds: KdsSettingsSchema,
  https: HttpsSettingsSchema,
} as const;

export type BusinessSettings = z.infer<typeof BusinessSettingsSchema>;
export type TaxSettings = z.infer<typeof TaxSettingsSchema>;
export type SessionSettings = z.infer<typeof SessionSettingsSchema>;
export type SecuritySettings = z.infer<typeof SecuritySettingsSchema>;
export type CashSettings = z.infer<typeof CashSettingsSchema>;
export type ReportsSettings = z.infer<typeof ReportsSettingsSchema>;
export type BackupsSettings = z.infer<typeof BackupsSettingsSchema>;
export type NetworkSettings = z.infer<typeof NetworkSettingsSchema>;
export type OnboardingSettings = z.infer<typeof OnboardingSettingsSchema>;
export type MigrationSettings = z.infer<typeof MigrationSettingsSchema>;
export type PrintSettings = z.infer<typeof PrintSettingsSchema>;
export type KdsSettings = z.infer<typeof KdsSettingsSchema>;
export type HttpsSettings = z.infer<typeof HttpsSettingsSchema>;

export type SettingsByCategory = {
  business: BusinessSettings;
  tax: TaxSettings;
  session: SessionSettings;
  security: SecuritySettings;
  cash: CashSettings;
  reports: ReportsSettings;
  backups: BackupsSettings;
  network: NetworkSettings;
  onboarding: OnboardingSettings;
  migration: MigrationSettings;
  print: PrintSettings;
  kds: KdsSettings;
  https: HttpsSettings;
};

/** Defaults semilla de docs/esquema-v2.md §2 y docs/modulo-configuracion.md §8. */
export const DEFAULT_SETTINGS: SettingsByCategory = {
  business: BusinessSettingsSchema.parse({ name: "Uastasi POS Local" }),
  tax: TaxSettingsSchema.parse({}),
  session: SessionSettingsSchema.parse({}),
  security: SecuritySettingsSchema.parse({}),
  cash: CashSettingsSchema.parse({}),
  reports: ReportsSettingsSchema.parse({}),
  backups: BackupsSettingsSchema.parse({}),
  network: NetworkSettingsSchema.parse({}),
  onboarding: OnboardingSettingsSchema.parse({}),
  migration: MigrationSettingsSchema.parse({}),
  print: PrintSettingsSchema.parse({}),
  kds: KdsSettingsSchema.parse({}),
  https: HttpsSettingsSchema.parse({}),
};

/** Clave completa de la tabla `settings` (`category.field`). */
export function settingsKey(category: SettingsCategory, field: string): string {
  return `${category}.${field}`;
}

/** Valida un objeto de categoría con su schema Zod autoritativo. */
export function parseSettings<C extends SettingsCategory>(
  category: C,
  value: unknown,
): SettingsByCategory[C] {
  const schema = SETTINGS_SCHEMAS[category] as unknown as z.ZodType<SettingsByCategory[C]>;
  return schema.parse(value);
}

export { CASH_ROUNDING_CENTS };
