import type { Station } from "@shared/types";

/** Categoría de catálogo tal como la expone el router tRPC `catalog.categories.list`. */
export type CategoryView = {
  id: string;
  name: string;
  station: Station;
  sortOrder: number;
  active: boolean;
  updatedBy: string;
  updatedAt: string;
};

/** Línea de receta tal como la expone `catalog.recipes.get`. */
export type RecipeLineView = {
  ingredientId: string;
  qty: number;
};
