import { describe, expect, it } from "vitest";
import {
  BackupsSettingsSchema,
  BusinessSettingsSchema,
  CASH_ROUNDING_CENTS,
  CashSettingsSchema,
  DEFAULT_SETTINGS,
  MigrationSettingsSchema,
  NetworkSettingsSchema,
  OnboardingSettingsSchema,
  PrintSettingsSchema,
  ReportsSettingsSchema,
  SecuritySettingsSchema,
  SessionSettingsSchema,
  SETTINGS_CATEGORIES,
  SETTINGS_SCHEMAS,
  SettingsCategorySchema,
  HttpsSettingsSchema,
  TaxSettingsSchema,
  parseSettings,
  settingsKey,
} from "./settings";

describe("catálogo de categorías", () => {
  it("expone las trece categorías en el orden canónico", () => {
    expect([...SETTINGS_CATEGORIES]).toEqual([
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
    ]);
    expect(SettingsCategorySchema.parse("tax")).toBe("tax");
    expect(SettingsCategorySchema.parse("migration")).toBe("migration");
    expect(SettingsCategorySchema.parse("print")).toBe("print");
    expect(SettingsCategorySchema.parse("https")).toBe("https");
    expect(() => SettingsCategorySchema.parse("unknown")).toThrow();
  });

  it("cada categoría tiene schema y default", () => {
    for (const category of SETTINGS_CATEGORIES) {
      expect(SETTINGS_SCHEMAS[category]).toBeDefined();
      expect(DEFAULT_SETTINGS[category]).toBeDefined();
      expect(parseSettings(category, { ...DEFAULT_SETTINGS[category] })).toEqual(
        DEFAULT_SETTINGS[category],
      );
    }
  });

  it("construye claves completas de settings", () => {
    expect(settingsKey("business", "name")).toBe("business.name");
    expect(settingsKey("tax", "iva_rate")).toBe("tax.iva_rate");
    expect(settingsKey("security", "audit_retention_days")).toBe(
      "security.audit_retention_days",
    );
  });
});

describe("MigrationSettingsSchema", () => {
  it("inicia sin migración completada y acepta un timestamp ISO UTC", () => {
    expect(MigrationSettingsSchema.parse({}).v2_completed_at).toBeNull();
    expect(
      MigrationSettingsSchema.parse({ v2_completed_at: "2026-12-17T10:00:00.000Z" })
        .v2_completed_at,
    ).toBe("2026-12-17T10:00:00.000Z");
    expect(() => MigrationSettingsSchema.parse({ v2_completed_at: "17/12/2026" })).toThrow();
  });
});

describe("HttpsSettingsSchema (F3-07)", () => {
  it("inicia deshabilitado y usa el puerto local 3443", () => {
    expect(HttpsSettingsSchema.parse({})).toEqual({ enabled: false, port: 3443 });
    expect(HttpsSettingsSchema.parse({ enabled: true, port: 8443 })).toEqual({
      enabled: true,
      port: 8443,
    });
  });

  it("valida el rango de puerto y el booleano", () => {
    expect(() => HttpsSettingsSchema.parse({ port: 0 })).toThrow();
    expect(() => HttpsSettingsSchema.parse({ port: 70000 })).toThrow();
    expect(() => HttpsSettingsSchema.parse({ enabled: "true" })).toThrow();
  });
});

describe("PrintSettingsSchema", () => {
  it("aplica los defaults de impresión de esquema-v2", () => {
    expect(PrintSettingsSchema.parse({})).toEqual({
      expo_always: false,
      packing_notes: "bolsa sellada · cubiertos",
      beep: false,
      cut_mode: "partial",
    });
  });

  it("valida cut_mode y los booleanos", () => {
    expect(PrintSettingsSchema.parse({ cut_mode: "full" }).cut_mode).toBe("full");
    expect(() => PrintSettingsSchema.parse({ cut_mode: "half" })).toThrow();
    expect(() => PrintSettingsSchema.parse({ beep: "true" })).toThrow();
    expect(() => PrintSettingsSchema.parse({ packing_notes: "" })).not.toThrow();
  });
});

describe("BusinessSettingsSchema", () => {
  it("aplica defaults del negocio", () => {
    const parsed = BusinessSettingsSchema.parse({ name: "La Recaída" });
    expect(parsed).toEqual({
      name: "La Recaída",
      rfc: null,
      address: null,
      phone: null,
      currency: "MXN",
      ticket_legend: "Comprobante operativo no fiscal",
    });
  });

  it("exige name no vacío y de máximo 120 caracteres", () => {
    expect(() => BusinessSettingsSchema.parse({})).toThrow();
    expect(() => BusinessSettingsSchema.parse({ name: "   " })).toThrow();
    expect(() => BusinessSettingsSchema.parse({ name: "x".repeat(121) })).toThrow();
    expect(BusinessSettingsSchema.parse({ name: "x".repeat(120) }).name).toBe("x".repeat(120));
  });

  it("valida RFC mexicano cuando está presente", () => {
    const defaults = { name: "Bar" };
    expect(BusinessSettingsSchema.parse({ ...defaults, rfc: "XAXX010101000" }).rfc).toBe(
      "XAXX010101000",
    );
    expect(BusinessSettingsSchema.parse({ ...defaults, rfc: "ABC010101AB1" }).rfc).toBe(
      "ABC010101AB1",
    );
    expect(BusinessSettingsSchema.parse({ ...defaults, rfc: "" }).rfc).toBe("");
    expect(BusinessSettingsSchema.parse({ ...defaults, rfc: null }).rfc).toBeNull();
    expect(() => BusinessSettingsSchema.parse({ ...defaults, rfc: "ABC123" })).toThrow();
    expect(() => BusinessSettingsSchema.parse({ ...defaults, rfc: "sin-rfc" })).toThrow();
  });

  it("limita address a 300 y phone a 20", () => {
    const base = { name: "Bar" };
    expect(BusinessSettingsSchema.parse({ ...base, address: "x".repeat(300) }).address).toBe(
      "x".repeat(300),
    );
    expect(() => BusinessSettingsSchema.parse({ ...base, address: "x".repeat(301) })).toThrow();
    expect(BusinessSettingsSchema.parse({ ...base, phone: "x".repeat(20) }).phone).toBe(
      "x".repeat(20),
    );
    expect(() => BusinessSettingsSchema.parse({ ...base, phone: "x".repeat(21) })).toThrow();
  });

  it("fija currency en MXN", () => {
    const base = { name: "Bar" };
    expect(BusinessSettingsSchema.parse({ ...base, currency: "MXN" }).currency).toBe("MXN");
    expect(() => BusinessSettingsSchema.parse({ ...base, currency: "USD" })).toThrow();
  });

  it("rechaza leyenda con factura o CFDI (ESP-CFG-31)", () => {
    const base = { name: "Bar" };
    expect(() =>
      BusinessSettingsSchema.parse({ ...base, ticket_legend: "Esta es una factura" }),
    ).toThrow();
    expect(() =>
      BusinessSettingsSchema.parse({ ...base, ticket_legend: "Comprobante CFDI" }),
    ).toThrow();
    expect(BusinessSettingsSchema.parse({ ...base, ticket_legend: "Comprobante simple" }).ticket_legend).toBe(
      "Comprobante simple",
    );
  });
});

describe("TaxSettingsSchema", () => {
  it("usa 16 % y half-up por defecto", () => {
    expect(TaxSettingsSchema.parse({})).toEqual({ iva_rate: 16, rounding: "half-up" });
  });

  it("acepta IVA entero de 0 a 100", () => {
    expect(TaxSettingsSchema.parse({ iva_rate: 0 }).iva_rate).toBe(0);
    expect(TaxSettingsSchema.parse({ iva_rate: 8 }).iva_rate).toBe(8);
    expect(TaxSettingsSchema.parse({ iva_rate: 100 }).iva_rate).toBe(100);
  });

  it("rechaza IVA fuera de rango o no entero", () => {
    expect(() => TaxSettingsSchema.parse({ iva_rate: -1 })).toThrow();
    expect(() => TaxSettingsSchema.parse({ iva_rate: 101 })).toThrow();
    expect(() => TaxSettingsSchema.parse({ iva_rate: 8.5 })).toThrow();
    expect(() => TaxSettingsSchema.parse({ iva_rate: "16" })).toThrow();
  });

  it("solo acepta rounding half-up", () => {
    expect(() => TaxSettingsSchema.parse({ rounding: "half-even" })).toThrow();
  });
});

describe("SessionSettingsSchema", () => {
  it("aplica defaults por rol (D-02)", () => {
    expect(SessionSettingsSchema.parse({})).toEqual({
      idle_min_cashier: 10,
      idle_min_waiter: 10,
      idle_min_kitchen: 15,
      idle_min_admin: 10,
    });
  });

  it("acepta el rango 5–15 min y rechaza fuera de rango", () => {
    expect(
      SessionSettingsSchema.parse({
        idle_min_cashier: 5,
        idle_min_waiter: 15,
        idle_min_kitchen: 5,
        idle_min_admin: 15,
      }),
    ).toBeTruthy();
    expect(() => SessionSettingsSchema.parse({ idle_min_cashier: 4 })).toThrow();
    expect(() => SessionSettingsSchema.parse({ idle_min_waiter: 16 })).toThrow();
    expect(() => SessionSettingsSchema.parse({ idle_min_kitchen: 4 })).toThrow();
    expect(() => SessionSettingsSchema.parse({ idle_min_admin: 16 })).toThrow();
    expect(() => SessionSettingsSchema.parse({ idle_min_admin: 10.5 })).toThrow();
  });
});

describe("SecuritySettingsSchema", () => {
  it("aplica defaults de rate limit y retención", () => {
    expect(SecuritySettingsSchema.parse({})).toEqual({
      pin_rate_socket: 5,
      pin_rate_ip: 20,
      audit_retention_days: 365,
      next_account_review_date: null,
    });
  });

  it("no permite desactivar rate limits", () => {
    expect(() => SecuritySettingsSchema.parse({ pin_rate_socket: 0 })).toThrow();
    expect(() => SecuritySettingsSchema.parse({ pin_rate_ip: 0 })).toThrow();
    expect(SecuritySettingsSchema.parse({ pin_rate_socket: 1, pin_rate_ip: 1 })).toBeTruthy();
  });

  it("exige retención mínima de 365 días (P-26)", () => {
    expect(() => SecuritySettingsSchema.parse({ audit_retention_days: 364 })).toThrow();
    expect(() => SecuritySettingsSchema.parse({ audit_retention_days: 90 })).toThrow();
    expect(SecuritySettingsSchema.parse({ audit_retention_days: 365 }).audit_retention_days).toBe(
      365,
    );
    expect(SecuritySettingsSchema.parse({ audit_retention_days: 730 }).audit_retention_days).toBe(
      730,
    );
  });
});

describe("CashSettingsSchema", () => {
  it("aplica defaults de caja", () => {
    expect(CashSettingsSchema.parse({})).toEqual({
      min_fund_cents: 0,
      movement_types: [],
      rounding_cents: 50,
    });
  });

  it("valida fondo en centavos enteros >= 0", () => {
    expect(CashSettingsSchema.parse({ min_fund_cents: 50000 }).min_fund_cents).toBe(50000);
    expect(() => CashSettingsSchema.parse({ min_fund_cents: -1 })).toThrow();
    expect(() => CashSettingsSchema.parse({ min_fund_cents: 10.5 })).toThrow();
  });

  it("valida catálogo de tipos de movimiento", () => {
    expect(CashSettingsSchema.parse({ movement_types: ["Retiro", "Depósito"] }).movement_types).toEqual(
      ["Retiro", "Depósito"],
    );
    expect(() => CashSettingsSchema.parse({ movement_types: [""] })).toThrow();
    expect(() => CashSettingsSchema.parse({ movement_types: ["   "] })).toThrow();
  });

  it("solo permite redondeos de moneda disponibles (50, 100, 500, 1000 centavos)", () => {
    expect([...CASH_ROUNDING_CENTS]).toEqual([50, 100, 500, 1000]);
    for (const value of [50, 100, 500, 1000]) {
      expect(CashSettingsSchema.parse({ rounding_cents: value }).rounding_cents).toBe(value);
    }
    for (const value of [0, 20, 200, 2000]) {
      expect(() => CashSettingsSchema.parse({ rounding_cents: value })).toThrow();
    }
  });
});

describe("ReportsSettingsSchema", () => {
  it("aplica defaults de umbrales", () => {
    expect(ReportsSettingsSchema.parse({})).toEqual({
      labor_target_pct_min: 25,
      labor_target_pct_max: 35,
      low_stock_default: 5,
      cash_difference_percent: 5,
      cash_difference_cents: 10_000,
      max_discount_percent: 20,
      max_discount_cents: 5_000,
      fraud_signals_enabled: true,
    });
  });

  it("permite guardar fuera del rango recomendado (solo advierte, ESP-CFG-88)", () => {
    expect(
      ReportsSettingsSchema.parse({ labor_target_pct_min: 20, labor_target_pct_max: 40 }),
    ).toMatchObject({ labor_target_pct_min: 20, labor_target_pct_max: 40 });
  });

  it("rechaza porcentajes inválidos y min > max", () => {
    expect(() => ReportsSettingsSchema.parse({ labor_target_pct_min: -1 })).toThrow();
    expect(() => ReportsSettingsSchema.parse({ labor_target_pct_max: 101 })).toThrow();
    expect(() => ReportsSettingsSchema.parse({ labor_target_pct_min: 10.5 })).toThrow();
    expect(
      () => ReportsSettingsSchema.parse({ labor_target_pct_min: 40, labor_target_pct_max: 30 }),
    ).toThrow();
  });

  it("valida low_stock_default como entero >= 0", () => {
    expect(ReportsSettingsSchema.parse({ low_stock_default: 0 }).low_stock_default).toBe(0);
    expect(() => ReportsSettingsSchema.parse({ low_stock_default: -1 })).toThrow();
    expect(() => ReportsSettingsSchema.parse({ low_stock_default: 2.5 })).toThrow();
  });
});

describe("BackupsSettingsSchema", () => {
  it("aplica defaults de respaldos", () => {
    expect(BackupsSettingsSchema.parse({})).toEqual({
      interval_minutes: 15,
      external_path: null,
      close_of_shift: true,
    });
  });

  it("no permite desactivar el intervalo automático", () => {
    expect(() => BackupsSettingsSchema.parse({ interval_minutes: 0 })).toThrow();
    expect(() => BackupsSettingsSchema.parse({ interval_minutes: -5 })).toThrow();
    expect(BackupsSettingsSchema.parse({ interval_minutes: 1 }).interval_minutes).toBe(1);
  });

  it("acepta ruta externa o null", () => {
    expect(BackupsSettingsSchema.parse({ external_path: "D:\\backups" }).external_path).toBe(
      "D:\\backups",
    );
    expect(BackupsSettingsSchema.parse({ external_path: "" }).external_path).toBeNull();
    expect(() => BackupsSettingsSchema.parse({ external_path: 123 })).toThrow();
  });

  it("exige close_of_shift booleano", () => {
    expect(BackupsSettingsSchema.parse({ close_of_shift: false }).close_of_shift).toBe(false);
    expect(() => BackupsSettingsSchema.parse({ close_of_shift: "true" })).toThrow();
  });
});

describe("NetworkSettingsSchema", () => {
  it("aplica defaults de red", () => {
    expect(NetworkSettingsSchema.parse({})).toEqual({ host_ip: "", port: 3000 });
  });

  it("valida IPv4 o cadena vacía", () => {
    expect(NetworkSettingsSchema.parse({ host_ip: "192.168.1.10" }).host_ip).toBe("192.168.1.10");
    expect(NetworkSettingsSchema.parse({ host_ip: "" }).host_ip).toBe("");
    for (const bad of ["999.1.1.1", "192.168.1", "abc", "192.168.1.10.1"]) {
      expect(() => NetworkSettingsSchema.parse({ host_ip: bad })).toThrow();
    }
  });

  it("valida puerto 1–65535 entero", () => {
    expect(NetworkSettingsSchema.parse({ port: 1 }).port).toBe(1);
    expect(NetworkSettingsSchema.parse({ port: 65535 }).port).toBe(65535);
    for (const bad of [0, 65536, 3000.5, -1]) {
      expect(() => NetworkSettingsSchema.parse({ port: bad })).toThrow();
    }
  });
});

describe("OnboardingSettingsSchema", () => {
  it("aplica defaults de onboarding", () => {
    expect(OnboardingSettingsSchema.parse({})).toEqual({
      completed_at: null,
      checklist: [],
      no_printer_mode: false,
    });
  });

  it("valida completed_at como ISO-8601 UTC o null", () => {
    expect(
      OnboardingSettingsSchema.parse({ completed_at: "2026-12-17T10:00:00.000Z" }).completed_at,
    ).toBe("2026-12-17T10:00:00.000Z");
    expect(
      OnboardingSettingsSchema.parse({ completed_at: "2026-12-17T10:00:00Z" }).completed_at,
    ).toBe("2026-12-17T10:00:00Z");
    for (const bad of ["2026-12-17", "2026-12-17 10:00:00", "not-a-date", "2026-12-17T10:00:00"]) {
      expect(() => OnboardingSettingsSchema.parse({ completed_at: bad })).toThrow();
    }
  });

  it("valida items del checklist de 7 pasos", () => {
    const parsed = OnboardingSettingsSchema.parse({
      checklist: [
        { stepId: 1, completed: true, completedAt: "2026-12-17T10:00:00.000Z" },
        { stepId: 7, completed: false },
      ],
    });
    expect(parsed.checklist).toEqual([
      { stepId: 1, completed: true, completedAt: "2026-12-17T10:00:00.000Z" },
      { stepId: 7, completed: false, completedAt: null },
    ]);
    expect(() =>
      OnboardingSettingsSchema.parse({ checklist: [{ stepId: 0, completed: false }] }),
    ).toThrow();
    expect(() =>
      OnboardingSettingsSchema.parse({ checklist: [{ stepId: 8, completed: false }] }),
    ).toThrow();
  });

  it("exige no_printer_mode booleano", () => {
    expect(OnboardingSettingsSchema.parse({ no_printer_mode: true }).no_printer_mode).toBe(true);
    expect(() => OnboardingSettingsSchema.parse({ no_printer_mode: "false" })).toThrow();
  });
});
