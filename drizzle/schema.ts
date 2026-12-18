import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * Tabla legada del blob de estado (v1). Se conserva hasta la migración v1→v2
 * (F2-02); el esquema relacional v2 se crea en F2-01.
 */
export const posState = sqliteTable("pos_state", {
  id: integer("id").primaryKey(),
  payload: text("payload").notNull(),
  updatedAt: text("updatedAt").notNull(),
});
