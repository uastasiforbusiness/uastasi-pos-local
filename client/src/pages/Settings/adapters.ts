import type { SettingsSectionAdapters } from "./index";
import type { CommandContext, SettingsAction, SettingsMutation } from "./contracts";

/**
 * Adaptadores provisionales para el shell administrativo.
 *
 * La UI no inventa endpoints ni reglas de negocio (`RT-13`): cada comando que
 * todavía no tiene un procedimiento tRPC real falla con un mensaje explícito en
 * lugar de simular éxito. Las consultas arrancan vacías y las llena el servidor
 * cuando el adaptador real esté conectado.
 */

function unavailable(section: string): Error {
  return new Error(`La sección “${section}” aún no está conectada al servidor local.`);
}

function stubMutation<T>(section: string): SettingsMutation<T> {
  return async () => {
    throw unavailable(section);
  };
}

function stubAction(section: string): SettingsAction {
  return async () => {
    throw unavailable(section);
  };
}

function stubCommand(section: string): (id: string, context: CommandContext) => Promise<void> {
  return async () => {
    throw unavailable(section);
  };
}

export function createStubSettingsAdapters(): SettingsSectionAdapters {
  return {
    business: {
      data: {
        name: "",
        rfc: "",
        address: "",
        phone: "",
        currency: "MXN",
        ivaRatePct: 16,
        rounding: "half-up",
        ticketLegend: "",
      },
      onSave: stubMutation("Negocio"),
    },
    profile: {
      data: {
        form: { profileId: "", features: [] },
        profiles: [],
        warnings: [],
      },
      onSave: stubMutation("Perfil y módulos activos"),
    },
    onboarding: {
      data: { completed: false, statusLabel: "Pendiente", items: [], noPrinterMode: false },
      onEnableNoPrinterMode: stubMutation("Activación inicial"),
      onComplete: stubAction("Activación inicial"),
    },
    tables: {
      data: { zones: [], tables: [], profiles: [] },
      onSaveZone: stubMutation("Mesas y zonas"),
      onSaveTable: stubMutation("Mesas y zonas"),
      onDeactivateZone: stubCommand("Mesas y zonas"),
      onDeactivateTable: stubCommand("Mesas y zonas"),
    },
    staff: {
      data: { employees: [], roles: [], attendance: [] },
      onSaveEmployee: stubMutation("Personal"),
      onDeactivateEmployee: stubCommand("Personal"),
      onCorrectAttendance: stubMutation("Personal"),
    },
    catalog: {
      data: { categories: [], products: [], recipes: [], stations: [] },
      onSaveCategory: stubMutation("Catálogo"),
      onSaveProduct: stubMutation("Catálogo"),
      onSaveRecipe: stubMutation("Catálogo"),
      onAdjustInventory: stubMutation("Catálogo"),
      onDeactivateCategory: stubCommand("Catálogo"),
      onDeactivateProduct: stubCommand("Catálogo"),
    },
    printers: {
      data: {
        printers: [],
        routes: [],
        jobs: [],
        stations: [],
        categories: [],
        codepages: ["PC858", "CP850", "WPC1252"],
      },
      onSavePrinter: stubMutation("Impresoras y ruteo"),
      onSaveRoute: stubMutation("Impresoras y ruteo"),
      onTestPrinter: stubCommand("Impresoras y ruteo"),
      onReprintJob: stubCommand("Impresoras y ruteo"),
      onDeactivatePrinter: stubCommand("Impresoras y ruteo"),
      onDeactivateRoute: stubCommand("Impresoras y ruteo"),
    },
    delivery: {
      data: { zones: [], couriers: [] },
      onSaveZone: stubMutation("Delivery"),
      onDeactivateZone: stubCommand("Delivery"),
    },
    payments: {
      data: { form: { methods: [] }, cashierPrinterConfigured: false },
      onSave: stubMutation("Pagos"),
      onOpenDrawer: stubCommand("Pagos"),
    },
    security: {
      data: {
        form: {
          idleMinutes: [],
          pinAttemptsPerSocket: 5,
          pinAttemptsPerIp: 10,
          rateWindowMinutes: 5,
          nextAccountReviewDate: "",
        },
        sessionsPersistenceLabel: "Las sesiones las administra el servidor local.",
      },
      onSave: stubMutation("Sesiones y seguridad"),
    },
    cash: {
      data: {
        form: { minimumOpeningCents: 0, cashRoundingCents: 0 },
        roundingOptions: [],
        movementReasons: [],
        shifts: [],
      },
      onSave: stubMutation("Caja y turnos"),
      onAddMovementReason: stubMutation("Caja y turnos"),
      onDeactivateMovementReason: stubCommand("Caja y turnos"),
    },
    audit: {
      data: {
        filters: { actorId: "", module: "", action: "", from: "", to: "" },
        retention: { retentionDays: 365 },
        actors: [],
        modules: [],
        actions: [],
        entries: [],
        fraudAlerts: [],
      },
      onFiltersChange: () => undefined,
      onExport: async () => {
        throw unavailable("Auditoría");
      },
      onSaveRetention: stubMutation("Auditoría"),
    },
    reports: {
      data: {
        form: { laborTargetPct: 30, defaultLowStock: 0 },
        warnings: [],
        reports: [],
      },
      onSave: stubMutation("Reportes"),
      onExport: async () => {
        throw unavailable("Reportes");
      },
    },
    network: {
      data: {
        server: { lanAddress: "", portLabel: "", uptimeLabel: "", version: "", build: "", serverUrl: "" },
        health: [],
        stations: [],
      },
      onRefresh: async () => {
        throw unavailable("Red y servidor");
      },
    },
    backups: {
      data: {
        form: { intervalMinutes: 15, externalPath: "", onShiftClose: true, dailyExternal: false },
        backups: [],
      },
      onSave: stubMutation("Respaldos"),
      onCreateBackup: stubAction("Respaldos"),
      onRestore: stubCommand("Respaldos"),
    },
  };
}
