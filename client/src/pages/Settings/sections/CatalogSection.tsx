import { useState } from "react";
import { AlertTriangle, BookOpen, Boxes, Pencil, Plus, Trash2 } from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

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
}

export interface CategoryRow extends CategoryForm {
  active: boolean;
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
  priceCents: number;
  costCents: number;
  minStock: number;
}

export interface ProductRow extends ProductForm {
  active: boolean;
  categoryName: string;
  priceLabel: string;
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
    stations: Array<{ id: string; label: string }>;
  };
  onSaveCategory: SettingsMutation<CategoryForm>;
  onSaveProduct: SettingsMutation<ProductForm>;
  onSaveRecipe: SettingsMutation<RecipeForm>;
  onAdjustInventory: SettingsMutation<InventoryAdjustmentForm>;
  onDeactivateCategory: (id: string, context: CommandContext) => void | Promise<void>;
  onDeactivateProduct: (id: string, context: CommandContext) => void | Promise<void>;
}

const newCategory: CategoryForm = { name: "", station: "" };
const newProduct: ProductForm = { sku: "", name: "", categoryId: "", sellable: true, ingredient: false, trackStock: true, stationOverride: "", priceCents: 0, costCents: 0, minStock: 0 };
const newRecipe: RecipeForm = { productId: "", lines: [] };
const newAdjustment: InventoryAdjustmentForm = { productId: "", quantity: 0, reason: "" };

export function CatalogSection({ data, onSaveCategory, onSaveProduct, onSaveRecipe, onAdjustInventory, onDeactivateCategory, onDeactivateProduct, isSaving, ...state }: CatalogSectionProps) {
  const [category, setCategory] = useState<CategoryForm>(newCategory);
  const [product, setProduct] = useState<ProductForm>(newProduct);
  const [recipe, setRecipe] = useState<RecipeForm>(newRecipe);
  const categoryForm = useSectionForm(category, onSaveCategory, { successMessage: "Categoría guardada.", externalPending: isSaving });
  const productForm = useSectionForm(product, onSaveProduct, { successMessage: "Producto guardado.", externalPending: isSaving });
  const recipeForm = useSectionForm(recipe, onSaveRecipe, { successMessage: "Receta guardada.", externalPending: isSaving });
  const adjustmentForm = useSectionForm(newAdjustment, onAdjustInventory, { successMessage: "Movimiento de inventario enviado.", externalPending: isSaving });

  function updateLine(index: number, patch: Partial<RecipeLine>) {
    recipeForm.update({ lines: recipeForm.draft.lines.map((line, lineIndex) => lineIndex === index ? { ...line, ...patch } : line) });
  }

  return (
    <SectionShell title="Catálogo" description="Categorías, productos, recetas y ajustes. Precios y costos se capturan en centavos; existencias se modifican sólo por movimientos." {...state}>
      <Tabs defaultValue="products" className="gap-4">
        <TabsList className="h-auto flex-wrap bg-[var(--canvas)]"><TabsTrigger value="products">Productos</TabsTrigger><TabsTrigger value="categories">Categorías</TabsTrigger><TabsTrigger value="recipes">Recetas</TabsTrigger><TabsTrigger value="inventory">Existencias</TabsTrigger></TabsList>
        <TabsContent value="categories" className="space-y-5">
          <Panel title={category.id ? "Editar categoría" : "Nueva categoría"} actions={category.id ? <Button type="button" variant="ghost" size="sm" onClick={() => setCategory(newCategory)}><Plus /> Nueva</Button> : undefined}>
            <form {...categoryForm.formProps} className="space-y-5"><div className="grid gap-4 sm:grid-cols-2"><FormField id="category-name" label="Nombre" required><Input id="category-name" name="name" required maxLength={100} value={categoryForm.draft.name} onChange={event => categoryForm.update({ name: event.target.value })} className={controlClassName} /></FormField><FormField id="category-station" label="Estación por defecto" required><Select value={categoryForm.draft.station} onValueChange={station => categoryForm.update({ station })}><SelectTrigger id="category-station" className={`${controlClassName} w-full`}><SelectValue placeholder="Estación" /></SelectTrigger><SelectContent>{data.stations.map(station => <SelectItem key={station.id} value={station.id}>{station.label}</SelectItem>)}</SelectContent></Select><input name="station" required value={categoryForm.draft.station} onChange={() => undefined} className="sr-only" tabIndex={-1} aria-hidden="true" /></FormField></div><SaveBar dirty={categoryForm.dirty} disabled={!categoryForm.isValid} isSaving={categoryForm.pending} error={categoryForm.error} onReset={categoryForm.reset} /></form>
          </Panel>
          <Panel title="Categorías registradas">{data.categories.length === 0 ? <EmptyState icon={BookOpen} title="Sin categorías" description="Crea una categoría y asigna su estación por defecto." /> : <div className="space-y-2">{data.categories.map(item => <div key={item.id} className="flex flex-col gap-3 rounded-lg border border-[var(--line)] p-3 sm:flex-row sm:items-center"><div className="flex-1"><p className="text-sm font-medium">{item.name}</p><p className="text-xs text-[var(--muted)]">{data.stations.find(station => station.id === item.station)?.label ?? item.station} · {item.activeProducts} productos activos</p></div><StatusBadge label={item.active ? "Activa" : "Inactiva"} tone={item.active ? "success" : "neutral"} /><Button type="button" variant="ghost" size="sm" onClick={() => setCategory(item)}><Pencil /> Editar</Button>{item.active && item.id ? <ConfirmAction trigger={<Button type="button" variant="ghost" size="sm" className="text-[var(--accent-dark)]"><Trash2 /> Dar de baja</Button>} title={`Dar de baja ${item.name}`} description="El servidor rechazará la baja si conserva productos activos; reasígnalos o desactívalos primero." confirmLabel="Dar de baja" successMessage="Categoría dada de baja." onConfirm={context => onDeactivateCategory(item.id!, context)} /> : null}</div>)}</div>}</Panel>
        </TabsContent>
        <TabsContent value="products" className="space-y-5">
          <Panel title={product.id ? "Editar producto" : "Nuevo producto"} actions={product.id ? <Button type="button" variant="ghost" size="sm" onClick={() => setProduct(newProduct)}><Plus /> Nuevo</Button> : undefined}>
            <form {...productForm.formProps} className="space-y-5">
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <FormField id="product-sku" label="SKU" required error={productForm.fieldErrors.sku}><Input id="product-sku" name="sku" required maxLength={60} autoComplete="off" value={productForm.draft.sku} onChange={event => productForm.update({ sku: event.target.value })} className={controlClassName} /></FormField>
                <FormField id="product-name" label="Nombre" required><Input id="product-name" name="name" required maxLength={120} value={productForm.draft.name} onChange={event => productForm.update({ name: event.target.value })} className={controlClassName} /></FormField>
                <FormField id="product-category" label="Categoría" required><Select value={productForm.draft.categoryId} onValueChange={categoryId => productForm.update({ categoryId })}><SelectTrigger id="product-category" className={`${controlClassName} w-full`}><SelectValue placeholder="Categoría" /></SelectTrigger><SelectContent>{data.categories.filter(item => item.active && item.id).map(item => <SelectItem key={item.id} value={item.id!}>{item.name}</SelectItem>)}</SelectContent></Select><input name="categoryId" required value={productForm.draft.categoryId} onChange={() => undefined} className="sr-only" tabIndex={-1} aria-hidden="true" /></FormField>
                <FormField id="product-price" label="Precio (centavos)" required><Input id="product-price" name="priceCents" type="number" required min={0} step={1} value={productForm.draft.priceCents} onChange={event => productForm.update({ priceCents: event.target.valueAsNumber })} className={controlClassName} /></FormField>
                <FormField id="product-cost" label="Costo (centavos)" required><Input id="product-cost" name="costCents" type="number" required min={0} step={1} value={productForm.draft.costCents} onChange={event => productForm.update({ costCents: event.target.valueAsNumber })} className={controlClassName} /></FormField>
                <FormField id="product-min-stock" label="Stock mínimo"><Input id="product-min-stock" name="minStock" type="number" min={0} step="any" value={productForm.draft.minStock} onChange={event => productForm.update({ minStock: event.target.valueAsNumber })} className={controlClassName} /></FormField>
                <FormField id="product-station" label="Override de estación" description="Vacío hereda la estación de la categoría."><Select value={productForm.draft.stationOverride || "inherit"} onValueChange={value => productForm.update({ stationOverride: value === "inherit" ? "" : value })}><SelectTrigger id="product-station" className={`${controlClassName} w-full`}><SelectValue /></SelectTrigger><SelectContent><SelectItem value="inherit">Heredar categoría</SelectItem>{data.stations.map(station => <SelectItem key={station.id} value={station.id}>{station.label}</SelectItem>)}</SelectContent></Select></FormField>
              </div>
              <div className="grid gap-3 sm:grid-cols-3"><label className="flex items-center justify-between rounded-lg border border-[var(--line)] p-3 text-sm">Vendible en POS<Switch checked={productForm.draft.sellable} onCheckedChange={sellable => productForm.update({ sellable })} /></label><label className="flex items-center justify-between rounded-lg border border-[var(--line)] p-3 text-sm">También es insumo<Switch checked={productForm.draft.ingredient} onCheckedChange={ingredient => productForm.update({ ingredient })} /></label><label className="flex items-center justify-between rounded-lg border border-[var(--line)] p-3 text-sm">Controlar stock<Switch checked={productForm.draft.trackStock} onCheckedChange={trackStock => productForm.update({ trackStock })} /></label></div>
              {productForm.draft.sellable && productForm.draft.priceCents === 0 ? <Alert className="border-amber-200 bg-amber-50"><AlertTriangle aria-hidden="true" /><AlertDescription>Este producto vendible quedará con precio cero. Confirma que no sea una captura accidental.</AlertDescription></Alert> : null}
              <SaveBar dirty={productForm.dirty} disabled={!productForm.isValid} isSaving={productForm.pending} error={productForm.error} onReset={productForm.reset} />
            </form>
          </Panel>
          <Panel title="Productos" description="Precio y existencias son etiquetas proyectadas por el servidor; las ventas históricas no se alteran.">
            {data.products.length === 0 ? <EmptyState icon={BookOpen} title="Sin productos" description="Agrega el primer producto y define sus flags combinables." /> : <Table><TableHeader><TableRow><TableHead>Producto</TableHead><TableHead>Categoría</TableHead><TableHead>Precio</TableHead><TableHead>Existencia</TableHead><TableHead>Estado</TableHead><TableHead className="text-right">Acciones</TableHead></TableRow></TableHeader><TableBody>{data.products.map(item => <TableRow key={item.id}><TableCell><p className="font-medium">{item.name}</p><p className="text-xs text-[var(--muted)]">{item.sku}</p></TableCell><TableCell>{item.categoryName}</TableCell><TableCell>{item.priceLabel}</TableCell><TableCell>{item.stockLabel}</TableCell><TableCell><StatusBadge label={item.active ? "Activo" : "Inactivo"} tone={item.active ? "success" : "neutral"} /></TableCell><TableCell><div className="flex justify-end gap-1"><Button type="button" variant="ghost" size="sm" onClick={() => setProduct(item)}><Pencil /> Editar</Button>{item.active && item.id ? <ConfirmAction trigger={<Button type="button" variant="ghost" size="sm" className="text-[var(--accent-dark)]"><Trash2 /></Button>} title={`Dar de baja ${item.name}`} description="La baja lógica conserva ventas, recetas y movimientos históricos." confirmLabel="Dar de baja" successMessage="Producto dado de baja." onConfirm={context => onDeactivateProduct(item.id!, context)} /> : null}</div></TableCell></TableRow>)}</TableBody></Table>}
          </Panel>
        </TabsContent>
        <TabsContent value="recipes" className="space-y-5">
          <Panel title={recipe.id ? "Editar receta" : "Nueva receta"} description="Las cantidades se envían al servicio de Catálogo; el descuento de insumos ocurre en Inventario.">
            <form {...recipeForm.formProps} className="space-y-5"><FormField id="recipe-product" label="Producto terminado" required><Select value={recipeForm.draft.productId} onValueChange={productId => recipeForm.update({ productId })}><SelectTrigger id="recipe-product" className={`${controlClassName} w-full`}><SelectValue placeholder="Selecciona producto" /></SelectTrigger><SelectContent>{data.products.filter(item => item.id).map(item => <SelectItem key={item.id} value={item.id!}>{item.name}</SelectItem>)}</SelectContent></Select><input name="productId" required value={recipeForm.draft.productId} onChange={() => undefined} className="sr-only" tabIndex={-1} aria-hidden="true" /></FormField><div className="space-y-3"><div className="flex items-center justify-between"><Label>Ingredientes</Label><Button type="button" variant="outline" size="sm" className="border-[var(--line)] bg-white" onClick={() => recipeForm.update({ lines: [...recipeForm.draft.lines, { ingredientProductId: "", quantity: 1 }] })}><Plus /> Agregar ingrediente</Button></div>{recipeForm.draft.lines.length === 0 ? <EmptyState icon={Boxes} title="Receta sin ingredientes" description="Agrega insumos y cantidades para preparar la receta." /> : recipeForm.draft.lines.map((line, index) => <div key={index} className="grid items-end gap-3 rounded-lg border border-[var(--line)] p-3 sm:grid-cols-[1fr_160px_auto]"><FormField id={`ingredient-${index}`} label="Insumo"><Select value={line.ingredientProductId} onValueChange={ingredientProductId => updateLine(index, { ingredientProductId })}><SelectTrigger id={`ingredient-${index}`} className={`${controlClassName} w-full`}><SelectValue placeholder="Selecciona insumo" /></SelectTrigger><SelectContent>{data.products.filter(item => item.ingredient && item.id).map(item => <SelectItem key={item.id} value={item.id!}>{item.name}</SelectItem>)}</SelectContent></Select></FormField><FormField id={`quantity-${index}`} label="Cantidad"><Input id={`quantity-${index}`} type="number" min={0} step="any" value={line.quantity} onChange={event => updateLine(index, { quantity: event.target.valueAsNumber })} className={controlClassName} /></FormField><Button type="button" variant="ghost" size="icon" aria-label={`Quitar ingrediente ${index + 1}`} onClick={() => recipeForm.update({ lines: recipeForm.draft.lines.filter((_, lineIndex) => lineIndex !== index) })}><Trash2 /></Button></div>)}</div><SaveBar dirty={recipeForm.dirty} disabled={!recipeForm.isValid} isSaving={recipeForm.pending} error={recipeForm.error} onReset={recipeForm.reset} /></form>
          </Panel>
          <Panel title="Recetas registradas">{data.recipes.length === 0 ? <EmptyState icon={Boxes} title="Sin recetas" description="Las recetas vinculan productos terminados con sus insumos." /> : <div className="space-y-2">{data.recipes.map(item => <button key={item.id ?? item.productId} type="button" className="w-full rounded-lg border border-[var(--line)] p-3 text-left hover:bg-[var(--paper)] focus-visible:outline-2 focus-visible:outline-[var(--pine)]" onClick={() => setRecipe(item)}><span className="block text-sm font-medium">{item.productName}</span><span className="mt-1 block text-xs text-[var(--muted)]">{item.ingredientSummary}</span></button>)}</div>}</Panel>
        </TabsContent>
        <TabsContent value="inventory">
          <Panel title="Ajuste de inventario" description="Crea un movimiento aditivo con motivo; no edita directamente la existencia actual.">
            <form {...adjustmentForm.formProps} className="space-y-5"><div className="grid gap-4 md:grid-cols-3"><FormField id="adjustment-product" label="Producto" required><Select value={adjustmentForm.draft.productId} onValueChange={productId => adjustmentForm.update({ productId })}><SelectTrigger id="adjustment-product" className={`${controlClassName} w-full`}><SelectValue placeholder="Producto" /></SelectTrigger><SelectContent>{data.products.filter(item => item.trackStock && item.id).map(item => <SelectItem key={item.id} value={item.id!}>{item.name}</SelectItem>)}</SelectContent></Select><input name="productId" required value={adjustmentForm.draft.productId} onChange={() => undefined} className="sr-only" tabIndex={-1} aria-hidden="true" /></FormField><FormField id="adjustment-quantity" label="Cantidad del movimiento" description="Usa signo negativo para salidas; el servidor calcula resulting_stock." required><Input id="adjustment-quantity" name="quantity" type="number" required step="any" value={adjustmentForm.draft.quantity} onChange={event => adjustmentForm.update({ quantity: event.target.valueAsNumber })} className={controlClassName} /></FormField><FormField id="adjustment-reason" label="Motivo" required><Input id="adjustment-reason" name="reason" required maxLength={300} value={adjustmentForm.draft.reason} onChange={event => adjustmentForm.update({ reason: event.target.value })} className={controlClassName} /></FormField></div><SaveBar dirty={adjustmentForm.dirty} disabled={!adjustmentForm.isValid} isSaving={adjustmentForm.pending} error={adjustmentForm.error} onReset={adjustmentForm.reset} /></form>
          </Panel>
        </TabsContent>
      </Tabs>
    </SectionShell>
  );
}
