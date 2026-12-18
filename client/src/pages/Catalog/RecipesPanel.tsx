import { useEffect, useMemo, useState } from "react";
import type { Product } from "@shared/types";
import { newCommandId } from "@/lib/commandId";
import type { RecipeLineView } from "@/lib/posViewModels";
import { trpc } from "@/lib/trpc";

export default function RecipesPanel({
  notify,
  refreshSnapshot,
}: {
  notify: (message: string) => void;
  refreshSnapshot: () => void;
}) {
  const utils = trpc.useUtils();
  const productsQuery = trpc.catalog.products.list.useQuery(
    { includeInactive: true },
    { retry: false },
  );
  const setRecipe = trpc.catalog.recipes.set.useMutation();

  const products = useMemo<Product[]>(
    () => productsQuery.data ?? [],
    [productsQuery.data],
  );
  const sellables = useMemo(
    () => products.filter(product => product.sellable && product.active),
    [products],
  );
  const ingredients = useMemo(
    () => products.filter(product => product.ingredient && product.active),
    [products],
  );

  const [selectedProductId, setSelectedProductId] = useState("");
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const recipeQuery = trpc.catalog.recipes.get.useQuery(
    { productId: selectedProductId },
    { enabled: Boolean(selectedProductId), retry: false },
  );

  useEffect(() => {
    if (selectedProductId && sellables.some(product => product.id === selectedProductId)) return;
    const first = sellables[0]?.id;
    if (first) setSelectedProductId(first);
  }, [sellables, selectedProductId]);

  useEffect(() => {
    const lines: RecipeLineView[] = recipeQuery.data ?? [];
    setQuantities(Object.fromEntries(lines.map(line => [line.ingredientId, String(line.qty)])));
  }, [recipeQuery.data]);

  async function saveRecipe() {
    if (!selectedProductId) return notify("Selecciona un producto vendible.");
    const invalid = ingredients.find(ingredient => {
      const value = (quantities[ingredient.id] ?? "").trim();
      if (!value) return false;
      const qty = Number(value);
      return !Number.isFinite(qty) || qty < 0;
    });
    if (invalid) return notify(`Cantidad inválida en ${invalid.name}: usa un número ≥ 0.`);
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
        productId: selectedProductId,
        items,
      });
      await utils.invalidate();
      refreshSnapshot();
      notify("Receta guardada.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "No se pudo guardar la receta.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel-card recipe-panel">
      <div className="section-action-head">
        <div>
          <p className="eyebrow">Recetas</p>
          <h3>Insumos por producto vendible</h3>
          <p className="muted-copy">
            Indica cuántas unidades de cada insumo activo se descuentan por cada unidad vendida. Un
            producto combinado puede venderse y descontar su receta (P-22).
          </p>
        </div>
        <button
          className="primary-button compact"
          disabled={busy || !selectedProductId}
          onClick={() => void saveRecipe()}
        >
          Guardar receta
        </button>
      </div>

      {!sellables.length ? (
        <p className="muted-copy">Registra un producto vendible activo para definir su receta.</p>
      ) : (
        <>
          <label className="recipe-product">
            Producto vendible
            <select
              className="field-control"
              value={selectedProductId}
              onChange={event => setSelectedProductId(event.target.value)}
            >
              {sellables.map(product => (
                <option key={product.id} value={product.id}>
                  {product.emoji} {product.name}
                  {product.ingredient ? " (combinado)" : ""}
                </option>
              ))}
            </select>
          </label>
          {ingredients.length ? (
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
          ) : (
            <p className="muted-copy">
              No hay insumos activos. Crea o activa un producto con el flag Insumo.
            </p>
          )}
        </>
      )}
    </section>
  );
}
