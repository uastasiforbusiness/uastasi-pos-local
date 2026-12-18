import { Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { formatMoney } from "@shared/money";
import { STATIONS, type Product, type Station } from "@shared/types";
import { SectionIntro } from "@/components/pos/Primitives";
import { newCommandId } from "@/lib/commandId";
import {
  centsToPesosInput,
  parsePesosToCents,
} from "@/lib/posFormat";
import type { CategoryView, RecipeLineView } from "@/lib/posViewModels";
import { trpc } from "@/lib/trpc";

type ProductFormState = {
  id: string | null;
  sku: string;
  name: string;
  categoryId: string;
  sellable: boolean;
  ingredient: boolean;
  trackStock: boolean;
  stationOverride: "" | Station;
  price: string;
  cost: string;
  minStock: string;
  emoji: string;
};

const EMPTY_PRODUCT_FORM: ProductFormState = {
  id: null,
  sku: "",
  name: "",
  categoryId: "",
  sellable: true,
  ingredient: false,
  trackStock: true,
  stationOverride: "",
  price: "0",
  cost: "0",
  minStock: "0",
  emoji: "🍽️",
};

export default function CatalogView({
  notify,
  refreshSnapshot,
}: {
  notify: (message: string) => void;
  refreshSnapshot: () => void;
}) {
  const categoriesQuery = trpc.catalog.categories.list.useQuery({}, { retry: false });
  const productsQuery = trpc.catalog.products.list.useQuery(
    { includeInactive: true },
    { retry: false },
  );
  const utils = trpc.useUtils();

  const createCategory = trpc.catalog.categories.create.useMutation();
  const deactivateCategory = trpc.catalog.categories.deactivate.useMutation();
  const createProduct = trpc.catalog.products.create.useMutation();
  const updateProduct = trpc.catalog.products.update.useMutation();
  const deactivateProduct = trpc.catalog.products.deactivate.useMutation();
  const setRecipe = trpc.catalog.recipes.set.useMutation();

  const categories = useMemo<CategoryView[]>(
    () => categoriesQuery.data ?? [],
    [categoriesQuery.data],
  );
  const products = useMemo<Product[]>(() => productsQuery.data ?? [], [productsQuery.data]);
  const sellables = useMemo(
    () => products.filter(product => product.sellable && product.active),
    [products],
  );
  const ingredients = useMemo(
    () => products.filter(product => product.ingredient && product.active),
    [products],
  );
  const categoryNames = useMemo(
    () => new Map(categories.map(category => [category.id, category.name])),
    [categories],
  );

  const [categoryName, setCategoryName] = useState("");
  const [categoryStation, setCategoryStation] = useState<Station>("kitchen");
  const [productForm, setProductForm] = useState<ProductFormState>(EMPTY_PRODUCT_FORM);
  const [showProductForm, setShowProductForm] = useState(false);
  const [selectedRecipeProductId, setSelectedRecipeProductId] = useState("");
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const recipeQuery = trpc.catalog.recipes.get.useQuery(
    { productId: selectedRecipeProductId },
    { enabled: Boolean(selectedRecipeProductId), retry: false },
  );

  useEffect(() => {
    if (selectedRecipeProductId && sellables.some(product => product.id === selectedRecipeProductId)) {
      return;
    }
    const first = sellables[0]?.id;
    if (first) setSelectedRecipeProductId(first);
  }, [sellables, selectedRecipeProductId]);

  useEffect(() => {
    const lines: RecipeLineView[] = recipeQuery.data ?? [];
    setQuantities(Object.fromEntries(lines.map(line => [line.ingredientId, String(line.qty)])));
  }, [recipeQuery.data]);

  async function saveCategory() {
    if (!categoryName.trim()) return notify("Indica el nombre de la categoría.");
    setBusy(true);
    try {
      await createCategory.mutateAsync({
        commandId: newCommandId(),
        name: categoryName.trim(),
        station: categoryStation,
      });
      setCategoryName("");
      await utils.invalidate();
      refreshSnapshot();
      notify("Categoría creada.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "No se pudo crear la categoría.");
    } finally {
      setBusy(false);
    }
  }

  async function removeCategory(category: CategoryView) {
    if (!window.confirm(`¿Dar de baja la categoría ${category.name}?`)) return;
    setBusy(true);
    try {
      await deactivateCategory.mutateAsync({ commandId: newCommandId(), id: category.id });
      await utils.invalidate();
      refreshSnapshot();
      notify("Categoría dada de baja.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "No se pudo dar de baja la categoría.");
    } finally {
      setBusy(false);
    }
  }

  function beginCreateProduct() {
    setProductForm({ ...EMPTY_PRODUCT_FORM, categoryId: categories[0]?.id ?? "" });
    setShowProductForm(true);
  }

  function beginEditProduct(product: Product) {
    setProductForm({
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
      minStock: String(product.minStock),
      emoji: product.emoji,
    });
    setShowProductForm(true);
  }

  async function saveProduct() {
    if (!productForm.sku.trim() || !productForm.name.trim()) {
      return notify("Completa SKU y nombre del producto.");
    }
    if (!productForm.categoryId) return notify("Selecciona una categoría.");
    if (!productForm.sellable && !productForm.ingredient) {
      return notify("El producto debe ser vendible, insumo o ambos.");
    }
    const priceCents = parsePesosToCents(productForm.price);
    const costCents = parsePesosToCents(productForm.cost);
    if (priceCents === null || costCents === null) {
      return notify("Revisa precio y costo.");
    }
    const minStock = Number(productForm.minStock || 0);
    if (!Number.isInteger(minStock) || minStock < 0) {
      return notify("El stock mínimo debe ser un entero mayor o igual a cero.");
    }
    setBusy(true);
    try {
      const payload = {
        commandId: newCommandId(),
        sku: productForm.sku.trim(),
        name: productForm.name.trim(),
        categoryId: productForm.categoryId,
        sellable: productForm.sellable,
        ingredient: productForm.ingredient,
        trackStock: productForm.trackStock,
        stationOverride: productForm.stationOverride || null,
        priceCents,
        costCents,
        minStock,
        emoji: productForm.emoji.trim() || "🍽️",
      };
      if (productForm.id) {
        await updateProduct.mutateAsync({ ...payload, id: productForm.id });
      } else {
        await createProduct.mutateAsync(payload);
      }
      setShowProductForm(false);
      setProductForm(EMPTY_PRODUCT_FORM);
      await utils.invalidate();
      refreshSnapshot();
      notify(productForm.id ? "Producto actualizado." : "Producto creado.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "No se pudo guardar el producto.");
    } finally {
      setBusy(false);
    }
  }

  async function removeProduct(product: Product) {
    if (!window.confirm(`¿Dar de baja ${product.name} del catálogo?`)) return;
    setBusy(true);
    try {
      await deactivateProduct.mutateAsync({ commandId: newCommandId(), id: product.id });
      await utils.invalidate();
      refreshSnapshot();
      notify("Producto dado de baja del catálogo.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "No se pudo dar de baja el producto.");
    } finally {
      setBusy(false);
    }
  }

  async function saveRecipe() {
    if (!selectedRecipeProductId) return notify("Selecciona un producto vendible.");
    const items = ingredients
      .map(ingredient => ({
        ingredientId: ingredient.id,
        qty: Number(quantities[ingredient.id] || 0),
      }))
      .filter(line => Number.isFinite(line.qty) && line.qty > 0);
    setBusy(true);
    try {
      await setRecipe.mutateAsync({
        commandId: newCommandId(),
        productId: selectedRecipeProductId,
        items,
      });
      await utils.invalidate();
      notify("Receta guardada.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "No se pudo guardar la receta.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="section-stack">
      <SectionIntro
        eyebrow="Catálogo e insumos"
        title="Productos y recetas"
        description="Registra artículos vendibles e insumos. Precio, costo y stock mínimo se guardan en centavos en el servidor."
      />

      <section className="panel-card">
        <div className="section-action-head">
          <div>
            <p className="eyebrow">Categorías</p>
            <h3>Categorías y estación por defecto</h3>
          </div>
        </div>
        <div className="inline-form">
          <input
            className="field-control"
            value={categoryName}
            onChange={event => setCategoryName(event.target.value)}
            placeholder="Nombre de la categoría"
          />
          <select
            className="field-control"
            value={categoryStation}
            onChange={event => setCategoryStation(event.target.value as Station)}
          >
            {STATIONS.map(station => (
              <option key={station} value={station}>
                {station === "bar" ? "Bar" : "Cocina"}
              </option>
            ))}
          </select>
          <button className="primary-button compact" disabled={busy} onClick={() => void saveCategory()}>
            <Plus size={16} /> Nueva categoría
          </button>
        </div>
        <div className="movement-list">
          {categories.map(category => (
            <div key={category.id}>
              <span className="movement-type in">{category.station === "bar" ? "Bar" : "Cocina"}</span>
              <p>
                {category.name}
                <small>{category.active ? "Activa" : "Inactiva"}</small>
              </p>
              {category.active && (
                <button
                  className="tiny-button danger"
                  disabled={busy}
                  onClick={() => void removeCategory(category)}
                >
                  Baja
                </button>
              )}
            </div>
          ))}
          {!categories.length && <p className="muted-copy">Aún no hay categorías registradas.</p>}
        </div>
      </section>

      <div className="section-action-head">
        <SectionIntro
          eyebrow="Catálogo"
          title="Productos e inventario base"
          description="Los cambios de existencias se ajustan desde Inventario y quedan en el kardex auditable."
        />
        <button className="primary-button compact" onClick={beginCreateProduct}>
          <Plus size={16} /> Nuevo ítem
        </button>
      </div>

      {showProductForm && (
        <section className="product-form panel-card">
          <div className="form-grid">
            <label>
              SKU
              <input
                className="field-control"
                value={productForm.sku}
                onChange={event => setProductForm({ ...productForm, sku: event.target.value })}
              />
            </label>
            <label>
              Nombre
              <input
                className="field-control"
                value={productForm.name}
                onChange={event => setProductForm({ ...productForm, name: event.target.value })}
              />
            </label>
            <label>
              Categoría
              <select
                className="field-control"
                value={productForm.categoryId}
                onChange={event =>
                  setProductForm({ ...productForm, categoryId: event.target.value })
                }
              >
                <option value="">Seleccionar categoría</option>
                {categories
                  .filter(category => category.active)
                  .map(category => (
                    <option key={category.id} value={category.id}>
                      {category.name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Precio de venta
              <input
                className="field-control"
                value={productForm.price}
                onChange={event => setProductForm({ ...productForm, price: event.target.value })}
                inputMode="decimal"
              />
            </label>
            <label>
              Costo unitario
              <input
                className="field-control"
                value={productForm.cost}
                onChange={event => setProductForm({ ...productForm, cost: event.target.value })}
                inputMode="decimal"
              />
            </label>
            <label>
              Stock mínimo
              <input
                className="field-control"
                value={productForm.minStock}
                onChange={event => setProductForm({ ...productForm, minStock: event.target.value })}
                inputMode="numeric"
              />
            </label>
            <label>
              Icono
              <input
                className="field-control"
                value={productForm.emoji}
                onChange={event => setProductForm({ ...productForm, emoji: event.target.value })}
              />
            </label>
            <label>
              Estación
              <select
                className="field-control"
                value={productForm.stationOverride}
                onChange={event =>
                  setProductForm({
                    ...productForm,
                    stationOverride: event.target.value as "" | Station,
                  })
                }
              >
                <option value="">Usar estación de la categoría</option>
                <option value="kitchen">Cocina</option>
                <option value="bar">Bar</option>
              </select>
            </label>
            <label>
              <span>
                <input
                  type="checkbox"
                  checked={productForm.sellable}
                  onChange={event =>
                    setProductForm({ ...productForm, sellable: event.target.checked })
                  }
                />{" "}
                Vendible
              </span>
            </label>
            <label>
              <span>
                <input
                  type="checkbox"
                  checked={productForm.ingredient}
                  onChange={event =>
                    setProductForm({ ...productForm, ingredient: event.target.checked })
                  }
                />{" "}
                Insumo
              </span>
            </label>
            <label>
              <span>
                <input
                  type="checkbox"
                  checked={productForm.trackStock}
                  onChange={event =>
                    setProductForm({ ...productForm, trackStock: event.target.checked })
                  }
                />{" "}
                Controlar stock
              </span>
            </label>
          </div>
          <div className="form-button-row">
            <button className="outline-button" onClick={() => setShowProductForm(false)}>
              Cancelar
            </button>
            <button className="primary-button compact" disabled={busy} onClick={() => void saveProduct()}>
              {productForm.id ? "Guardar cambios" : "Guardar ítem"}
            </button>
          </div>
        </section>
      )}

      <div className="products-table panel-card">
        <div className="data-table-head enhanced">
          <span>Ítem</span>
          <span>Estación</span>
          <span>Precio</span>
          <span>Mínimo</span>
          <span>Estado</span>
          <span>Acciones</span>
        </div>
        {products.map(product => (
          <div className="data-table-row enhanced" key={product.id}>
            <div className="product-name-cell">
              <span>{product.emoji}</span>
              <div>
                <b>{product.name}</b>
                <small>
                  {product.sku} · {categoryNames.get(product.categoryId) ?? product.categoryId} ·{" "}
                  {product.sellable ? "Vendible" : ""}
                  {product.sellable && product.ingredient ? " + " : ""}
                  {product.ingredient ? "Insumo" : ""}
                </small>
              </div>
            </div>
            <span>
              {product.stationOverride
                ? product.stationOverride === "bar"
                  ? "Bar"
                  : "Cocina"
                : categoryNames.get(product.categoryId) ?? "Categoría"}
            </span>
            <b>{formatMoney(product.priceCents)}</b>
            <span>{product.minStock}</span>
            <span className={`stock-badge ${product.active ? "ok" : "out"}`}>
              {product.active ? "Activo" : "Inactivo"}
            </span>
            <div className="product-actions">
              <button className="tiny-button" onClick={() => beginEditProduct(product)}>
                Editar
              </button>
              {product.active && (
                <button
                  className="tiny-button danger"
                  disabled={busy}
                  onClick={() => void removeProduct(product)}
                >
                  Baja
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      {sellables.length > 0 && ingredients.length > 0 && (
        <section className="panel-card recipe-panel">
          <div className="section-action-head">
            <div>
              <p className="eyebrow">Control de insumos</p>
              <h3>Recetas de producción</h3>
              <p className="muted-copy">
                Indica cuántas unidades de cada insumo se consumen por una unidad vendida.
              </p>
            </div>
            <button className="primary-button compact" disabled={busy} onClick={() => void saveRecipe()}>
              Guardar receta
            </button>
          </div>
          <label className="recipe-product">
            Producto vendible
            <select
              className="field-control"
              value={selectedRecipeProductId}
              onChange={event => setSelectedRecipeProductId(event.target.value)}
            >
              {sellables.map(product => (
                <option key={product.id} value={product.id}>
                  {product.emoji} {product.name}
                </option>
              ))}
            </select>
          </label>
          <div className="recipe-list">
            {ingredients.map(ingredient => (
              <label key={ingredient.id}>
                <span>
                  {ingredient.emoji} <b>{ingredient.name}</b>
                  <small>SKU {ingredient.sku}</small>
                </span>
                <input
                  className="field-control"
                  value={quantities[ingredient.id] ?? ""}
                  onChange={event =>
                    setQuantities({ ...quantities, [ingredient.id]: event.target.value })
                  }
                  inputMode="decimal"
                  placeholder="0"
                />
              </label>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
