import { Pencil, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { STATIONS, type Product, type Station } from "@shared/types";
import { newCommandId } from "@/lib/commandId";
import type { CategoryView } from "@/lib/posViewModels";
import { trpc } from "@/lib/trpc";

type CategoryFormState = {
  id: string | null;
  name: string;
  station: Station;
  sortOrder: string;
  active: boolean;
};

const EMPTY_CATEGORY_FORM: CategoryFormState = {
  id: null,
  name: "",
  station: "kitchen",
  sortOrder: "0",
  active: true,
};

const STATION_LABEL: Record<Station, string> = {
  kitchen: "Cocina",
  bar: "Barra",
};

export default function CategoriesPanel({
  notify,
  refreshSnapshot,
}: {
  notify: (message: string) => void;
  refreshSnapshot: () => void;
}) {
  const utils = trpc.useUtils();
  const categoriesQuery = trpc.catalog.categories.list.useQuery({}, { retry: false });
  const productsQuery = trpc.catalog.products.list.useQuery(
    { includeInactive: true },
    { retry: false },
  );
  const createCategory = trpc.catalog.categories.create.useMutation();
  const updateCategory = trpc.catalog.categories.update.useMutation();
  const deactivateCategory = trpc.catalog.categories.deactivate.useMutation();

  const categories = useMemo<CategoryView[]>(
    () => [...(categoriesQuery.data ?? [])].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)),
    [categoriesQuery.data],
  );
  const activeProductsByCategory = useMemo(() => {
    const counts = new Map<string, number>();
    for (const product of (productsQuery.data ?? []) as Product[]) {
      if (!product.active) continue;
      counts.set(product.categoryId, (counts.get(product.categoryId) ?? 0) + 1);
    }
    return counts;
  }, [productsQuery.data]);

  const [form, setForm] = useState<CategoryFormState>(EMPTY_CATEGORY_FORM);
  const [busy, setBusy] = useState(false);

  function beginCreate() {
    setForm(EMPTY_CATEGORY_FORM);
  }

  function beginEdit(category: CategoryView) {
    setForm({
      id: category.id,
      name: category.name,
      station: category.station,
      sortOrder: String(category.sortOrder),
      active: category.active,
    });
  }

  async function saveCategory() {
    const name = form.name.trim();
    if (!name) return notify("Indica el nombre de la categoría.");
    const sortOrder = Number(form.sortOrder || 0);
    if (!Number.isInteger(sortOrder) || sortOrder < 0) {
      return notify("El orden debe ser un entero mayor o igual a cero.");
    }
    setBusy(true);
    try {
      if (form.id) {
        const current = categories.find(category => category.id === form.id);
        if (current?.active && !form.active) {
          const activeProducts = activeProductsByCategory.get(form.id) ?? 0;
          if (activeProducts > 0) {
            const proceed = window.confirm(
              `La categoría "${current.name}" tiene ${activeProducts} producto(s) activo(s). El servidor rechazará desactivarla; reasígnalos o desactívalos primero. ¿Continuar?`,
            );
            if (!proceed) return;
          }
        }
        await updateCategory.mutateAsync({
          commandId: newCommandId(),
          id: form.id,
          name,
          station: form.station,
          sortOrder,
          active: form.active,
        });
        notify("Categoría actualizada.");
      } else {
        await createCategory.mutateAsync({
          commandId: newCommandId(),
          name,
          station: form.station,
          sortOrder,
          active: form.active,
        });
        notify("Categoría creada.");
      }
      setForm(EMPTY_CATEGORY_FORM);
      await utils.invalidate();
      refreshSnapshot();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "No se pudo guardar la categoría.");
    } finally {
      setBusy(false);
    }
  }

  async function removeCategory(category: CategoryView) {
    const activeProducts = activeProductsByCategory.get(category.id) ?? 0;
    const warning =
      activeProducts > 0
        ? `La categoría "${category.name}" tiene ${activeProducts} producto(s) activo(s). El servidor rechazará la baja; primero reasígnalos o desactívalos. ¿Continuar?`
        : `¿Dar de baja la categoría "${category.name}"?`;
    if (!window.confirm(warning)) return;
    setBusy(true);
    try {
      await deactivateCategory.mutateAsync({ commandId: newCommandId(), id: category.id });
      if (form.id === category.id) setForm(EMPTY_CATEGORY_FORM);
      await utils.invalidate();
      refreshSnapshot();
      notify("Categoría dada de baja.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "No se pudo dar de baja la categoría.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel-card">
      <div className="section-action-head">
        <div>
          <p className="eyebrow">Categorías</p>
          <h3>Categorías y estación por defecto</h3>
          <p className="muted-copy">La estación define dónde se prepara y a qué impresora se rutea.</p>
        </div>
        {form.id && (
          <button className="outline-button compact" disabled={busy} onClick={beginCreate}>
            <Plus size={16} /> Nueva categoría
          </button>
        )}
      </div>

      <div className="form-grid">
        <label>
          Nombre
          <input
            className="field-control"
            value={form.name}
            onChange={event => setForm({ ...form, name: event.target.value })}
            placeholder="Nombre de la categoría"
            maxLength={100}
          />
        </label>
        <label>
          Estación por defecto
          <select
            className="field-control"
            value={form.station}
            onChange={event => setForm({ ...form, station: event.target.value as Station })}
          >
            {STATIONS.map(station => (
              <option key={station} value={station}>
                {STATION_LABEL[station]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Orden
          <input
            className="field-control"
            value={form.sortOrder}
            onChange={event => setForm({ ...form, sortOrder: event.target.value })}
            inputMode="numeric"
          />
        </label>
        <label>
          <span>
            <input
              type="checkbox"
              checked={form.active}
              onChange={event => setForm({ ...form, active: event.target.checked })}
            />{" "}
            Activa
          </span>
        </label>
      </div>
      <div className="form-button-row">
        {form.id && (
          <button className="outline-button compact" disabled={busy} onClick={beginCreate}>
            Cancelar edición
          </button>
        )}
        <button className="primary-button compact" disabled={busy} onClick={() => void saveCategory()}>
          {form.id ? "Guardar cambios" : "Guardar categoría"}
        </button>
      </div>

      <div className="movement-list">
        {categories.map(category => {
          const activeProducts = activeProductsByCategory.get(category.id) ?? 0;
          return (
            <div key={category.id}>
              <span className={`movement-type ${category.station === "bar" ? "out" : "in"}`}>
                {STATION_LABEL[category.station]}
              </span>
              <p>
                {category.name}
                <small>
                  Orden {category.sortOrder} · {category.active ? "Activa" : "Inactiva"}
                  {category.active && activeProducts > 0 ? ` · ${activeProducts} producto(s) activo(s)` : ""}
                </small>
              </p>
              <div className="product-actions">
                <button className="tiny-button" disabled={busy} onClick={() => beginEdit(category)}>
                  <Pencil size={14} /> Editar
                </button>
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
            </div>
          );
        })}
        {!categories.length && <p className="muted-copy">Aún no hay categorías registradas.</p>}
      </div>
    </section>
  );
}
