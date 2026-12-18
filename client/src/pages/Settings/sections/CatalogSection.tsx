import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, BookOpen, Boxes, Pencil, Plus, Trash2 } from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { parsePesosToCents } from "@/lib/posFormat";

import { ConfirmAction } from "../components/ConfirmAction";
import { EmptyState } from "../components/EmptyState";
import { controlClassName, FormField } from "../components/FormField";
import { SaveBar } from "../components/SaveBar";
import { Panel, SectionShell } from "../components/SectionShell";
import { StatusBadge } from "../components/StatusBadge";
import type { CommandContext, SectionState, SettingsMutation } from "../contracts";
import { useSectionForm } from "../hooks/useSectionForm";

export interface CategoryForm {
  id?: string;
  name: string;
  station: string;
  sortOrder: number;
  active: boolean;
}

export interface CategoryRow extends CategoryForm {
  activeProducts: number;
}

export interface ProductForm {
  id?: string;
  sku: string;
  name: string;
  categoryId: string;
  sellable: boolean;
  ingredient: boolean;
  trackStock: boolean;
  stationOverride: string;
  price: string;
  cost: string;
  minStock: number;
  emoji: string;
  active: boolean;
}

export interface ProductRow extends ProductForm {
  categoryName: string;
  priceLabel: string;
  costLabel: string;
  stockLabel: string;
}

export interface RecipeLine {
  ingredientProductId: string;
  quantity: number;
}

export interface RecipeForm {
  id?: string;
  productId: string;
  lines: RecipeLine[];
}

/** Compatibilidad de exportación con el shell F0-08; Catálogo ya no ajusta stock. */
export interface InventoryAdjustmentForm {
  productId: string;
  quantity: number;
  reason: string;
}

export interface CatalogSectionProps extends SectionState {
  data: {
    categories: CategoryRow[];
    products: ProductRow[];
    recipes: Array<RecipeForm & { productName: string; ingredientSummary: string }>;
    ingredients: Array<{ id: string; name: string; sku: string }>;
    stock: Array<{
      productId: string;
      productName: string;
      sku: string;
      stock: number;
      minStock: number;
      active: boolean;
    }>;
    stations: Array<{ id: string; label: string }>;
  };
  onSaveCategory: SettingsMutation<CategoryForm>;
  onSaveProduct: SettingsMutation<ProductForm>;
  onSaveRecipe: SettingsMutation<RecipeForm>;
  onDeactivateCategory: (id: string, context: CommandContext) => void | Promise<void>;
  onDeactivateProduct: (id: string, context: CommandContext) => void | Promise<void>;
}

const newCategory: CategoryForm = { name: "", station: "kitchen", sortOrder: 0, active: true };
const newProduct: ProductForm = {
  sku: "",
  name: "",
  categoryId: "",
  sellable: true,
  ingredient: false,
  trackStock: true,
  stationOverride: "",
  price: "0",
  cost: "0",
  minStock: 0,
  emoji: "🍽️",
  active: true,
};
const newRecipe: RecipeForm = { productId: "", lines: [] };

export function CatalogSection({
  data,
  onSaveCategory,
  onSaveProduct,
  onSaveRecipe,
  onDeactivateCategory,
  onDeactivateProduct,
  isSaving,
  ...state
}: CatalogSectionProps) {
  const [category, setCategory] = useState<CategoryForm>(newCategory);
  const [product, setProduct] = useState<ProductForm>(newProduct);
  const [recipeProductId, setRecipeProductId] = useState(data.recipes[0]?.productId ?? "");
  const categoryForm = useSectionForm(category, onSaveCategory, {
    successMessage: "Categoría guardada.",
    externalPending: isSaving,
  });
  const productForm = useSectionForm(product, onSaveProduct, {
    successMessage: "Producto guardado.",
    externalPending: isSaving,
  });

  const sellables = useMemo(
    () => data.products.filter(item => item.sellable && item.active),
    [data.products],
  );
  const selectedRecipe = useMemo(
    () => data.recipes.find(item => item.productId === recipeProductId) ?? null,
    [data.recipes, recipeProductId],
  );
  const recipeContextKey = `${recipeProductId}|${sellables.map(item => item.id).join(",")}|${
    selectedRecipe ? JSON.stringify(selectedRecipe.lines) : ""
  }`;
  const recipeInitial = useMemo<RecipeForm>(
    () => ({
      productId: recipeProductId || sellables[0]?.id || "",
      lines: selectedRecipe?.lines ?? [],
    }),
    // La clave primaria evita reiniciar el borrador cuando el adaptador recalcula referencias.
    [recipeContextKey],
  );
  const recipeForm = useSectionForm(recipeInitial, onSaveRecipe, {
    successMessage: "Receta guardada.",
    externalPending: isSaving,
  });

  useEffect(() => {
    if (recipeProductId) return;
    const first = data.recipes[0]?.productId ?? sellables[0]?.id ?? "";
    if (first) setRecipeProductId(first);
  }, [data.recipes, recipeProductId, sellables]);

  const freeProduct =
    productForm.draft.sellable && parsePesosToCents(productForm.draft.price) === 0;

  function updateRecipeQty(ingredientId: string, value: string) {
    const qty = Number(value);
    const safeQty = Number.isFinite(qty) && qty > 0 ? qty : 0;
    const existing = recipeForm.draft.lines.filter(line => line.ingredientProductId !== ingredientId);
    recipeForm.update({
      productId: recipeForm.draft.productId,
      lines: safeQty > 0 ? [...existing, { ingredientProductId: ingredientId, quantity: safeQty }] : existing,
    });
  }

  function recipeQty(ingredientId: string): string {
    const line = recipeForm.draft.lines.find(item => item.ingredientProductId === ingredientId);
    return line ? String(line.quantity) : "";
  }

  return (
    <SectionShell
      title="Catálogo"
      description="Categorías, productos, recetas y existencias. Precios y costos se capturan en pesos MXN y el servidor los guarda en centavos; las existencias se consultan aquí y se ajustan en Inventario."
      {...state}
    >
      <Tabs defaultValue="products" className="gap-4">
        <TabsList className="h-auto flex-wrap bg-[var(--canvas)]">
          <TabsTrigger value="products">Productos</TabsTrigger>
          <TabsTrigger value="categories">Categorías</TabsTrigger>
          <TabsTrigger value="recipes">Recetas</TabsTrigger>
          <TabsTrigger value="stock">Existencias</TabsTrigger>
        </TabsList>

        <TabsContent value="categories" className="space-y-5">
          <Panel
            title={category.id ? "Editar categoría" : "Nueva categoría"}
            actions={
              category.id ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setCategory(newCategory)}
                >
                  <Plus /> Nueva
                </Button>
              ) : undefined
            }
          >
            <form {...categoryForm.formProps} className="space-y-5">
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <FormField id="category-name" label="Nombre" required>
                  <Input
                    id="category-name"
                    name="name"
                    required
                    maxLength={100}
                    value={categoryForm.draft.name}
                    onChange={event => categoryForm.update({ name: event.target.value })}
                    className={controlClassName}
                  />
                </FormField>
                <FormField id="category-station" label="Estación por defecto" required>
                  <Select
                    value={categoryForm.draft.station}
                    onValueChange={station => categoryForm.update({ station })}
                  >
                    <SelectTrigger id="category-station" className={`${controlClassName} w-full`}>
                      <SelectValue placeholder="Estación" />
                    </SelectTrigger>
                    <SelectContent>
                      {data.stations.map(station => (
                        <SelectItem key={station.id} value={station.id}>
                          {station.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <input
                    name="station"
                    required
                    value={categoryForm.draft.station}
                    onChange={() => undefined}
                    className="sr-only"
                    tabIndex={-1}
                    aria-hidden="true"
                  />
                </FormField>
                <FormField id="category-order" label="Orden" required>
                  <Input
                    id="category-order"
                    name="sortOrder"
                    type="number"
                    min={0}
                    step={1}
                    required
                    value={categoryForm.draft.sortOrder}
                    onChange={event =>
                      categoryForm.update({ sortOrder: event.target.valueAsNumber || 0 })
                    }
                    className={controlClassName}
                  />
                </FormField>
                <label className="flex items-center justify-between rounded-lg border border-[var(--line)] p-3 text-sm">
                  Activa
                  <Switch
                    checked={categoryForm.draft.active}
                    onCheckedChange={active => categoryForm.update({ active })}
                  />
                </label>
              </div>
              <SaveBar
                dirty={categoryForm.dirty}
                disabled={!categoryForm.isValid}
                isSaving={categoryForm.pending}
                error={categoryForm.error}
                onReset={categoryForm.reset}
              />
            </form>
          </Panel>
          <Panel
            title="Categorías"
            description="Al desactivar una categoría con productos activos el servidor rechaza la baja con CATEGORY_HAS_ACTIVE_PRODUCTS."
          >
            {data.categories.length === 0 ? (
              <EmptyState
                icon={BookOpen}
                title="Sin categorías"
                description="Crea la primera categoría y define su estación por defecto."
              />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Nombre</TableHead>
                    <TableHead>Estación</TableHead>
                    <TableHead>Orden</TableHead>
                    <TableHead>Productos activos</TableHead>
                    <TableHead>Estado</TableHead>
                    <TableHead className="text-right">Acciones</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.categories.map(item => (
                    <TableRow key={item.id}>
                      <TableCell className="font-medium">{item.name}</TableCell>
                      <TableCell>
                        {data.stations.find(station => station.id === item.station)?.label ??
                          item.station}
                      </TableCell>
                      <TableCell>{item.sortOrder}</TableCell>
                      <TableCell>
                        {item.activeProducts > 0 ? (
                          <StatusBadge
                            label={`${item.activeProducts} activos`}
                            tone="warning"
                          />
                        ) : (
                          "0"
                        )}
                      </TableCell>
                      <TableCell>
                        <StatusBadge
                          label={item.active ? "Activa" : "Inactiva"}
                          tone={item.active ? "success" : "neutral"}
                        />
                      </TableCell>
                      <TableCell>
                        <div className="flex justify-end gap-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => setCategory(item)}
                          >
                            <Pencil /> Editar
                          </Button>
                          {item.active && item.id ? (
                            <ConfirmAction
                              trigger={
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  className="text-[var(--accent-dark)]"
                                >
                                  <Trash2 />
                                </Button>
                              }
                              title={`Dar de baja ${item.name}`}
                              description={
                                item.activeProducts > 0
                                  ? `La categoría tiene ${item.activeProducts} producto(s) activo(s); el servidor rechazará la baja hasta reasignarlos o desactivarlos.`
                                  : "La baja lógica conserva productos y movimientos históricos."
                              }
                              confirmLabel="Dar de baja"
                              successMessage="Categoría dada de baja."
                              onConfirm={context => onDeactivateCategory(item.id!, context)}
                            />
                          ) : null}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Panel>
        </TabsContent>

        <TabsContent value="products" className="space-y-5">
          <Panel
            title={product.id ? "Editar producto" : "Nuevo producto"}
            actions={
              product.id ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setProduct(newProduct)}
                >
                  <Plus /> Nuevo
                </Button>
              ) : undefined
            }
          >
            <form {...productForm.formProps} className="space-y-5">
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <FormField id="product-sku" label="SKU" required error={productForm.fieldErrors.sku}>
                  <Input
                    id="product-sku"
                    name="sku"
                    required
                    maxLength={60}
                    autoComplete="off"
                    value={productForm.draft.sku}
                    onChange={event => productForm.update({ sku: event.target.value })}
                    className={controlClassName}
                  />
                </FormField>
                <FormField id="product-name" label="Nombre" required>
                  <Input
                    id="product-name"
                    name="name"
                    required
                    maxLength={120}
                    value={productForm.draft.name}
                    onChange={event => productForm.update({ name: event.target.value })}
                    className={controlClassName}
                  />
                </FormField>
                <FormField id="product-category" label="Categoría" required>
                  <Select
                    value={productForm.draft.categoryId}
                    onValueChange={categoryId => productForm.update({ categoryId })}
                  >
                    <SelectTrigger id="product-category" className={`${controlClassName} w-full`}>
                      <SelectValue placeholder="Categoría" />
                    </SelectTrigger>
                    <SelectContent>
                      {data.categories
                        .filter(item => item.active && item.id)
                        .map(item => (
                          <SelectItem key={item.id} value={item.id!}>
                            {item.name}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                  <input
                    name="categoryId"
                    required
                    value={productForm.draft.categoryId}
                    onChange={() => undefined}
                    className="sr-only"
                    tabIndex={-1}
                    aria-hidden="true"
                  />
                </FormField>
                <FormField id="product-price" label="Precio de venta (MXN)" required>
                  <Input
                    id="product-price"
                    name="price"
                    required
                    inputMode="decimal"
                    placeholder="0.00"
                    value={productForm.draft.price}
                    onChange={event => productForm.update({ price: event.target.value })}
                    className={controlClassName}
                  />
                </FormField>
                <FormField id="product-cost" label="Costo (MXN)" required>
                  <Input
                    id="product-cost"
                    name="cost"
                    required
                    inputMode="decimal"
                    placeholder="0.00"
                    value={productForm.draft.cost}
                    onChange={event => productForm.update({ cost: event.target.value })}
                    className={controlClassName}
                  />
                </FormField>
                <FormField id="product-min-stock" label="Stock mínimo">
                  <Input
                    id="product-min-stock"
                    name="minStock"
                    type="number"
                    min={0}
                    step={1}
                    value={productForm.draft.minStock}
                    onChange={event =>
                      productForm.update({ minStock: event.target.valueAsNumber || 0 })
                    }
                    className={controlClassName}
                  />
                </FormField>
                <FormField
                  id="product-station"
                  label="Override de estación"
                  description="Vacío hereda la estación de la categoría."
                >
                  <Select
                    value={productForm.draft.stationOverride || "inherit"}
                    onValueChange={value =>
                      productForm.update({ stationOverride: value === "inherit" ? "" : value })
                    }
                  >
                    <SelectTrigger id="product-station" className={`${controlClassName} w-full`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="inherit">Heredar categoría</SelectItem>
                      {data.stations.map(station => (
                        <SelectItem key={station.id} value={station.id}>
                          {station.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FormField>
                <FormField id="product-emoji" label="Emoji">
                  <Input
                    id="product-emoji"
                    name="emoji"
                    maxLength={8}
                    value={productForm.draft.emoji}
                    onChange={event => productForm.update({ emoji: event.target.value })}
                    className={controlClassName}
                  />
                </FormField>
                <label className="flex items-center justify-between rounded-lg border border-[var(--line)] p-3 text-sm">
                  Activo
                  <Switch
                    checked={productForm.draft.active}
                    onCheckedChange={active => productForm.update({ active })}
                  />
                </label>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="flex items-center justify-between rounded-lg border border-[var(--line)] p-3 text-sm">
                  Vendible en POS
                  <Switch
                    checked={productForm.draft.sellable}
                    onCheckedChange={sellable => productForm.update({ sellable })}
                  />
                </label>
                <label className="flex items-center justify-between rounded-lg border border-[var(--line)] p-3 text-sm">
                  También es insumo
                  <Switch
                    checked={productForm.draft.ingredient}
                    onCheckedChange={ingredient => productForm.update({ ingredient })}
                  />
                </label>
                <label className="flex items-center justify-between rounded-lg border border-[var(--line)] p-3 text-sm">
                  Controlar stock
                  <Switch
                    checked={productForm.draft.trackStock}
                    onCheckedChange={trackStock => productForm.update({ trackStock })}
                  />
                </label>
              </div>
              {productForm.draft.sellable && productForm.draft.ingredient ? (
                <Alert className="border-sky-200 bg-sky-50">
                  <AlertDescription>
                    Producto combinado: aparece en el POS y sus insumos se descuentan según la receta
                    (P-22).
                  </AlertDescription>
                </Alert>
              ) : null}
              {freeProduct ? (
                <Alert className="border-amber-200 bg-amber-50">
                  <AlertTriangle aria-hidden="true" />
                  <AlertDescription>
                    Producto gratuito: precio $0.00. Se permite guardar y vender, pero aparecerá sin
                    importe en el POS.
                  </AlertDescription>
                </Alert>
              ) : null}
              <p className="text-xs text-[var(--muted)]">
                Si cambias el control de stock de un producto con comandas abiertas, el POS mostrará
                una advertencia antes de guardar.
              </p>
              <SaveBar
                dirty={productForm.dirty}
                disabled={!productForm.isValid}
                isSaving={productForm.pending}
                error={productForm.error}
                onReset={productForm.reset}
              />
            </form>
          </Panel>
          <Panel
            title="Productos"
            description="Precio y costo se muestran en pesos MXN; el SKU duplicado devuelve CONFLICT desde el servidor."
          >
            {data.products.length === 0 ? (
              <EmptyState
                icon={BookOpen}
                title="Sin productos"
                description="Agrega el primer producto y define sus flags combinables."
              />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Producto</TableHead>
                    <TableHead>Categoría</TableHead>
                    <TableHead>Flags</TableHead>
                    <TableHead>Precio</TableHead>
                    <TableHead>Costo</TableHead>
                    <TableHead>Existencia</TableHead>
                    <TableHead>Estado</TableHead>
                    <TableHead className="text-right">Acciones</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.products.map(item => (
                    <TableRow key={item.id}>
                      <TableCell>
                        <p className="font-medium">
                          {item.emoji} {item.name}
                        </p>
                        <p className="text-xs text-[var(--muted)]">{item.sku}</p>
                      </TableCell>
                      <TableCell>{item.categoryName}</TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {item.sellable ? <StatusBadge label="Vendible" tone="info" /> : null}
                          {item.ingredient ? <StatusBadge label="Insumo" tone="neutral" /> : null}
                          {!item.trackStock ? (
                            <StatusBadge label="Sin control stock" tone="warning" />
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell>{item.priceLabel}</TableCell>
                      <TableCell>{item.costLabel}</TableCell>
                      <TableCell>{item.stockLabel}</TableCell>
                      <TableCell>
                        <StatusBadge
                          label={item.active ? "Activo" : "Inactivo"}
                          tone={item.active ? "success" : "neutral"}
                        />
                      </TableCell>
                      <TableCell>
                        <div className="flex justify-end gap-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => setProduct(item)}
                          >
                            <Pencil /> Editar
                          </Button>
                          {item.active && item.id ? (
                            <ConfirmAction
                              trigger={
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  className="text-[var(--accent-dark)]"
                                >
                                  <Trash2 />
                                </Button>
                              }
                              title={`Dar de baja ${item.name}`}
                              description="La baja lógica conserva ventas, recetas y movimientos históricos."
                              confirmLabel="Dar de baja"
                              successMessage="Producto dado de baja."
                              onConfirm={context => onDeactivateProduct(item.id!, context)}
                            />
                          ) : null}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Panel>
        </TabsContent>

        <TabsContent value="recipes" className="space-y-5">
          <Panel
            title="Receta por producto vendible"
            description="Solo se listan insumos activos; el servidor valida que el insumo exista, esté activo y que el producto sea vendible."
          >
            {sellables.length === 0 ? (
              <EmptyState
                icon={BookOpen}
                title="Sin productos vendibles"
                description="Registra un producto vendible activo para definir su receta."
              />
            ) : (
              <form {...recipeForm.formProps} className="space-y-5">
                <FormField id="recipe-product" label="Producto vendible" required>
                  <Select
                    value={recipeForm.draft.productId || recipeProductId}
                    onValueChange={value => {
                      setRecipeProductId(value);
                      const next = data.recipes.find(item => item.productId === value);
                      recipeForm.update({ productId: value, lines: next?.lines ?? [] });
                    }}
                  >
                    <SelectTrigger id="recipe-product" className={`${controlClassName} w-full`}>
                      <SelectValue placeholder="Producto vendible" />
                    </SelectTrigger>
                    <SelectContent>
                      {sellables.map(item => (
                        <SelectItem key={item.id} value={item.id!}>
                          {item.emoji} {item.name}
                          {item.ingredient ? " (combinado)" : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <input
                    name="productId"
                    required
                    value={recipeForm.draft.productId || recipeProductId}
                    onChange={() => undefined}
                    className="sr-only"
                    tabIndex={-1}
                    aria-hidden="true"
                  />
                </FormField>
                {data.ingredients.length === 0 ? (
                  <Alert className="border-amber-200 bg-amber-50">
                    <AlertTriangle aria-hidden="true" />
                    <AlertDescription>
                      No hay insumos activos. Crea o activa un producto con el flag Insumo.
                    </AlertDescription>
                  </Alert>
                ) : (
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {data.ingredients.map(ingredient => (
                      <FormField
                        key={ingredient.id}
                        id={`recipe-qty-${ingredient.id}`}
                        label={`${ingredient.name} (${ingredient.sku})`}
                      >
                        <Input
                          id={`recipe-qty-${ingredient.id}`}
                          type="number"
                          min={0}
                          step="any"
                          value={recipeQty(ingredient.id)}
                          onChange={event => updateRecipeQty(ingredient.id, event.target.value)}
                          className={controlClassName}
                          placeholder="0"
                        />
                      </FormField>
                    ))}
                  </div>
                )}
                <SaveBar
                  dirty={recipeForm.dirty}
                  disabled={!recipeForm.isValid || !recipeForm.draft.productId}
                  isSaving={recipeForm.pending}
                  error={recipeForm.error}
                  onReset={recipeForm.reset}
                />
              </form>
            )}
          </Panel>
        </TabsContent>

        <TabsContent value="stock" className="space-y-5">
          <Panel
            title="Existencias actuales (solo lectura)"
            description="El stock se deriva de v_product_stock y del kardex de Inventario. Para ajustar existencias usa la vista Inventario; aquí no se modifica stock."
          >
            <Alert className="mb-4 border-sky-200 bg-sky-50">
              <Boxes aria-hidden="true" />
              <AlertDescription>
                Ajuste de stock delegado a Inventario (F2-04): registra el movimiento con motivo para
                conservar el kardex auditable.
              </AlertDescription>
            </Alert>
            {data.stock.length === 0 ? (
              <EmptyState
                icon={Boxes}
                title="Sin existencias"
                description="Registra productos y movimientos en Inventario para consultar el stock."
              />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Producto</TableHead>
                    <TableHead>SKU</TableHead>
                    <TableHead>Stock actual</TableHead>
                    <TableHead>Stock mínimo</TableHead>
                    <TableHead>Estado</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.stock.map(row => (
                    <TableRow key={row.productId}>
                      <TableCell className="font-medium">{row.productName}</TableCell>
                      <TableCell>{row.sku}</TableCell>
                      <TableCell>{row.stock}</TableCell>
                      <TableCell>{row.minStock}</TableCell>
                      <TableCell>
                        <StatusBadge
                          label={row.active ? "Activo" : "Inactivo"}
                          tone={row.active ? "success" : "neutral"}
                        />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Panel>
        </TabsContent>
      </Tabs>
    </SectionShell>
  );
}
