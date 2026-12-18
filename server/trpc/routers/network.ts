/**
 * Router tRPC `network` — estado de red, estaciones y healthcheck (F2-10).
 * Lecturas permitidas a admin/cashier; sin configuración administrativa aquí.
 */

import { z } from "zod";
import * as configuracionService from "../../modules/configuracion/service";
import { listConnectedStations } from "../../modules/tiempo-real/service";
import { adminQuery, roleQuery, router } from "../trpc";
import { collectSystemHealth } from "../health";

const emptySchema = z.object({}).optional();

const NETWORK_ROLES = ["admin", "cashier"] as const;

function settingNumber(
  db: Parameters<typeof configuracionService.getSetting>[0],
  key: string,
  fallback: number,
): number {
  const entry = configuracionService.getSetting(db, key);
  return typeof entry?.value === "number" ? entry.value : fallback;
}

function settingString(
  db: Parameters<typeof configuracionService.getSetting>[0],
  key: string,
  fallback: string,
): string {
  const entry = configuracionService.getSetting(db, key);
  return typeof entry?.value === "string" && entry.value.trim() ? entry.value : fallback;
}

export const networkRouter = router({
  status: roleQuery(NETWORK_ROLES, emptySchema, ({ ctx }) => ({
    ip: settingString(ctx.db.connection, "network.host_ip", "127.0.0.1"),
    port: settingNumber(ctx.db.connection, "network.port", 3000),
    uptime: Math.floor(process.uptime()),
    version: process.env.npm_package_version ?? "1.0.0",
    build: process.env.NODE_ENV === "production" ? "production" : "local",
  })),

  stations: adminQuery(emptySchema, () =>
    listConnectedStations().map(station => ({
      id: station.id,
      name: station.name,
      role: station.role,
      station: station.station,
      ipAddress: station.ipAddress,
      connectedAt: station.connectedAt,
      lastActivityAt: station.lastActivityAt,
    })),
  ),

  health: roleQuery(NETWORK_ROLES, emptySchema, ({ ctx }) => {
    const health = collectSystemHealth(ctx.db);
    return {
      ok: health.ok,
      timestamp: health.timestamp,
      db: health.db,
      printQueue: health.printQueue,
      backups: health.backups,
      sockets: health.sockets,
      migration: health.migration,
      warnings: health.warnings,
    };
  }),
});
