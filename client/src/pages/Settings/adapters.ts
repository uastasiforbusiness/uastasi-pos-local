import { useMemo, useState } from "react";
import { z } from "zod";
import { trpc } from "@/lib/trpc";
import { formatMoney } from "@shared/money";
import { FEATURE_FLAG_LABELS, type FeatureFlagKey } from "@shared/feature-flags";
import {
  BackupsSettingsSchema,
  BusinessSettingsSchema,
  CashSettingsSchema,
  ReportsSettingsSchema,
  SecuritySettingsSchema,
  SessionSettingsSchema,
  TaxSettingsSchema,
} from "@shared/settings";
import type { Role } from "@shared/types";
import {
  ROLE_LABELS,
  centsToPesosInput,
  formatDateTime,
  formatHours,
  parsePesosToCents,
} from "@/lib/posFormat";

import type { CommandContext, SettingsAction, SettingsMutation } from "./contracts";
import type { SettingsSectionAdapters } from "./index";
import type { SettingsSectionId } from "./navigation";
import type {
  PrinterForm,
  PrinterRouteForm,
  PrintJobRow,
  PrinterRow,
  PrintersSectionProps,
} from "./sections/PrintersSection";
import type {
  FeatureSetting,
  ProfileCoherence,
  ProfileForm,
  ProfileSectionProps,
} from "./sections/ProfileSection";
import type { CatalogSectionProps } from "./sections/CatalogSection";
import type { TablesSectionProps } from "./sections/TablesSection";
import type { BusinessSectionProps } from "./sections/BusinessSection";
import type { StaffSectionProps, EmployeeForm, AttendanceCorrectionForm } from "./sections/StaffSection";
import type { DeliverySectionProps, DeliveryZoneForm } from "./sections/DeliverySection";
import type { PaymentsSectionProps } from "./sections/PaymentsSection";
import type { SecuritySectionProps } from "./sections/SecuritySection";
import type { CashSectionProps } from "./sections/CashSection";
import type { AuditSectionProps, AuditFilters } from "./sections/AuditSection";
import type { ReportsSectionProps } from "./sections/ReportsSection";
import type { NetworkSectionProps } from "./sections/NetworkSection";
import type { BackupsSectionProps } from "./sections/BackupsSection";

/**
 * Adaptadores provisionales para el shell administrativo.
 *
 * La UI no inventa endpoints ni reglas de negocio (`RT-13`): cada comando que
 * todavía no tiene un procedimiento tRPC real falla con un mensaje explícito en
 * lugar de simular éxito. Las consultas arrancan vacías y las llena el servidor
 * cuando el adaptador real esté conectado.
 */

function firstZodMessage(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Datos inválidos.";
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatUptime(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  return `${hours} h ${minutes} min`;
}

function triggerCsvDownload(file: { fileUrl: string; fileName: string; csv?: string }): void {
  if (typeof document === "undefined") return;
  const anchor = document.createElement("a");
  let objectUrl: string | null = null;
  if (file.csv !== undefined) {
    const blob = new Blob([file.csv], { type: "text/csv;charset=utf-8" });
    objectUrl = URL.createObjectURL(blob);
    anchor.href = objectUrl;
  } else {
    anchor.href = file.fileUrl;
  }
  anchor.download = file.fileName;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  if (objectUrl) setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
}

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

const STATION_OPTIONS = [
  { id: "kitchen", label: "Cocina" },
  { id: "bar", label: "Barra" },
  { id: "cashier", label: "Caja" },
  { id: "expo", label: "Expeditor" },
] as const;

const CODÉPAGES_UI = ["PC858", "CP850", "WPC1252"];

type StatusTone = PrinterRow["statusTone"];

function stationLabel(station: string): string {
  return STATION_OPTIONS.find(option => option.id === station)?.label ?? station;
}

function printerStatusMeta(active: boolean, status: string | undefined): Pick<PrinterRow, "statusLabel" | "statusTone"> {
  if (!active) return { statusLabel: "Inactiva", statusTone: "neutral" };
  switch (status) {
    case "online":
      return { statusLabel: "En línea", statusTone: "success" };
    case "offline":
      return { statusLabel: "Sin conexión", statusTone: "danger" };
    case "no_paper":
      return { statusLabel: "Sin papel", statusTone: "warning" };
    case "open_cover":
      return { statusLabel: "Tapa abierta", statusTone: "warning" };
    case "cutter_error":
      return { statusLabel: "Error de cuchilla", statusTone: "danger" };
    case "unknown":
      return { statusLabel: "Sin datos", statusTone: "neutral" };
    default:
      return { statusLabel: "Consultando…", statusTone: "neutral" };
  }
}

function jobStatusMeta(status: string): { statusLabel: string; statusTone: StatusTone } {
  switch (status) {
    case "queued":
      return { statusLabel: "En cola", statusTone: "info" };
    case "printing":
      return { statusLabel: "Imprimiendo", statusTone: "info" };
    case "retry":
      return { statusLabel: "Reintento", statusTone: "warning" };
    case "failed":
      return { statusLabel: "Fallido", statusTone: "danger" };
    case "dead_letter":
      return { statusLabel: "Dead letter", statusTone: "danger" };
    case "done":
      return { statusLabel: "Impreso", statusTone: "success" };
    default:
      return { statusLabel: status, statusTone: "neutral" };
  }
}

const DOCUMENT_LABELS: Record<string, string> = {
  order_delta: "Comanda delta",
  void_ticket: "Anulación",
  expo_ticket: "Expo",
  sale_ticket: "Ticket de venta",
  delivery_ticket: "Ticket delivery",
  test_print: "Prueba de impresión",
};

/**
 * Adaptador tRPC de la sección 7 (`docs/modulo-configuracion.md` §8.7, §9.5).
 *
 * La UI solo presenta el estado que devuelve el servidor y envía comandos con
 * `commandId`; el ruteo, validaciones y auditoría viven en los servicios.
 */
export function useTrpcPrintersAdapter(fallback?: PrintersSectionProps): PrintersSectionProps {
  const utils = trpc.useUtils();
  const printersQuery = trpc.printers.list.useQuery(undefined, {
    refetchInterval: 15_000,
    retry: false,
  });
  const routesQuery = trpc.printerRoutes.list.useQuery({}, {
    refetchInterval: 15_000,
    retry: false,
  });
  const jobsQuery = trpc.printJobs.list.useQuery({}, {
    refetchInterval: 5_000,
    retry: false,
  });

  const printerList = printersQuery.data ?? [];
  const statusQueries = trpc.useQueries(t =>
    printerList.map(printer =>
      t.printers.status({ id: printer.id }, { refetchInterval: 30_000, retry: false }),
    ),
  );

  const createPrinter = trpc.printers.create.useMutation();
  const updatePrinter = trpc.printers.update.useMutation();
  const deactivatePrinter = trpc.printers.deactivate.useMutation();
  const testPrinter = trpc.printers.test.useMutation();
  const setRoute = trpc.printerRoutes.set.useMutation();
  const deleteRoute = trpc.printerRoutes.delete.useMutation();
  const retryJob = trpc.printJobs.retry.useMutation();

  const routeList = routesQuery.data ?? [];
  const categoryOptions = useMemo(() => {
    const names = new Map<string, string>();
    for (const category of fallback?.data.categories ?? []) names.set(category.id, category.name);
    for (const route of routeList) {
      if (route.categoryId && !names.has(route.categoryId)) names.set(route.categoryId, route.categoryId);
    }
    return Array.from(names, ([id, name]) => ({ id, name }));
  }, [fallback?.data.categories, routeList]);

  const refresh = async () => {
    await Promise.all([
      utils.printers.list.invalidate(),
      utils.printerRoutes.list.invalidate(),
      utils.printJobs.list.invalidate(),
      utils.printers.status.invalidate(),
    ]);
  };

  const printerById = new Map(printerList.map(printer => [printer.id, printer]));
  const statusByPrinter = new Map(
    printerList.map((printer, index) => {
      const query = statusQueries[index];
      const status = query?.data?.status ?? (query?.error ? "unknown" : undefined);
      return [printer.id, status];
    }),
  );

  const printers: PrinterRow[] = printerList.map(printer => {
    const meta = printerStatusMeta(printer.active, statusByPrinter.get(printer.id));
    return {
      id: printer.id,
      name: printer.name,
      ipAddress: printer.ip,
      port: printer.port,
      station: printer.station,
      widthMm: printer.paperWidthMm,
      codepage: printer.codepage,
      supportsDleEot: printer.supportsDleEot,
      defaultFallback: printer.isDefaultFallback,
      active: printer.active,
      ...meta,
    };
  });

  const routes: PrintersSectionProps["data"]["routes"] = routeList.map(route => {
    const printer = printerById.get(route.printerId);
    const category = route.categoryId
      ? categoryOptions.find(option => option.id === route.categoryId)?.name ?? route.categoryId
      : "Ruta base";
    return {
      id: route.id,
      station: route.station,
      categoryId: route.categoryId ?? "",
      printerId: route.printerId,
      priority: route.priority,
      stationLabel: stationLabel(route.station),
      categoryLabel: category,
      printerName: printer?.name ?? route.printerId,
      active: printer?.active ?? false,
    };
  });

  const jobs: PrintJobRow[] = (jobsQuery.data ?? [])
    .filter(job => job.status !== "done")
    .map(job => {
      const statusMeta = jobStatusMeta(job.status);
      const documentLabel = DOCUMENT_LABELS[job.documentType] ?? job.documentType;
      return {
        id: job.id,
        documentLabel: `${documentLabel} · ${job.documentId}`,
        printerName: printerById.get(job.printerId)?.name ?? job.printerId,
        statusLabel: statusMeta.statusLabel,
        statusTone: statusMeta.statusTone,
        attempts: job.attempts,
        canReprint: job.status === "dead_letter" || job.status === "failed",
      };
    });

  const firstError = printersQuery.error ?? routesQuery.error ?? jobsQuery.error;
  const isSaving =
    createPrinter.isPending ||
    updatePrinter.isPending ||
    deactivatePrinter.isPending ||
    testPrinter.isPending ||
    setRoute.isPending ||
    deleteRoute.isPending ||
    retryJob.isPending;

  return {
    data: {
      printers,
      routes,
      jobs,
      stations: [...STATION_OPTIONS],
      categories: categoryOptions,
      codepages: CODÉPAGES_UI,
    },
    isLoading:
      (printersQuery.isLoading && !printersQuery.data) ||
      (routesQuery.isLoading && !routesQuery.data) ||
      (jobsQuery.isLoading && !jobsQuery.data),
    isSaving,
    error: firstError ? firstError.message : null,
    onSavePrinter: async (form: PrinterForm, context: CommandContext) => {
      const payload = {
        commandId: context.commandId,
        name: form.name,
        ipAddress: form.ipAddress,
        port: form.port,
        station: form.station,
        paperWidthMm: form.widthMm,
        codepage: form.codepage,
        supportsDleEot: form.supportsDleEot,
        isDefaultFallback: form.defaultFallback,
      };
      if (form.id) await updatePrinter.mutateAsync({ ...payload, id: form.id });
      else await createPrinter.mutateAsync(payload);
      await refresh();
    },
    onSaveRoute: async (form: PrinterRouteForm, context: CommandContext) => {
      await setRoute.mutateAsync({
        commandId: context.commandId,
        station: form.station,
        categoryId: form.categoryId || null,
        printerId: form.printerId,
        priority: form.priority,
      });
      await refresh();
    },
    onTestPrinter: async (id: string, context: CommandContext) => {
      await testPrinter.mutateAsync({ id, commandId: context.commandId });
      await refresh();
    },
    onReprintJob: async (id: string, context: CommandContext) => {
      await retryJob.mutateAsync({
        id,
        commandId: context.commandId,
        reason: "Reimpresión manual desde Configuración",
      });
      await refresh();
    },
    onDeactivatePrinter: async (id: string, context: CommandContext) => {
      await deactivatePrinter.mutateAsync({ id, commandId: context.commandId });
      await refresh();
    },
    onDeactivateRoute: async (id: string, context: CommandContext) => {
      await deleteRoute.mutateAsync({ id, commandId: context.commandId });
      await refresh();
    },
  };
}

const ONBOARDING_UI: Record<
  number,
  { title: string; description: string; targetSection: SettingsSectionId }
> = {
  1: { title: "Perfil de negocio configurado", description: "Perfil activo y nombre del negocio definidos.", targetSection: "profile" },
  2: { title: "Al menos un empleado admin con PIN", description: "Empleado activo con rol admin y PIN hasheado.", targetSection: "staff" },
  3: { title: "Al menos una impresora configurada", description: "Impresora activa o modo Solo KDS aceptado.", targetSection: "printers" },
  4: { title: "Al menos una categoría y un producto", description: "Catálogo mínimo activo para operar.", targetSection: "catalog" },
  5: { title: "Al menos una zona/mesa o delivery configurado", description: "Topología de salón o zona de delivery activa.", targetSection: "tables" },
  6: { title: "Al menos un método de pago activo", description: "Catálogo de pagos con al menos un método habilitado.", targetSection: "payments" },
  7: { title: "Test print exitoso o modo Solo KDS aceptado", description: "Job test_print en done o bypass auditado de admin.", targetSection: "printers" },
};

const FEATURE_DESCRIPTIONS: Record<FeatureFlagKey, string> = {
  "kitchen.enabled": "Comandas de cocina: activa la estación y su impresora o KDS.",
  "bar.enabled": "Comandas de barra: activa la estación y su impresora o KDS.",
  "delivery.enabled": "Pedidos a domicilio con clientes y repartidores.",
  "pickup.enabled": "Pedidos para recoger en el local.",
  "tables.enabled": "Salón con mesas y zonas configurables.",
  "expo.enabled": "Ticket consolidado de expeditor cuando `print.expo_always` está activo.",
  "kds.enabled": "Pantallas KDS para cocina y barra.",
};

const PROFILE_DESCRIPTIONS: Record<string, string> = {
  restaurante: "Mesas, cocina, barra, delivery, retiro y expo.",
  bar: "Barra activa; cocina opcional por override (La Recaída: cocina y barra activas).",
  taqueria: "Cocina rápida con delivery y retiro, sin mesas.",
  cafeteria: "Cocina, barra, mesas, delivery, retiro y expo.",
};

const EMPTY_COHERENCE: ProfileCoherence = { valid: true, status: "coherente", errors: [] };

function buildProfileFeatures(
  entries: Array<{
    key: FeatureFlagKey;
    enabled: boolean;
    isOverride: boolean;
    defaultEnabled: boolean;
  }>,
): FeatureSetting[] {
  return entries.map(entry => ({
    key: entry.key,
    label: FEATURE_FLAG_LABELS[entry.key] ?? entry.key,
    description: FEATURE_DESCRIPTIONS[entry.key] ?? "",
    enabled: entry.enabled,
    isOverride: entry.isOverride,
    defaultEnabled: entry.defaultEnabled,
  }));
}


const CATALOG_STATIONS = [
  { id: "kitchen", label: "Cocina" },
  { id: "bar", label: "Barra" },
] as const;

/**
 * Adaptador tRPC de la sección 6 (Catálogo, F4-02).
 * La UI captura precio y costo en pesos y los convierte con shared/money antes
 * de enviar centavos al servidor; no calcula stock ni reglas de negocio.
 */
export function useTrpcCatalogAdapter(): CatalogSectionProps {
  const utils = trpc.useUtils();
  const categoriesQuery = trpc.catalog.categories.list.useQuery({}, { retry: false });
  const productsQuery = trpc.catalog.products.list.useQuery(
    { includeInactive: true },
    { retry: false },
  );
  const stockQuery = trpc.catalog.products.stockList.useQuery({}, { retry: false });

  const createCategory = trpc.catalog.categories.create.useMutation();
  const updateCategory = trpc.catalog.categories.update.useMutation();
  const deactivateCategory = trpc.catalog.categories.deactivate.useMutation();
  const createProduct = trpc.catalog.products.create.useMutation();
  const updateProduct = trpc.catalog.products.update.useMutation();
  const deactivateProduct = trpc.catalog.products.deactivate.useMutation();
  const setRecipe = trpc.catalog.recipes.set.useMutation();

  const categoryList = categoriesQuery.data ?? [];
  const productList = productsQuery.data ?? [];
  const sellables = useMemo(
    () => productList.filter(product => product.sellable && product.active),
    [productList],
  );
  const recipeQueries = trpc.useQueries(t =>
    sellables.map(product =>
      t.catalog.recipes.get({ productId: product.id }, { retry: false }),
    ),
  );

  const data = useMemo<CatalogSectionProps["data"]>(() => {
    const activeByCategory = new Map<string, number>();
    for (const product of productList) {
      if (!product.active) continue;
      activeByCategory.set(
        product.categoryId,
        (activeByCategory.get(product.categoryId) ?? 0) + 1,
      );
    }
    const stockById = new Map(
      (stockQuery.data ?? []).map(row => [row.productId, row.stock]),
    );
    const nameById = new Map(productList.map(product => [product.id, product.name]));
    return {
      categories: categoryList.map(category => ({
        id: category.id,
        name: category.name,
        station: category.station,
        sortOrder: category.sortOrder,
        active: category.active,
        activeProducts: activeByCategory.get(category.id) ?? 0,
      })),
      products: productList.map(product => ({
        id: product.id,
        sku: product.sku,
        name: product.name,
        categoryId: product.categoryId,
        sellable: product.sellable,
        ingredient: product.ingredient,
        trackStock: product.trackStock,
        stationOverride: product.stationOverride ?? "",
        price: centsToPesosInput(product.priceCents),
        cost: centsToPesosInput(product.costCents),
        minStock: product.minStock,
        emoji: product.emoji,
        active: product.active,
        categoryName:
          categoryList.find(category => category.id === product.categoryId)?.name ??
          product.categoryId,
        priceLabel: formatMoney(product.priceCents),
        costLabel: formatMoney(product.costCents),
        stockLabel: String(stockById.get(product.id) ?? 0),
      })),
      ingredients: productList
        .filter(product => product.ingredient && product.active)
        .map(product => ({ id: product.id, name: product.name, sku: product.sku })),
      recipes: sellables.map((product, index) => {
        const lines = (recipeQueries[index]?.data ?? []).map(line => ({
          ingredientProductId: line.ingredientId,
          quantity: line.qty,
        }));
        return {
          id: product.id,
          productId: product.id,
          productName: product.name,
          lines,
          ingredientSummary: lines
            .map(
              line =>
                `${nameById.get(line.ingredientProductId) ?? line.ingredientProductId} × ${line.quantity}`,
            )
            .join(", "),
        };
      }),
      stock: productList.map(product => ({
        productId: product.id,
        productName: product.name,
        sku: product.sku,
        stock: stockById.get(product.id) ?? 0,
        minStock: product.minStock,
        active: product.active,
      })),
      stations: CATALOG_STATIONS.map(station => ({ ...station })),
    };
  }, [categoryList, productList, recipeQueries, sellables, stockQuery.data]);

  const refresh = async () => {
    await Promise.all([
      utils.catalog.categories.list.invalidate(),
      utils.catalog.products.list.invalidate(),
      utils.catalog.products.stockList.invalidate(),
      utils.catalog.recipes.get.invalidate(),
    ]);
  };

  const isSaving =
    createCategory.isPending ||
    updateCategory.isPending ||
    deactivateCategory.isPending ||
    createProduct.isPending ||
    updateProduct.isPending ||
    deactivateProduct.isPending ||
    setRecipe.isPending;

  return {
    data,
    isLoading: categoriesQuery.isLoading || productsQuery.isLoading || stockQuery.isLoading,
    isSaving,
    error:
      categoriesQuery.error?.message ??
      productsQuery.error?.message ??
      stockQuery.error?.message ??
      null,
    onSaveCategory: async (draft, context) => {
      const name = draft.name.trim();
      if (!name) throw new Error("Indica el nombre de la categoría.");
      if (draft.station !== "kitchen" && draft.station !== "bar") {
        throw new Error("Selecciona una estación válida (cocina o barra).");
      }
      if (!Number.isInteger(draft.sortOrder) || draft.sortOrder < 0) {
        throw new Error("El orden debe ser un entero mayor o igual a cero.");
      }
      if (draft.id) {
        await updateCategory.mutateAsync({
          commandId: context.commandId,
          id: draft.id,
          name,
          station: draft.station,
          sortOrder: draft.sortOrder,
          active: draft.active,
        });
      } else {
        await createCategory.mutateAsync({
          commandId: context.commandId,
          name,
          station: draft.station,
          sortOrder: draft.sortOrder,
          active: draft.active,
        });
      }
      await refresh();
    },
    onSaveProduct: async (draft, context) => {
      const priceCents = parsePesosToCents(draft.price);
      const costCents = parsePesosToCents(draft.cost);
      if (priceCents === null || costCents === null) {
        throw new Error("Revisa precio y costo: deben ser montos válidos en pesos.");
      }
      if (!Number.isInteger(draft.minStock) || draft.minStock < 0) {
        throw new Error("El stock mínimo debe ser un entero mayor o igual a cero.");
      }
      if (!draft.sellable && !draft.ingredient) {
        throw new Error("El producto debe ser vendible, insumo o ambos.");
      }
      if (draft.stationOverride && draft.stationOverride !== "kitchen" && draft.stationOverride !== "bar") {
        throw new Error("El override de estación debe ser cocina o barra.");
      }
      const payload = {
        commandId: context.commandId,
        sku: draft.sku.trim(),
        name: draft.name.trim(),
        categoryId: draft.categoryId,
        sellable: draft.sellable,
        ingredient: draft.ingredient,
        trackStock: draft.trackStock,
        stationOverride: draft.stationOverride
          ? (draft.stationOverride as "kitchen" | "bar")
          : null,
        priceCents,
        costCents,
        minStock: draft.minStock,
        emoji: draft.emoji.trim() || "🍽️",
        active: draft.active,
      };
      if (draft.id) {
        await updateProduct.mutateAsync({ ...payload, id: draft.id });
      } else {
        await createProduct.mutateAsync(payload);
      }
      await refresh();
    },
    onSaveRecipe: async (draft, context) => {
      if (!draft.productId) throw new Error("Selecciona un producto vendible.");
      if (draft.lines.some(line => !Number.isFinite(line.quantity) || line.quantity < 0)) {
        throw new Error("Las cantidades de insumos deben ser números ≥ 0.");
      }
      await setRecipe.mutateAsync({
        commandId: context.commandId,
        productId: draft.productId,
        items: draft.lines
          .filter(line => line.quantity > 0)
          .map(line => ({
            ingredientId: line.ingredientProductId,
            qty: line.quantity,
          })),
      });
      await refresh();
    },
    onDeactivateCategory: async (id, context) => {
      await deactivateCategory.mutateAsync({ commandId: context.commandId, id });
      await refresh();
    },
    onDeactivateProduct: async (id, context) => {
      await deactivateProduct.mutateAsync({ commandId: context.commandId, id });
      await refresh();
    },
  };
}

/**
 * Adaptador tRPC de la sección 2 (`docs/modulo-configuracion.md` §8.2).
 *
 * El estado, los defaults, el indicador `heredado/override` y la validación de
 * coherencia los calcula el servidor; la UI solo edita el borrador y envía el
 * comando con `commandId` (`RT-13`).
 */
export function useTrpcProfileAdapter(): ProfileSectionProps {
  const utils = trpc.useUtils();
  const stateQuery = trpc.business.profile.state.useQuery(undefined, {
    refetchInterval: 30_000,
    retry: false,
  });
  const configure = trpc.business.profile.configure.useMutation();

  const data = useMemo<ProfileSectionProps["data"]>(() => {
    const state = stateQuery.data;
    if (!state) {
      return {
        form: { profileId: "", features: [] },
        profiles: [],
        warnings: [],
        coherence: EMPTY_COHERENCE,
        featuresByProfile: {},
      };
    }
    const featuresByProfile: Record<string, FeatureSetting[]> = {};
    for (const profile of state.profiles) {
      featuresByProfile[profile.id] = buildProfileFeatures(state.flagsByProfile[profile.id] ?? []);
    }
    const active = state.activeProfileId;
    return {
      form: {
        profileId: active,
        features: (featuresByProfile[active] ?? []).map(feature => ({ ...feature })),
      },
      profiles: state.profiles.map(profile => ({
        id: profile.id,
        name: profile.name,
        description: PROFILE_DESCRIPTIONS[profile.id] ?? "",
      })),
      warnings: state.coherence.valid ? [] : state.coherence.errors,
      coherence: state.coherence,
      featuresByProfile,
    };
  }, [stateQuery.data]);

  const refresh = async () => {
    await Promise.all([
      utils.business.profile.state.invalidate(),
      utils.business.profile.list.invalidate(),
      utils.business.featureFlags.list.invalidate(),
      utils.business.onboarding.status.invalidate(),
    ]);
  };

  const validate = async (draft: ProfileForm): Promise<ProfileCoherence> =>
    utils.business.profile.validate.fetch({
      profileId: draft.profileId,
      flags: draft.features.map(feature => ({ key: feature.key, enabled: feature.enabled })),
    });

  return {
    data,
    isLoading: stateQuery.isLoading,
    isSaving: configure.isPending,
    error: stateQuery.error?.message ?? configure.error?.message ?? null,
    onValidate: validate,
    onSave: async (draft, context) => {
      await configure.mutateAsync({
        commandId: context.commandId,
        profileId: draft.profileId,
        flags: draft.features.map(feature => ({ key: feature.key, enabled: feature.enabled })),
      });
      await refresh();
    },
  };
}

/**
 * Adaptador tRPC de la sección `onboarding` (F3-05).
 * La UI presenta el checklist calculado por el servidor y envía comandos;
 * el bloqueo operativo y la purga del PIN viven en el backend.
 */
export function useTrpcOnboardingAdapter(): SettingsSectionAdapters["onboarding"] {
  const utils = trpc.useUtils();
  const statusQuery = trpc.business.onboarding.status.useQuery(undefined, {
    refetchInterval: 5_000,
    retry: false,
  });
  const complete = trpc.business.onboarding.complete.useMutation();
  const enableNoPrinter = trpc.business.onboarding.enableNoPrinterMode.useMutation();

  const status = statusQuery.data;
  const checklist = status?.checklist ?? [];
  const firstPending = checklist.findIndex(item => !item.completed);
  const items = checklist.map((item, index) => {
    const meta = ONBOARDING_UI[item.stepId];
    return {
      id: `step-${item.stepId}`,
      title: meta?.title ?? `Paso ${item.stepId}`,
      description: meta?.description ?? "",
      status: item.completed ? ("done" as const) : index === firstPending ? ("current" as const) : ("pending" as const),
      blocking: true,
      targetSection: meta?.targetSection,
    };
  });

  const refresh = async () => {
    await utils.business.onboarding.status.invalidate();
  };

  return {
    data: {
      completed: status?.completed ?? false,
      statusLabel: status?.completed ? (status.readOnly ? "Completado (solo lectura)" : "Completado") : "Pendiente",
      items,
      noPrinterMode: status?.noPrinterMode ?? false,
    },
    isLoading: statusQuery.isLoading,
    isSaving: complete.isPending || enableNoPrinter.isPending,
    error: statusQuery.error?.message ?? complete.error?.message ?? enableNoPrinter.error?.message ?? null,
    onEnableNoPrinterMode: async (reason: string, context: CommandContext) => {
      await enableNoPrinter.mutateAsync({ commandId: context.commandId, reason });
      await refresh();
    },
    onComplete: async (context: CommandContext) => {
      await complete.mutateAsync({ commandId: context.commandId });
      await refresh();
    },
  };
}


/**
 * Adaptador tRPC de la sección 4 (`docs/modulo-configuracion.md` §8.4, F4-01).
 * La UI captura orden, capacidad y posición; la ocupación y las validaciones
 * de baja/transferencia las resuelve el servidor.
 */
export function useTrpcTablesAdapter(): TablesSectionProps {
  const utils = trpc.useUtils();
  const zonesQuery = trpc.tables.zones.list.useQuery({}, { retry: false });
  const tablesQuery = trpc.tables.tables.list.useQuery({}, { retry: false });
  const ordersQuery = trpc.orders.list.useQuery({ openOnly: true, limit: 500 }, { retry: false });
  const profilesQuery = trpc.business.profile.list.useQuery(undefined, { retry: false });

  const createZone = trpc.tables.zones.create.useMutation();
  const updateZone = trpc.tables.zones.update.useMutation();
  const deactivateZoneMutation = trpc.tables.zones.deactivate.useMutation();
  const createTable = trpc.tables.tables.create.useMutation();
  const updateTable = trpc.tables.tables.update.useMutation();
  const deactivateTableMutation = trpc.tables.tables.deactivate.useMutation();

  const zoneList = zonesQuery.data ?? [];
  const tableList = tablesQuery.data ?? [];
  const orderList = ordersQuery.data ?? [];
  const profiles = (profilesQuery.data ?? []).map(profile => ({
    id: profile.id,
    name: profile.name,
    active: profile.active,
  }));

  const data = useMemo<TablesSectionProps["data"]>(() => {
    const zoneNameById = new Map(zoneList.map(zone => [zone.id, zone.name]));
    const ordersByTable = new Map<string, string[]>();
    for (const order of orderList) {
      if (!order.tableId) continue;
      const codes = ordersByTable.get(order.tableId) ?? [];
      codes.push(order.code);
      ordersByTable.set(order.tableId, codes);
    }
    return {
      zones: zoneList.map(zone => {
        const activeZoneTables = tableList.filter(table => table.zoneId === zone.id && table.active);
        return {
          id: zone.id,
          name: zone.name,
          profileId: zone.profileId,
          sortOrder: zone.sortOrder ?? 0,
          layout: zone.layoutJson ?? "",
          active: zone.active,
          activeTables: activeZoneTables.length,
          occupiedTables: activeZoneTables.filter(table => table.status === "occupied").length,
        };
      }),
      tables: tableList.map(table => ({
        id: table.id,
        zoneId: table.zoneId,
        zoneName: zoneNameById.get(table.zoneId) ?? table.zoneId,
        number: table.number,
        name: table.name ?? "",
        capacity: table.capacity,
        positionX: table.positionX,
        positionY: table.positionY,
        active: table.active,
        occupied: table.status === "occupied",
        openOrderCodes: ordersByTable.get(table.id) ?? [],
      })),
      profiles,
    };
  }, [orderList, profiles, tableList, zoneList]);

  const refresh = async () => {
    await Promise.all([
      utils.tables.zones.list.invalidate(),
      utils.tables.tables.list.invalidate(),
      utils.orders.list.invalidate(),
      utils.business.onboarding.status.invalidate(),
    ]);
  };

  const isSaving =
    createZone.isPending ||
    updateZone.isPending ||
    deactivateZoneMutation.isPending ||
    createTable.isPending ||
    updateTable.isPending ||
    deactivateTableMutation.isPending;

  return {
    data,
    isLoading:
      zonesQuery.isLoading ||
      tablesQuery.isLoading ||
      ordersQuery.isLoading ||
      profilesQuery.isLoading,
    isSaving,
    error:
      zonesQuery.error?.message ??
      tablesQuery.error?.message ??
      ordersQuery.error?.message ??
      profilesQuery.error?.message ??
      null,
    onSaveZone: async (draft, context) => {
      const name = draft.name.trim();
      if (!name) throw new Error("Indica el nombre de la zona.");
      if (!draft.profileId) throw new Error("Selecciona un perfil asociado.");
      if (!Number.isInteger(draft.sortOrder) || draft.sortOrder < 0) {
        throw new Error("El orden de la zona debe ser un entero mayor o igual a cero.");
      }
      const payload = {
        commandId: context.commandId,
        name,
        profileId: draft.profileId,
        layoutJson: draft.layout.trim() || null,
        sortOrder: draft.sortOrder,
        active: draft.active,
      };
      if (draft.id) {
        await updateZone.mutateAsync({ ...payload, id: draft.id });
      } else {
        await createZone.mutateAsync(payload);
      }
      await refresh();
    },
    onSaveTable: async (draft, context) => {
      const number = draft.number.trim();
      if (!draft.zoneId) throw new Error("Selecciona una zona.");
      if (!number) throw new Error("Indica el número de mesa.");
      if (!Number.isInteger(draft.capacity) || draft.capacity <= 0) {
        throw new Error("La capacidad debe ser un entero mayor a cero.");
      }
      if (!Number.isInteger(draft.positionX) || !Number.isInteger(draft.positionY)) {
        throw new Error("Las posiciones X/Y deben ser números enteros.");
      }
      const payload = {
        commandId: context.commandId,
        zoneId: draft.zoneId,
        number,
        name: draft.name.trim() || null,
        capacity: draft.capacity,
        positionX: draft.positionX,
        positionY: draft.positionY,
      };
      if (draft.id) {
        await updateTable.mutateAsync({ ...payload, id: draft.id });
      } else {
        await createTable.mutateAsync(payload);
      }
      await refresh();
    },
    onDeactivateZone: async (id, context) => {
      await deactivateZoneMutation.mutateAsync({ commandId: context.commandId, id });
      await refresh();
    },
    onDeactivateTable: async (id, context) => {
      await deactivateTableMutation.mutateAsync({ commandId: context.commandId, id });
      await refresh();
    },
  };
}

/** Sección 1: negocio e identidad (F4-05). */
export function useTrpcBusinessAdapter(): BusinessSectionProps {
  const utils = trpc.useUtils();
  const query = trpc.business.get.useQuery(undefined, { retry: false });
  const update = trpc.business.update.useMutation();

  const data = useMemo<BusinessSectionProps["data"]>(() => {
    const business = query.data;
    return {
      name: business?.name ?? "",
      rfc: business?.rfc ?? "",
      address: business?.address ?? "",
      phone: business?.phone ?? "",
      currency: business?.currency ?? "MXN",
      ivaRatePct: business?.ivaRate ?? 16,
      rounding: business?.rounding ?? "half-up",
      ticketLegend: business?.ticketLegend ?? "",
    };
  }, [query.data]);

  return {
    data,
    isLoading: query.isLoading,
    isSaving: update.isPending,
    error: query.error?.message ?? update.error?.message ?? null,
    onSave: async (draft, context) => {
      const parsedBusiness = BusinessSettingsSchema.safeParse({
        name: draft.name,
        rfc: draft.rfc.trim() || null,
        address: draft.address.trim() || null,
        phone: draft.phone.trim() || null,
        currency: "MXN",
        ticket_legend: draft.ticketLegend,
      });
      if (!parsedBusiness.success) throw new Error(firstZodMessage(parsedBusiness.error));
      const parsedTax = TaxSettingsSchema.safeParse({ iva_rate: draft.ivaRatePct, rounding: "half-up" });
      if (!parsedTax.success) throw new Error(firstZodMessage(parsedTax.error));
      await update.mutateAsync({
        commandId: context.commandId,
        name: parsedBusiness.data.name,
        rfc: parsedBusiness.data.rfc,
        address: parsedBusiness.data.address,
        phone: parsedBusiness.data.phone,
        currency: "MXN",
        ticketLegend: parsedBusiness.data.ticket_legend,
        ivaRate: parsedTax.data.iva_rate,
        rounding: parsedTax.data.rounding,
      });
      await utils.business.get.invalidate();
    },
  };
}

const STAFF_ROLES: Array<{ id: Role; label: string }> = (
  ["admin", "cashier", "waiter", "kitchen", "courier"] as const
).map(id => ({ id, label: ROLE_LABELS[id] }));

/** Sección 5: personal, PIN de sólo escritura y asistencia (F4-05). */
export function useTrpcStaffAdapter(): StaffSectionProps {
  const utils = trpc.useUtils();
  const employeesQuery = trpc.employees.list.useQuery({}, { retry: false });
  const attendanceQuery = trpc.employees.attendance.list.useQuery(undefined, { retry: false });
  const createEmployee = trpc.employees.create.useMutation();
  const updateEmployee = trpc.employees.update.useMutation();
  const deactivateEmployee = trpc.employees.deactivate.useMutation();
  const correctAttendance = trpc.employees.attendance.correct.useMutation();

  const data = useMemo<StaffSectionProps["data"]>(() => ({
    employees: (employeesQuery.data ?? []).map(employee => ({
      id: employee.id,
      name: employee.name,
      role: employee.role,
      pin: "",
      hourlyRateCents: employee.rateCentsPerHour,
      startDate: employee.hireDate ?? "",
      active: employee.active,
      roleLabel: ROLE_LABELS[employee.role] ?? employee.role,
    })),
    roles: STAFF_ROLES.map(role => ({ ...role })),
    attendance: (attendanceQuery.data ?? []).map(entry => ({
      id: entry.id,
      employeeName: entry.employeeName,
      open: entry.checkOut === null,
      checkInAt: entry.checkIn.slice(0, 16),
      checkOutAt: entry.checkOut ? entry.checkOut.slice(0, 16) : "",
      reason: entry.note ?? "",
      checkInLabel: formatDateTime(entry.checkIn),
      checkOutLabel: entry.checkOut ? formatDateTime(entry.checkOut) : "",
    })),
  }), [employeesQuery.data, attendanceQuery.data]);

  const refresh = async () => {
    await Promise.all([
      utils.employees.list.invalidate(),
      utils.employees.attendance.list.invalidate(),
    ]);
  };

  const isSaving =
    createEmployee.isPending ||
    updateEmployee.isPending ||
    deactivateEmployee.isPending ||
    correctAttendance.isPending;

  return {
    data,
    isLoading: employeesQuery.isLoading || attendanceQuery.isLoading,
    isSaving,
    error: employeesQuery.error?.message ?? attendanceQuery.error?.message ?? null,
    onSaveEmployee: async (draft: EmployeeForm, context) => {
      const baseSchema = z.object({
        name: z.string().trim().min(1, "El nombre es obligatorio.").max(120),
        role: z.enum(["admin", "cashier", "waiter", "kitchen", "courier"], {
          message: "Selecciona un rol válido.",
        }),
        hourlyRateCents: z.number().int().min(0, "La tarifa debe ser un entero de centavos ≥ 0."),
        startDate: z
          .string()
          .trim()
          .regex(/^(\d{4}-\d{2}-\d{2})?$/, "La fecha de ingreso debe tener formato YYYY-MM-DD."),
      });
      const parsed = baseSchema.safeParse(draft);
      if (!parsed.success) throw new Error(firstZodMessage(parsed.error));
      const pin = draft.pin.trim();
      if (!draft.id && !/^\d{4}$/.test(pin)) {
        throw new Error("El PIN debe tener cuatro dígitos.");
      }
      if (draft.id && pin && !/^\d{4}$/.test(pin)) {
        throw new Error("El nuevo PIN debe tener cuatro dígitos.");
      }
      const payload = {
        commandId: context.commandId,
        name: parsed.data.name,
        role: parsed.data.role,
        rateCentsPerHour: parsed.data.hourlyRateCents,
        hireDate: parsed.data.startDate || null,
        ...(pin ? { pin } : {}),
      };
      if (draft.id) await updateEmployee.mutateAsync({ ...payload, id: draft.id });
      else await createEmployee.mutateAsync(payload);
      await refresh();
    },
    onDeactivateEmployee: async (id, context) => {
      await deactivateEmployee.mutateAsync({ id, commandId: context.commandId });
      await refresh();
    },
    onCorrectAttendance: async (draft: AttendanceCorrectionForm, context) => {
      if (!draft.id) throw new Error("Selecciona un fichaje.");
      const reason = draft.reason.trim();
      if (!reason) throw new Error("El motivo de la corrección es obligatorio.");
      const checkInMs = Date.parse(draft.checkInAt);
      if (!draft.checkInAt || Number.isNaN(checkInMs)) throw new Error("La entrada corregida no es válida.");
      const checkOutMs = draft.checkOutAt ? Date.parse(draft.checkOutAt) : null;
      if (draft.checkOutAt && (checkOutMs === null || Number.isNaN(checkOutMs))) {
        throw new Error("La salida corregida no es válida.");
      }
      await correctAttendance.mutateAsync({
        commandId: context.commandId,
        id: draft.id,
        reason,
        checkIn: new Date(checkInMs).toISOString(),
        checkOut: checkOutMs === null ? null : new Date(checkOutMs).toISOString(),
      });
      await refresh();
    },
  };
}

/** Sección 8: delivery, zonas y tarifas en centavos (F4-05). */
export function useTrpcDeliveryAdapter(): DeliverySectionProps {
  const utils = trpc.useUtils();
  const zonesQuery = trpc.delivery.deliveryZones.list.useQuery(undefined, { retry: false });
  const employeesQuery = trpc.employees.list.useQuery({}, { retry: false });
  const createZone = trpc.delivery.deliveryZones.create.useMutation();
  const updateZone = trpc.delivery.deliveryZones.update.useMutation();
  const deactivateZone = trpc.delivery.deliveryZones.deactivate.useMutation();

  const data = useMemo<DeliverySectionProps["data"]>(() => ({
    zones: (zonesQuery.data ?? []).map(zone => ({
      id: zone.id,
      name: zone.name,
      feeCents: zone.feeCents,
      promisedMinutes: zone.promisedMinutes,
      active: zone.active,
      feeLabel: formatMoney(zone.feeCents),
    })),
    couriers: (employeesQuery.data ?? [])
      .filter(employee => employee.role === "courier")
      .map(employee => ({ id: employee.id, name: employee.name, active: employee.active })),
  }), [zonesQuery.data, employeesQuery.data]);

  const refresh = async () => {
    await Promise.all([
      utils.delivery.deliveryZones.list.invalidate(),
      utils.employees.list.invalidate(),
    ]);
  };

  return {
    data,
    isLoading: zonesQuery.isLoading || employeesQuery.isLoading,
    isSaving: createZone.isPending || updateZone.isPending || deactivateZone.isPending,
    error: zonesQuery.error?.message ?? employeesQuery.error?.message ?? null,
    onSaveZone: async (draft: DeliveryZoneForm, context) => {
      const parsed = z
        .object({
          name: z.string().trim().min(1, "El nombre de la zona es obligatorio.").max(100),
          feeCents: z.number().int().min(0, "La tarifa debe ser un entero de centavos ≥ 0."),
          promisedMinutes: z.number().int().positive("Los minutos prometidos deben ser un entero positivo."),
        })
        .safeParse({ name: draft.name, feeCents: draft.feeCents, promisedMinutes: draft.promisedMinutes });
      if (!parsed.success) throw new Error(firstZodMessage(parsed.error));
      const payload = {
        commandId: context.commandId,
        name: parsed.data.name,
        feeCents: parsed.data.feeCents,
        promisedMinutes: parsed.data.promisedMinutes,
      };
      if (draft.id) await updateZone.mutateAsync({ ...payload, id: draft.id });
      else await createZone.mutateAsync(payload);
      await refresh();
    },
    onDeactivateZone: async (id, context) => {
      await deactivateZone.mutateAsync({ id, commandId: context.commandId });
      await refresh();
    },
  };
}

/** Sección 9: métodos de pago y apertura manual de cajón (F4-05). */
export function useTrpcPaymentsAdapter(): PaymentsSectionProps {
  const utils = trpc.useUtils();
  const methodsQuery = trpc.payments.paymentMethods.list.useQuery(undefined, { retry: false });
  const printersQuery = trpc.printers.list.useQuery({}, { retry: false });
  const saveMethods = trpc.payments.paymentMethods.save.useMutation();
  const openDrawer = trpc.printers.openDrawer.useMutation();

  const data = useMemo<PaymentsSectionProps["data"]>(() => ({
    form: {
      methods: (methodsQuery.data ?? []).map(method => ({
        id: method.id,
        label: method.name,
        active: method.active,
        opensDrawer: method.opensDrawer,
        requiresChange: method.requiresChange,
      })),
    },
    cashierPrinterConfigured: (printersQuery.data ?? []).some(
      printer => printer.active && printer.station === "cashier",
    ),
  }), [methodsQuery.data, printersQuery.data]);

  const isSaving = saveMethods.isPending || openDrawer.isPending;

  return {
    data,
    isLoading: methodsQuery.isLoading || printersQuery.isLoading,
    isSaving,
    error: methodsQuery.error?.message ?? printersQuery.error?.message ?? null,
    onSave: async (draft, context) => {
      const parsed = z
        .object({
          methods: z
            .array(
              z.object({
                id: z.string().trim().min(1),
                active: z.boolean(),
                opensDrawer: z.boolean(),
                requiresChange: z.boolean(),
              }),
            )
            .min(1, "Agrega al menos un método de pago."),
        })
        .safeParse(draft);
      if (!parsed.success) throw new Error(firstZodMessage(parsed.error));
      await saveMethods.mutateAsync({
        commandId: context.commandId,
        methods: parsed.data.methods.map(method => ({
          id: method.id,
          active: method.active,
          opensDrawer: method.opensDrawer,
          requiresChange: method.requiresChange,
        })),
      });
      await utils.payments.paymentMethods.list.invalidate();
    },
    onOpenDrawer: async (reason, context) => {
      const parsedReason = z.string().trim().min(1, "El motivo de apertura es obligatorio.").safeParse(reason);
      if (!parsedReason.success) throw new Error(firstZodMessage(parsedReason.error));
      await openDrawer.mutateAsync({ commandId: context.commandId, reason: parsedReason.data });
    },
  };
}

/** Sección 10: seguridad, sesiones activas, rate limit e idle por rol (F4-05). */
export function useTrpcSecurityAdapter(): SecuritySectionProps {
  const utils = trpc.useUtils();
  const idleQuery = trpc.security.idleTimeouts.get.useQuery(undefined, { retry: false });
  const rateQuery = trpc.security.rateLimit.get.useQuery(undefined, { retry: false });
  const reviewQuery = trpc.security.accountReview.get.useQuery(undefined, { retry: false });
  const sessionsQuery = trpc.security.sessions.list.useQuery(undefined, { retry: false });
  const saveIdle = trpc.security.idleTimeouts.set.useMutation();
  const saveRate = trpc.security.rateLimit.set.useMutation();
  const saveReview = trpc.security.accountReview.set.useMutation();
  const revokeSessions = trpc.security.sessions.revoke.useMutation();

  const data = useMemo<SecuritySectionProps["data"]>(() => ({
    form: {
      idleMinutes: [
        { role: "cashier", roleLabel: "Cajero", minutes: idleQuery.data?.cashier ?? 10 },
        { role: "waiter", roleLabel: "Mesero", minutes: idleQuery.data?.waiter ?? 10 },
        { role: "kitchen", roleLabel: "Cocina", minutes: idleQuery.data?.kitchen ?? 15 },
        { role: "admin", roleLabel: "Administrador", minutes: idleQuery.data?.admin ?? 10 },
      ],
      pinAttemptsPerSocket: rateQuery.data?.socket ?? 5,
      pinAttemptsPerIp: rateQuery.data?.ip ?? 20,
      rateWindowMinutes: 5,
      nextAccountReviewDate: reviewQuery.data?.date ?? "",
    },
    sessionsPersistenceLabel: "Las sesiones las administra el servidor local y persisten en SQLite.",
    sessions: (sessionsQuery.data ?? []).map(session => ({
      id: session.id,
      employeeId: session.employeeId,
      employeeName: session.employeeName,
      roleLabel: ROLE_LABELS[session.role as Role] ?? session.role,
      deviceLabel: session.deviceId ?? "—",
      lastSeenLabel: formatDateTime(session.lastSeenAt),
      expiresLabel: formatDateTime(session.expiresAt),
    })),
  }), [idleQuery.data, rateQuery.data, reviewQuery.data, sessionsQuery.data]);

  const refresh = async () => {
    await Promise.all([
      utils.security.idleTimeouts.get.invalidate(),
      utils.security.rateLimit.get.invalidate(),
      utils.security.accountReview.get.invalidate(),
      utils.security.sessions.list.invalidate(),
    ]);
  };

  const isSaving =
    saveIdle.isPending || saveRate.isPending || saveReview.isPending || revokeSessions.isPending;

  return {
    data,
    isLoading: idleQuery.isLoading || rateQuery.isLoading || reviewQuery.isLoading || sessionsQuery.isLoading,
    isSaving,
    error:
      idleQuery.error?.message ??
      rateQuery.error?.message ??
      reviewQuery.error?.message ??
      sessionsQuery.error?.message ??
      null,
    onSave: async (draft, context) => {
      const minutes = (role: string) => draft.idleMinutes.find(item => item.role === role)?.minutes;
      const parsedSession = SessionSettingsSchema.safeParse({
        idle_min_cashier: minutes("cashier"),
        idle_min_waiter: minutes("waiter"),
        idle_min_kitchen: minutes("kitchen"),
        idle_min_admin: minutes("admin"),
      });
      if (!parsedSession.success) throw new Error(firstZodMessage(parsedSession.error));
      const rateParsed = z
        .object({
          pinAttemptsPerSocket: z.number().int().min(1, "Los intentos por socket deben ser ≥ 1."),
          pinAttemptsPerIp: z.number().int().min(1, "Los intentos por IP deben ser ≥ 1."),
          nextAccountReviewDate: z
            .string()
            .trim()
            .regex(/^(\d{4}-\d{2}-\d{2})?$/, "La fecha de revisión debe tener formato YYYY-MM-DD."),
        })
        .safeParse({
          pinAttemptsPerSocket: draft.pinAttemptsPerSocket,
          pinAttemptsPerIp: draft.pinAttemptsPerIp,
          nextAccountReviewDate: draft.nextAccountReviewDate,
        });
      if (!rateParsed.success) throw new Error(firstZodMessage(rateParsed.error));
      const parsedSecurity = SecuritySettingsSchema.safeParse({
        pin_rate_socket: rateParsed.data.pinAttemptsPerSocket,
        pin_rate_ip: rateParsed.data.pinAttemptsPerIp,
        audit_retention_days: 365,
        next_account_review_date: rateParsed.data.nextAccountReviewDate || null,
      });
      if (!parsedSecurity.success) throw new Error(firstZodMessage(parsedSecurity.error));
      await saveIdle.mutateAsync({
        commandId: `${context.commandId}:idle`,
        cashier: parsedSession.data.idle_min_cashier,
        waiter: parsedSession.data.idle_min_waiter,
        kitchen: parsedSession.data.idle_min_kitchen,
        admin: parsedSession.data.idle_min_admin,
      });
      await saveRate.mutateAsync({
        commandId: `${context.commandId}:rate`,
        socket: parsedSecurity.data.pin_rate_socket,
        ip: parsedSecurity.data.pin_rate_ip,
      });
      await saveReview.mutateAsync({
        commandId: `${context.commandId}:review`,
        date: parsedSecurity.data.next_account_review_date,
      });
      await refresh();
    },
    onRevokeSessions: async (employeeId, context) => {
      await revokeSessions.mutateAsync({
        commandId: context.commandId,
        ...(employeeId ? { employeeId } : {}),
        reason: employeeId
          ? "Revocación administrativa desde Seguridad."
          : "Revocación global desde Seguridad.",
      });
      await refresh();
    },
  };
}

/** Sección 11: caja, redondeo, motivos e historial de cortes (F4-05). */
export function useTrpcCashAdapter(): CashSectionProps {
  const utils = trpc.useUtils();
  const settingsQuery = trpc.cash.settings.get.useQuery(undefined, { retry: false });
  const shiftsQuery = trpc.cash.shifts.useQuery(undefined, { retry: false });
  const saveSettings = trpc.cash.settings.set.useMutation();

  const roundingOptions = [
    { cents: 50, label: "$0.50" },
    { cents: 100, label: "$1.00" },
    { cents: 500, label: "$5.00" },
    { cents: 1000, label: "$10.00" },
  ];

  const data = useMemo<CashSectionProps["data"]>(() => ({
    form: {
      minimumOpeningCents: settingsQuery.data?.minimumOpeningCents ?? 0,
      cashRoundingCents: settingsQuery.data?.cashRoundingCents ?? 50,
    },
    roundingOptions,
    movementReasons: (settingsQuery.data?.movementTypes ?? []).map(label => ({
      id: label,
      label,
      direction: "out",
      active: true,
    })),
    shifts: (shiftsQuery.data ?? []).map(shift => ({
      id: shift.id,
      folio: shift.code,
      openedLabel: formatDateTime(shift.openedAt),
      closedLabel: shift.closedAt ? formatDateTime(shift.closedAt) : "—",
      differenceLabel: shift.differenceCents === null ? "—" : formatMoney(shift.differenceCents),
      statusLabel: shift.status === "open" ? "Abierto" : "Cerrado",
      statusTone: (shift.status === "open" ? "info" : "neutral") as "info" | "neutral",
    })),
  }), [settingsQuery.data, shiftsQuery.data]);

  const refresh = async () => {
    await Promise.all([
      utils.cash.settings.get.invalidate(),
      utils.cash.shifts.invalidate(),
    ]);
  };

  return {
    data,
    isLoading: settingsQuery.isLoading || shiftsQuery.isLoading,
    isSaving: saveSettings.isPending,
    error: settingsQuery.error?.message ?? shiftsQuery.error?.message ?? null,
    onSave: async (draft, context) => {
      const parsed = CashSettingsSchema.safeParse({
        min_fund_cents: draft.minimumOpeningCents,
        rounding_cents: draft.cashRoundingCents,
        movement_types: settingsQuery.data?.movementTypes ?? [],
      });
      if (!parsed.success) throw new Error(firstZodMessage(parsed.error));
      await saveSettings.mutateAsync({
        commandId: context.commandId,
        minimumOpeningCents: parsed.data.min_fund_cents,
        cashRoundingCents: parsed.data.rounding_cents,
        movementTypes: parsed.data.movement_types,
      });
      await refresh();
    },
    onAddMovementReason: async (draft, context) => {
      const parsed = z
        .object({
          label: z.string().trim().min(1, "El motivo es obligatorio.").max(120),
          direction: z.enum(["in", "out"]).optional(),
        })
        .safeParse(draft);
      if (!parsed.success) throw new Error(firstZodMessage(parsed.error));
      const current = settingsQuery.data?.movementTypes ?? [];
      if (current.includes(parsed.data.label)) throw new Error("El motivo ya existe.");
      const parsedCash = CashSettingsSchema.safeParse({
        min_fund_cents: settingsQuery.data?.minimumOpeningCents ?? 0,
        rounding_cents: settingsQuery.data?.cashRoundingCents ?? 50,
        movement_types: [...current, parsed.data.label],
      });
      if (!parsedCash.success) throw new Error(firstZodMessage(parsedCash.error));
      await saveSettings.mutateAsync({
        commandId: context.commandId,
        minimumOpeningCents: parsedCash.data.min_fund_cents,
        cashRoundingCents: parsedCash.data.rounding_cents,
        movementTypes: parsedCash.data.movement_types,
      });
      await refresh();
    },
    onDeactivateMovementReason: async (id, context) => {
      const current = settingsQuery.data?.movementTypes ?? [];
      const next = current.filter(label => label !== id);
      await saveSettings.mutateAsync({
        commandId: context.commandId,
        minimumOpeningCents: settingsQuery.data?.minimumOpeningCents ?? 0,
        cashRoundingCents: settingsQuery.data?.cashRoundingCents ?? 50,
        movementTypes: next,
      });
      await refresh();
    },
  };
}

const EMPTY_AUDIT_FILTERS: AuditFilters = { actorId: "", module: "", action: "", from: "", to: "" };

/** Sección 12: visor de auditoría, retención, CSV y señales de fraude (F4-05). */
export function useTrpcAuditAdapter(): AuditSectionProps {
  const utils = trpc.useUtils();
  const [filters, setFilters] = useState<AuditFilters>(EMPTY_AUDIT_FILTERS);
  const filterInput = {
    actor: filters.actorId || undefined,
    module: filters.module || undefined,
    action: filters.action || undefined,
    from: filters.from || undefined,
    to: filters.to || undefined,
  };
  const entriesQuery = trpc.audit.list.useQuery({ ...filterInput, limit: 200 }, { retry: false });
  const allQuery = trpc.audit.list.useQuery({ limit: 200 }, { retry: false });
  const fraudQuery = trpc.audit.fraudAlerts.list.useQuery(
    { from: filters.from || undefined, to: filters.to || undefined },
    { retry: false },
  );
  const retentionQuery = trpc.audit.retention.get.useQuery(undefined, { retry: false });
  const saveRetention = trpc.audit.retention.set.useMutation();

  const data = useMemo<AuditSectionProps["data"]>(() => {
    const allEntries = allQuery.data ?? [];
    const actors = Array.from(
      new Map(allEntries.map(entry => [entry.actorId, entry.actorName])).entries(),
    ).map(([id, name]) => ({ id, name }));
    const modules = Array.from(new Set(allEntries.map(entry => entry.module))).sort();
    const actions = Array.from(new Set(allEntries.map(entry => entry.action))).sort();
    const severityTone = (severity: string): StatusTone =>
      severity === "critical" || severity === "high" ? "danger" : severity === "medium" ? "warning" : "info";
    const severityLabel = (severity: string) =>
      severity === "critical" ? "Crítica" : severity === "high" ? "Alta" : severity === "medium" ? "Media" : "Baja";
    return {
      filters,
      retention: { retentionDays: retentionQuery.data?.days ?? 365 },
      actors,
      modules,
      actions,
      entries: (entriesQuery.data ?? []).map(entry => ({
        id: entry.id,
        createdLabel: formatDateTime(entry.createdAt),
        actorName: entry.actorName,
        module: entry.module,
        action: entry.action,
        entity: entry.entity,
        detail: entry.detail ?? entry.reason ?? "—",
        previousValue: entry.previousValue ?? "",
        newValue: entry.newValue ?? "",
      })),
      fraudAlerts: (fraudQuery.data ?? []).map(signal => ({
        id: signal.id,
        title: signal.title,
        description: signal.description,
        severityLabel: severityLabel(signal.severity),
        tone: severityTone(signal.severity),
      })),
    };
  }, [filterInput.actor, filterInput.module, filterInput.action, filterInput.from, filterInput.to, filters, entriesQuery.data, allQuery.data, fraudQuery.data, retentionQuery.data]);

  const isSaving = saveRetention.isPending;
  return {
    data,
    isLoading: entriesQuery.isLoading || retentionQuery.isLoading,
    isSaving,
    error: entriesQuery.error?.message ?? retentionQuery.error?.message ?? null,
    onFiltersChange: next => setFilters({ ...next }),
    onExport: async nextFilters => {
      const file = await utils.audit.exportCsv.fetch({
        actor: nextFilters.actorId || undefined,
        module: nextFilters.module || undefined,
        action: nextFilters.action || undefined,
        from: nextFilters.from || undefined,
        to: nextFilters.to || undefined,
        limit: 1000,
      });
      triggerCsvDownload(file);
    },
    onSaveRetention: async (draft, context) => {
      const parsed = z
        .object({ retentionDays: z.number().int().min(365, "La retención mínima es de 365 días.") })
        .safeParse(draft);
      if (!parsed.success) throw new Error(firstZodMessage(parsed.error));
      await saveRetention.mutateAsync({
        commandId: context.commandId,
        days: parsed.data.retentionDays,
      });
      await Promise.all([
        utils.audit.retention.get.invalidate(),
        utils.audit.list.invalidate(),
      ]);
    },
  };
}

/** Sección 13: umbrales de reportes y exportación CSV (F4-05). */
export function useTrpcReportsAdapter(): ReportsSectionProps {
  const utils = trpc.useUtils();
  const thresholdsQuery = trpc.reports.admin.thresholds.get.useQuery(undefined, { retry: false });
  const operationalQuery = trpc.reports.shift.summary.useQuery(undefined, { retry: false });
  const auditQuery = trpc.reports.admin.audit.list.useQuery({ page: 1, pageSize: 1 }, { retry: false });
  const saveThresholds = trpc.reports.admin.thresholds.set.useMutation();

  const data = useMemo<ReportsSectionProps["data"]>(() => {
    const thresholds = thresholdsQuery.data;
    const form = {
      laborTargetMin: thresholds?.laborTargetMin ?? 25,
      laborTargetMax: thresholds?.laborTargetMax ?? 35,
      lowStockDefault: thresholds?.lowStockDefault ?? 5,
      cashDifferencePercent: thresholds?.cashDifferencePercent ?? 5,
      cashDifferencePesos: centsToPesosInput(thresholds?.cashDifferenceCents ?? 10_000),
      maxDiscountPercent: thresholds?.maxDiscountPercent ?? 20,
      maxDiscountPesos: centsToPesosInput(thresholds?.maxDiscountCents ?? 5_000),
      fraudSignalsEnabled: thresholds?.fraudSignalsEnabled ?? true,
    };
    const warnings = thresholds?.warnings ?? [];
    const operational = operationalQuery.data;
    const audit = auditQuery.data;
    const reports: ReportsSectionProps["data"]["reports"] = [];
    if (operational) {
      reports.push({
        id: "operational",
        title: "Reporte operativo",
        description: `${operational.salesCount} venta(s); costo laboral aproximado`,
        updatedLabel: formatDateTime(operational.generatedAt),
        metrics: [
          { label: "Ingresos", value: formatMoney(operational.revenueCents) },
          { label: "Ticket promedio", value: formatMoney(operational.averageTicketCents) },
          { label: operational.approximateProfitLabel, value: formatMoney(operational.approximateProfitCents) },
          { label: "Costo laboral (aprox.)", value: formatMoney(operational.labor.costCents) },
          { label: "Horas laborales", value: formatHours(operational.labor.hours) },
          { label: "Stock bajo", value: String(operational.lowStock.length) },
        ],
      });
    }
    if (audit) {
      reports.push({
        id: "audit",
        title: "Reporte de auditoría",
        description: `${audit.total} entrada(s) en el rango consultado`,
        updatedLabel: formatDateTime(audit.generatedAt),
        metrics: [{ label: "Entradas", value: String(audit.total) }],
      });
    }
    return { form, warnings, reports };
  }, [thresholdsQuery.data, operationalQuery.data, auditQuery.data]);

  return {
    data,
    isLoading: thresholdsQuery.isLoading || operationalQuery.isLoading,
    isSaving: saveThresholds.isPending,
    error:
      thresholdsQuery.error?.message ??
      operationalQuery.error?.message ??
      auditQuery.error?.message ??
      null,
    onSave: async (draft, context) => {
      const cashDifferenceCents = parsePesosToCents(draft.cashDifferencePesos);
      const maxDiscountCents = parsePesosToCents(draft.maxDiscountPesos);
      if (cashDifferenceCents === null || maxDiscountCents === null) {
        throw new Error("Revisa los montos en MXN: deben ser cantidades válidas.");
      }
      const parsed = ReportsSettingsSchema.safeParse({
        labor_target_pct_min: draft.laborTargetMin,
        labor_target_pct_max: draft.laborTargetMax,
        low_stock_default: draft.lowStockDefault,
        cash_difference_percent: draft.cashDifferencePercent,
        cash_difference_cents: cashDifferenceCents,
        max_discount_percent: draft.maxDiscountPercent,
        max_discount_cents: maxDiscountCents,
        fraud_signals_enabled: draft.fraudSignalsEnabled,
      });
      if (!parsed.success) throw new Error(firstZodMessage(parsed.error));
      await saveThresholds.mutateAsync({
        commandId: context.commandId,
        laborTargetMin: parsed.data.labor_target_pct_min,
        laborTargetMax: parsed.data.labor_target_pct_max,
        lowStockDefault: parsed.data.low_stock_default,
        cashDifferencePercent: parsed.data.cash_difference_percent,
        cashDifferenceCents: parsed.data.cash_difference_cents,
        maxDiscountPercent: parsed.data.max_discount_percent,
        maxDiscountCents: parsed.data.max_discount_cents,
        fraudSignalsEnabled: parsed.data.fraud_signals_enabled,
      });
      await Promise.all([
        utils.reports.admin.thresholds.get.invalidate(),
        utils.reports.shift.summary.invalidate(),
        utils.reports.sales.list.invalidate(),
        utils.reports.admin.audit.list.invalidate(),
      ]);
    },
    onExport: async (reportId, range) => {
      if (reportId === "audit") {
        const file = await utils.reports.admin.audit.csv.fetch({
          from: range?.from,
          to: range?.to,
        });
        triggerCsvDownload(file);
        return;
      }
      const file = await utils.reports.sales.csv.fetch({
        dataset: "sales",
        from: range?.from,
        to: range?.to,
      });
      triggerCsvDownload(file);
    },
  };
}

/** Sección 14: red, servidor, health en vivo y estaciones conectadas (F4-05). */
export function useTrpcNetworkAdapter(): NetworkSectionProps {
  const utils = trpc.useUtils();
  const statusQuery = trpc.network.status.useQuery(undefined, {
    refetchInterval: 10_000,
    retry: false,
  });
  const stationsQuery = trpc.network.stations.useQuery(undefined, {
    refetchInterval: 10_000,
    retry: false,
  });
  const healthQuery = trpc.network.health.useQuery(undefined, {
    refetchInterval: 10_000,
    retry: false,
  });

  const data = useMemo<NetworkSectionProps["data"]>(() => {
    const status = statusQuery.data;
    const host = status?.ip ?? "127.0.0.1";
    const port = status?.port ?? 3000;
    const health = healthQuery.data;
    const checks: NetworkSectionProps["data"]["health"] = [];
    if (health) {
      checks.push({
        id: "db",
        label: "Base de datos local",
        detail: health.db.ok
          ? `SELECT 1 OK (${health.db.latencyMs} ms)`
          : health.db.error ?? "Sin respuesta de SQLite.",
        statusLabel: health.db.ok ? "Operativa" : "Error",
        tone: health.db.ok ? "success" : "danger",
      });
      checks.push({
        id: "printQueue",
        label: "Cola de impresión",
        detail: `Profundidad ${health.printQueue.depth} · dead letter ${health.printQueue.deadLetter}`,
        statusLabel: health.printQueue.deadLetter > 0 ? "Advertencia" : "Operativa",
        tone: health.printQueue.deadLetter > 0 ? "warning" : "success",
      });
      checks.push({
        id: "backups",
        label: "Respaldos",
        detail: `${health.backups.count} respaldo(s); último ${health.backups.lastBackupAt ? formatDateTime(health.backups.lastBackupAt) : "sin registro"}`,
        statusLabel: health.backups.stale ? "Desactualizado" : "Al día",
        tone: health.backups.stale ? "warning" : "success",
      });
      checks.push({
        id: "migration",
        label: "Migración v1 → v2",
        detail: health.migration.completedAt
          ? `Completada ${formatDateTime(health.migration.completedAt)}`
          : "Sin migración registrada.",
        statusLabel: health.migration.diverged ? "Divergente" : "OK",
        tone: health.migration.diverged ? "danger" : "success",
      });
      checks.push({
        id: "sockets",
        label: "Sockets conectados",
        detail: `${health.sockets.connected} conexión(es) activas.`,
        statusLabel: health.sockets.connected > 0 ? "Conectado" : "Sin conexiones",
        tone: health.sockets.connected > 0 ? "success" : "neutral",
      });
      for (const warning of health.warnings) {
        checks.push({
          id: warning.code,
          label: warning.code,
          detail: warning.message,
          statusLabel: "Advertencia",
          tone: "warning",
        });
      }
    }
    return {
      server: {
        lanAddress: host,
        portLabel: String(port),
        uptimeLabel: formatUptime(status?.uptime ?? 0),
        version: status?.version ?? "1.0.0",
        build: status?.build ?? "local",
        serverUrl: `http://${host}:${port}`,
      },
      health: checks,
      stations: (stationsQuery.data ?? []).map(station => ({
        id: station.id,
        name: station.station ? `${station.name} · ${stationLabel(station.station)}` : station.name,
        roleLabel: ROLE_LABELS[station.role as Role] ?? station.role,
        lastActivityLabel: formatDateTime(station.lastActivityAt),
        ipAddress: station.ipAddress,
        statusLabel: "Conectada",
        tone: "success" as const,
      })),
    };
  }, [statusQuery.data, stationsQuery.data, healthQuery.data]);

  return {
    data,
    isLoading: statusQuery.isLoading || stationsQuery.isLoading || healthQuery.isLoading,
    error: statusQuery.error?.message ?? stationsQuery.error?.message ?? healthQuery.error?.message ?? null,
    onRefresh: async () => {
      await Promise.all([
        utils.network.status.invalidate(),
        utils.network.stations.invalidate(),
        utils.network.health.invalidate(),
      ]);
    },
  };
}

/** Sección 15: respaldos manuales/automáticos y restore con doble confirmación (F4-05). */
export function useTrpcBackupsAdapter(): BackupsSectionProps {
  const utils = trpc.useUtils();
  const statusQuery = trpc.backups.status.useQuery(undefined, {
    refetchInterval: 15_000,
    retry: false,
  });
  const listQuery = trpc.backups.list.useQuery(undefined, { retry: false });
  const createBackup = trpc.backups.create.useMutation();
  const restoreBackup = trpc.backups.restore.useMutation();
  const saveSchedule = trpc.backups.schedule.set.useMutation();

  const data = useMemo<BackupsSectionProps["data"]>(() => {
    const status = statusQuery.data;
    return {
      form: {
        intervalMinutes: status?.intervalMinutes ?? 15,
        externalPath: status?.externalPath ?? "",
        onShiftClose: status?.closeOfShift ?? true,
      },
      status: {
        autoEnabled: status?.autoEnabled ?? true,
        lastAutoLabel: status?.lastAutoAt
          ? formatDateTime(status.lastAutoAt)
          : "Sin respaldos automáticos aún",
        lastAutoError: status?.lastAutoError ?? null,
        lastExternalLabel: status?.lastExternalAt
          ? formatDateTime(status.lastExternalAt)
          : "Sin copia externa registrada",
      },
      backups: (listQuery.data ?? []).map(backup => ({
        id: backup.fileId,
        createdLabel: formatDateTime(backup.createdAt),
        sizeLabel: formatBytes(backup.sizeBytes),
        verified: backup.verified ?? true,
        locationLabel: `Local · ${backup.fileId}`,
      })),
    };
  }, [statusQuery.data, listQuery.data]);

  const refresh = async () => {
    await Promise.all([
      utils.backups.status.invalidate(),
      utils.backups.list.invalidate(),
    ]);
  };

  const isSaving = createBackup.isPending || restoreBackup.isPending || saveSchedule.isPending;

  return {
    data,
    isLoading: statusQuery.isLoading || listQuery.isLoading,
    isSaving,
    error: statusQuery.error?.message ?? listQuery.error?.message ?? null,
    onSave: async (draft, context) => {
      const parsed = BackupsSettingsSchema.safeParse({
        interval_minutes: draft.intervalMinutes,
        external_path: draft.externalPath.trim() || null,
        close_of_shift: draft.onShiftClose,
      });
      if (!parsed.success) throw new Error(firstZodMessage(parsed.error));
      await saveSchedule.mutateAsync({
        commandId: context.commandId,
        intervalMinutes: parsed.data.interval_minutes,
        externalPath: parsed.data.external_path ?? "",
        closeOfShift: parsed.data.close_of_shift,
      });
      await refresh();
    },
    onCreateBackup: async context => {
      await createBackup.mutateAsync({ commandId: context.commandId });
      await refresh();
    },
    onRestore: async (id, reason, context) => {
      const parsedReason = z
        .string()
        .trim()
        .min(1, "El motivo de la restauración es obligatorio.")
        .max(300)
        .safeParse(reason);
      if (!parsedReason.success) throw new Error(firstZodMessage(parsedReason.error));
      await restoreBackup.mutateAsync({
        commandId: context.commandId,
        fileId: id,
        reason: parsedReason.data,
        confirmation: "RESTORE",
      });
      await Promise.allSettled([
        utils.backups.status.invalidate(),
        utils.backups.list.invalidate(),
      ]);
    },
  };
}

/** Hook compuesto para conectar secciones reales sin tocar los demás stubs. */
export function useTrpcSettingsAdapters(): SettingsSectionAdapters {
  const business = useTrpcBusinessAdapter();
  const profile = useTrpcProfileAdapter();
  const printers = useTrpcPrintersAdapter();
  const onboarding = useTrpcOnboardingAdapter();
  const catalog = useTrpcCatalogAdapter();
  const tables = useTrpcTablesAdapter();
  const staff = useTrpcStaffAdapter();
  const delivery = useTrpcDeliveryAdapter();
  const payments = useTrpcPaymentsAdapter();
  const security = useTrpcSecurityAdapter();
  const cash = useTrpcCashAdapter();
  const audit = useTrpcAuditAdapter();
  const reports = useTrpcReportsAdapter();
  const network = useTrpcNetworkAdapter();
  const backups = useTrpcBackupsAdapter();
  return useMemo(
    () => ({
      ...createStubSettingsAdapters(),
      business,
      profile,
      printers,
      onboarding,
      catalog,
      tables,
      staff,
      delivery,
      payments,
      security,
      cash,
      audit,
      reports,
      network,
      backups,
    }),
    [
      business,
      profile,
      printers,
      onboarding,
      catalog,
      tables,
      staff,
      delivery,
      payments,
      security,
      cash,
      audit,
      reports,
      network,
      backups,
    ],
  );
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
        coherence: EMPTY_COHERENCE,
        featuresByProfile: {},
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
      data: { categories: [], products: [], recipes: [], ingredients: [], stock: [], stations: [] },
      onSaveCategory: stubMutation("Catálogo"),
      onSaveProduct: stubMutation("Catálogo"),
      onSaveRecipe: stubMutation("Catálogo"),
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
        sessions: [],
      },
      onSave: stubMutation("Sesiones y seguridad"),
      onRevokeSessions: async () => {
        throw unavailable("Sesiones y seguridad");
      },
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
        form: {
          laborTargetMin: 25,
          laborTargetMax: 35,
          lowStockDefault: 5,
          cashDifferencePercent: 5,
          cashDifferencePesos: "100",
          maxDiscountPercent: 20,
          maxDiscountPesos: "50",
          fraudSignalsEnabled: true,
        },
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
        form: { intervalMinutes: 15, externalPath: "", onShiftClose: true },
        status: {
          autoEnabled: true,
          lastAutoLabel: "Sin respaldos automáticos aún",
          lastAutoError: null,
          lastExternalLabel: "Sin copia externa registrada",
        },
        backups: [],
      },
      onSave: stubMutation("Respaldos"),
      onCreateBackup: stubAction("Respaldos"),
      onRestore: async () => {
        throw unavailable("Respaldos");
      },
    },
  };
}
