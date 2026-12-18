import { useMemo } from "react";
import { trpc } from "@/lib/trpc";
import { formatMoney } from "@shared/money";
import { FEATURE_FLAG_LABELS, type FeatureFlagKey } from "@shared/feature-flags";
import { centsToPesosInput, parsePesosToCents } from "@/lib/posFormat";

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

/** Hook compuesto para conectar secciones reales sin tocar los demás stubs. */
export function useTrpcSettingsAdapters(): SettingsSectionAdapters {
  const profile = useTrpcProfileAdapter();
  const printers = useTrpcPrintersAdapter();
  const onboarding = useTrpcOnboardingAdapter();
  const catalog = useTrpcCatalogAdapter();
  const tables = useTrpcTablesAdapter();
  return useMemo(
    () => ({
      ...createStubSettingsAdapters(),
      profile,
      printers,
      onboarding,
      catalog,
      tables,
    }),
    [profile, printers, onboarding, catalog, tables],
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
