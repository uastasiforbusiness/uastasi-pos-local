import { SectionIntro } from "@/components/pos/Primitives";
import type { PosSnapshot } from "@/lib/posSnapshot";
import CategoriesPanel from "./CategoriesPanel";
import ProductsPanel from "./ProductsPanel";
import RecipesPanel from "./RecipesPanel";
import StockPanel from "./StockPanel";

export default function CatalogView({
  notify,
  refreshSnapshot,
  snapshot,
  onOpenInventory,
}: {
  notify: (message: string) => void;
  refreshSnapshot: () => void;
  snapshot: PosSnapshot | null;
  onOpenInventory?: () => void;
}) {
  return (
    <div className="section-stack">
      <SectionIntro
        eyebrow="Catálogo e insumos"
        title="Productos y recetas"
        description="Registra categorías, productos vendibles e insumos, recetas y control de stock. El dinero se guarda en centavos y se presenta en pesos MXN; los ajustes de existencias viven en Inventario."
      />
      <CategoriesPanel notify={notify} refreshSnapshot={refreshSnapshot} />
      <ProductsPanel notify={notify} refreshSnapshot={refreshSnapshot} snapshot={snapshot} />
      <RecipesPanel notify={notify} refreshSnapshot={refreshSnapshot} />
      <StockPanel onOpenInventory={onOpenInventory} />
    </div>
  );
}
