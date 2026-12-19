/**
 * Router tRPC `catalog` — categorías, productos, recetas e inventario (F2-10).
 * Delega en `catalogo/service.ts` e `inventario/service.ts`; dinero en centavos.
 */

import { z } from "zod";
import { STATIONS } from "../../../shared/types";
import * as catalogoService from "../../modules/catalogo/service";
import * as configuracionService from "../../modules/configuracion/service";
import * as inventarioService from "../../modules/inventario/service";
import { adminMutation, adminQuery, roleQuery, router } from "../trpc";
import { commandIdSchema, mutationContext, runMutation } from "./helpers";

const emptySchema = z.object({}).optional();

const categoryReadRoles = ["admin", "cashier", "waiter"] as const;

/**
 * P-23: una estación activa sin impresora asignada no permite guardar
 * productos, salvo que el onboarding haya activado el modo Solo KDS
 * (`onboarding.no_printer_mode=true`). Se valida con la configuración dueña
 * de impresoras y flags; el catálogo no lee esas tablas directamente.
 */
function assertProductStationPrinter(
  db: Parameters<typeof configuracionService.resolvePrinterChain>[0],
  categoryId: string,
  stationOverride: "kitchen" | "bar" | null,
): void {
  if (configuracionService.getOnboardingStatus(db).noPrinterMode) return;
  const category = catalogoService.getCategory(db, categoryId);
  if (!category) return;
  const station = stationOverride ?? category.station;
  const profile = configuracionService.getProfileSectionState(db);
  const flagKey = station === "kitchen" ? "kitchen.enabled" : "bar.enabled";
  const flag = profile.flagsByProfile[profile.activeProfileId]?.find(
    entry => entry.key === flagKey,
  );
  if (!flag?.enabled) return;
  const chain = configuracionService.resolvePrinterChain(db, {
    categoryId: category.id,
    categoryStation: category.station,
    productStationOverride: stationOverride,
  });
  if (chain.length === 0) {
    throw new configuracionService.ConfiguracionError(
      "MISSING_PRINTER",
      `La estación ${station} está activa sin impresora asignada.`,
    );
  }
}

const categoriesListSchema = z
  .object({
    activeOnly: z.boolean().optional(),
  })
  .optional();

const categoryCreateSchema = z.object({
  commandId: commandIdSchema,
  name: z.string().trim().min(1, "name es obligatorio"),
  station: z.enum(STATIONS),
  sortOrder: z.number().int().min(0).optional(),
  active: z.boolean().optional(),
});

const categoryUpdateSchema = z.object({
  commandId: commandIdSchema,
  id: z.string().trim().min(1, "id es obligatorio"),
  name: z.string().trim().min(1).optional(),
  station: z.enum(STATIONS).optional(),
  sortOrder: z.number().int().min(0).optional(),
  active: z.boolean().optional(),
});

const categoryIdCommandSchema = z.object({
  commandId: commandIdSchema,
  id: z.string().trim().min(1, "id es obligatorio"),
});

const productFields = {
  sku: z.string().trim().min(1, "sku es obligatorio"),
  name: z.string().trim().min(1, "name es obligatorio"),
  categoryId: z.string().trim().min(1, "categoryId es obligatorio"),
  sellable: z.boolean().optional(),
  ingredient: z.boolean().optional(),
  trackStock: z.boolean().optional(),
  stationOverride: z.enum(STATIONS).nullable().optional(),
  priceCents: z.number().int().min(0, "priceCents debe ser un entero ≥ 0"),
  costCents: z.number().int().min(0, "costCents debe ser un entero ≥ 0"),
  minStock: z.number().int().min(0).optional(),
  emoji: z.string().optional(),
  active: z.boolean().optional(),
};

const productCreateSchema = z.object({
  commandId: commandIdSchema,
  sku: productFields.sku,
  name: productFields.name,
  categoryId: productFields.categoryId,
  sellable: productFields.sellable,
  ingredient: productFields.ingredient,
  trackStock: productFields.trackStock,
  stationOverride: productFields.stationOverride,
  priceCents: productFields.priceCents.optional(),
  costCents: productFields.costCents.optional(),
  minStock: productFields.minStock,
  emoji: productFields.emoji,
  active: productFields.active,
});

const productUpdateSchema = z.object({
  commandId: commandIdSchema,
  id: z.string().trim().min(1, "id es obligatorio"),
  sku: productFields.sku.optional(),
  name: productFields.name.optional(),
  categoryId: productFields.categoryId.optional(),
  sellable: productFields.sellable,
  ingredient: productFields.ingredient,
  trackStock: productFields.trackStock,
  stationOverride: productFields.stationOverride,
  priceCents: productFields.priceCents.optional(),
  costCents: productFields.costCents.optional(),
  minStock: productFields.minStock,
  emoji: productFields.emoji,
  active: productFields.active,
});

const productsListSchema = z
  .object({
    categoryId: z.string().trim().min(1).optional(),
    includeInactive: z.boolean().optional(),
  })
  .optional();

const productDeactivateSchema = z.object({
  commandId: commandIdSchema,
  id: z.string().trim().min(1, "id es obligatorio"),
});

const movementsListSchema = z
  .object({
    productId: z.string().trim().min(1).optional(),
    limit: z.number().int().min(1).max(200).optional(),
  })
  .optional();

const adjustStockSchema = z.object({
  commandId: commandIdSchema,
  productId: z.string().trim().min(1, "productId es obligatorio"),
  delta: z.number().finite().refine(value => value !== 0, "delta debe ser distinto de cero"),
  reason: z.string().trim().min(1, "El motivo del ajuste es obligatorio."),
});

const recipeGetSchema = z.object({
  productId: z.string().trim().min(1, "productId es obligatorio"),
});

const recipeSetSchema = z.object({
  commandId: commandIdSchema,
  productId: z.string().trim().min(1, "productId es obligatorio"),
  items: z.array(
    z.object({
      ingredientId: z.string().trim().min(1),
      qty: z.number().positive(),
    }),
  ),
});

export const catalogRouter = router({
  categories: router({
    list: roleQuery(categoryReadRoles, categoriesListSchema, ({ ctx, input }) =>
      catalogoService.listCategories(ctx.db.connection, {
        activeOnly: input?.activeOnly,
      }),
    ),

    create: adminMutation(categoryCreateSchema, ({ ctx, input }) =>
      runMutation(
        ctx,
        input,
        { module: "catalogo", entity: "category", entityId: input.name },
        tx =>
          catalogoService.createCategory(tx, mutationContext(ctx, input.commandId), {
            name: input.name,
            station: input.station,
            sortOrder: input.sortOrder,
            active: input.active,
          }),
      ),
    ),

    update: adminMutation(categoryUpdateSchema, ({ ctx, input }) =>
      runMutation(
        ctx,
        input,
        { module: "catalogo", entity: "category", entityId: input.id },
        tx => {
          const current = catalogoService.getCategory(tx.connection, input.id);
          if (!current) {
            throw new catalogoService.CatalogoError(
              "NOT_FOUND",
              `No existe la categoría ${input.id}.`,
            );
          }
          const context = mutationContext(ctx, input.commandId);
          if (current.active && input.active === false) {
            // La baja lógica desde edición respeta la protección de productos activos.
            catalogoService.deactivateCategory(tx, context, input.id);
          }
          return catalogoService.updateCategory(tx, context, {
            id: input.id,
            name: input.name ?? current.name,
            station: input.station ?? current.station,
            sortOrder: input.sortOrder ?? current.sortOrder,
            active: input.active ?? current.active,
          });
        },
      ),
    ),

    deactivate: adminMutation(categoryIdCommandSchema, ({ ctx, input }) => {
      runMutation(
        ctx,
        input,
        { module: "catalogo", entity: "category", entityId: input.id },
        tx =>
          catalogoService.deactivateCategory(tx, mutationContext(ctx, input.commandId), input.id),
      );
      return { ok: true as const };
    }),
  }),

  products: router({
    list: roleQuery(categoryReadRoles, productsListSchema, ({ ctx, input }) =>
      catalogoService.listProducts(ctx.db.connection, {
        categoryId: input?.categoryId,
        activeOnly: input?.includeInactive ? false : true,
      }),
    ),

    stockList: roleQuery(categoryReadRoles, emptySchema, ({ ctx }) =>
      inventarioService.listStock(ctx.db.connection),
    ),

    // Kardex del ledger v2 (misma fuente que descuenta la venta y escribe el
    // ajuste). Solo admin: trae motivos y empleado de cada movimiento.
    movements: adminQuery(movementsListSchema, ({ ctx, input }) =>
      inventarioService.listMovements(ctx.db.connection, {
        productId: input?.productId,
        limit: input?.limit ?? 50,
      }),
    ),

    create: adminMutation(productCreateSchema, ({ ctx, input }) =>
      runMutation(
        ctx,
        input,
        { module: "catalogo", entity: "product", entityId: input.sku },
        tx => {
          assertProductStationPrinter(tx.connection, input.categoryId, input.stationOverride ?? null);
          return catalogoService.saveProduct(tx, mutationContext(ctx, input.commandId), {
            sku: input.sku,
            name: input.name,
            categoryId: input.categoryId,
            sellable: input.sellable,
            ingredient: input.ingredient,
            trackStock: input.trackStock,
            stationOverride: input.stationOverride,
            priceCents: input.priceCents,
            costCents: input.costCents,
            minStock: input.minStock,
            emoji: input.emoji,
            active: input.active,
          }).product;
        },
      ),
    ),

    update: adminMutation(productUpdateSchema, ({ ctx, input }) =>
      runMutation(
        ctx,
        input,
        { module: "catalogo", entity: "product", entityId: input.id },
        tx => {
          const current = catalogoService.getProduct(tx.connection, input.id);
          if (!current) {
            throw new catalogoService.CatalogoError(
              "NOT_FOUND",
              `No existe el producto ${input.id}.`,
            );
          }
          const categoryId = input.categoryId ?? current.categoryId;
          const stationOverride =
            input.stationOverride === undefined
              ? current.stationOverride
              : input.stationOverride;
          assertProductStationPrinter(tx.connection, categoryId, stationOverride);
          return catalogoService.saveProduct(tx, mutationContext(ctx, input.commandId), {
            id: current.id,
            sku: input.sku ?? current.sku,
            name: input.name ?? current.name,
            categoryId,
            sellable: input.sellable ?? current.sellable,
            ingredient: input.ingredient ?? current.ingredient,
            trackStock: input.trackStock ?? current.trackStock,
            stationOverride,
            priceCents: input.priceCents ?? current.priceCents,
            costCents: input.costCents ?? current.costCents,
            minStock: input.minStock ?? current.minStock,
            emoji: input.emoji ?? current.emoji,
            active: input.active ?? current.active,
          }).product;
        },
      ),
    ),

    deactivate: adminMutation(productDeactivateSchema, ({ ctx, input }) => {
      runMutation(
        ctx,
        input,
        { module: "catalogo", entity: "product", entityId: input.id },
        tx =>
          catalogoService.deactivateProduct(tx, mutationContext(ctx, input.commandId), input.id),
      );
      return { ok: true as const };
    }),

    adjustStock: adminMutation(adjustStockSchema, ({ ctx, input }) => {
      configuracionService.assertOnboardingComplete(ctx.db.connection);
      const result = runMutation(
        ctx,
        input,
        { module: "inventario", entity: "inventory_movement", entityId: input.productId },
        tx =>
          inventarioService.adjustInventory(tx, mutationContext(ctx, input.commandId), {
            productId: input.productId,
            qty: input.delta,
            reason: input.reason,
          }),
      );
      return { resultingStock: result.stock };
    }),
  }),

  recipes: router({
    get: roleQuery(categoryReadRoles, recipeGetSchema, ({ ctx, input }) =>
      catalogoService.getRecipe(ctx.db.connection, input.productId),
    ),

    set: adminMutation(recipeSetSchema, ({ ctx, input }) => {
      runMutation(
        ctx,
        input,
        { module: "catalogo", entity: "recipe", entityId: input.productId },
        tx =>
          catalogoService.setRecipe(tx, mutationContext(ctx, input.commandId), {
            productId: input.productId,
            lines: input.items,
          }),
      );
      return { ok: true as const };
    }),
  }),
});
