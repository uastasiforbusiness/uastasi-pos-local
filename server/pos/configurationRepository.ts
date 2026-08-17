import { randomUUID } from "node:crypto";
import {
  configurationChecksum,
  type ConfigurationNamespace,
  type ConfigurationRepository,
  type ConfigurationRevision,
  type ConfigurationValue,
} from "./configuration";

type SqliteStatement = {
  get: (...params: unknown[]) => unknown;
  all?: (...params: unknown[]) => unknown[];
  run: (...params: unknown[]) => unknown;
};

type SqliteDatabase = {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
};

export type SqliteConfigurationRepositoryOptions = {
  now?: () => string;
};

function parseRevision(row: Record<string, unknown>): ConfigurationRevision {
  return {
    id: String(row.id),
    namespace: String(row.namespace) as ConfigurationNamespace,
    revisionNumber: Number(row.revisionNumber),
    schemaVersion: Number(row.schemaVersion),
    status: String(row.status) as ConfigurationRevision["status"],
    values: JSON.parse(String(row.valuesJson)) as Record<string, ConfigurationValue>,
    actorId: String(row.actorId),
    reason: String(row.reason),
    previousRevision: row.previousRevision === null || row.previousRevision === undefined ? null : Number(row.previousRevision),
    checksum: String(row.checksum),
    createdAt: String(row.createdAt),
  };
}

export class SqliteConfigurationRepository implements ConfigurationRepository {
  private readonly now: () => string;

  constructor(private readonly db: SqliteDatabase, options: SqliteConfigurationRepositoryOptions = {}) {
    this.now = options.now || (() => new Date().toISOString());
  }

  ensureSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS config_namespace (
        namespace TEXT PRIMARY KEY,
        active_revision INTEGER,
        schema_version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS config_revision (
        id TEXT PRIMARY KEY,
        namespace TEXT NOT NULL,
        revision_number INTEGER NOT NULL,
        schema_version INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('draft', 'active', 'rolled-back')),
        values_json TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        reason TEXT NOT NULL,
        previous_revision INTEGER,
        checksum TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(namespace, revision_number),
        FOREIGN KEY(namespace) REFERENCES config_namespace(namespace)
      );
      CREATE INDEX IF NOT EXISTS idx_config_revision_namespace_created
        ON config_revision(namespace, created_at);
      CREATE TABLE IF NOT EXISTS config_outbox (
        id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        namespace TEXT NOT NULL,
        revision_number INTEGER NOT NULL,
        checksum TEXT NOT NULL,
        changed_keys_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        published_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_config_outbox_pending
        ON config_outbox(published_at, created_at);
    `);
  }

  getActive(namespace: ConfigurationNamespace) {
    const row = this.db.prepare(`
      SELECT id, namespace, revision_number AS revisionNumber, schema_version AS schemaVersion,
             status, values_json AS valuesJson, actor_id AS actorId, reason,
             previous_revision AS previousRevision, checksum, created_at AS createdAt
      FROM config_revision
      WHERE namespace = ? AND status = 'active'
      ORDER BY revision_number DESC
      LIMIT 1
    `).get(namespace) as Record<string, unknown> | undefined;
    return row ? parseRevision(row) : null;
  }

  getRevision(namespace: ConfigurationNamespace, revisionNumber: number) {
    const row = this.db.prepare(`
      SELECT id, namespace, revision_number AS revisionNumber, schema_version AS schemaVersion,
             status, values_json AS valuesJson, actor_id AS actorId, reason,
             previous_revision AS previousRevision, checksum, created_at AS createdAt
      FROM config_revision
      WHERE namespace = ? AND revision_number = ?
      LIMIT 1
    `).get(namespace, revisionNumber) as Record<string, unknown> | undefined;
    return row ? parseRevision(row) : null;
  }

  listRevisions(namespace: ConfigurationNamespace) {
    const rows = (this.db.prepare(`
      SELECT id, namespace, revision_number AS revisionNumber, schema_version AS schemaVersion,
             status, values_json AS valuesJson, actor_id AS actorId, reason,
             previous_revision AS previousRevision, checksum, created_at AS createdAt
      FROM config_revision
      WHERE namespace = ?
      ORDER BY revision_number ASC
    `).all?.(namespace) || []) as Record<string, unknown>[];
    return rows.map(parseRevision);
  }

  appendRevision(input: Omit<ConfigurationRevision, "id" | "status">) {
    const revision: ConfigurationRevision = {
      ...input,
      id: randomUUID(),
      status: "draft",
    };
    this.db.prepare(`
      INSERT INTO config_revision (
        id, namespace, revision_number, schema_version, status, values_json,
        actor_id, reason, previous_revision, checksum, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      revision.id,
      revision.namespace,
      revision.revisionNumber,
      revision.schemaVersion,
      revision.status,
      JSON.stringify(revision.values),
      revision.actorId,
      revision.reason,
      revision.previousRevision,
      revision.checksum,
      revision.createdAt,
    );
    return revision;
  }

  publishRevision(input: Omit<ConfigurationRevision, "id" | "status">) {
    const revision: ConfigurationRevision = { ...input, id: randomUUID(), status: "draft" };
    const timestamp = this.now();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(`
        INSERT INTO config_namespace (namespace, active_revision, schema_version, created_at, updated_at)
        VALUES (?, NULL, ?, ?, ?)
        ON CONFLICT(namespace) DO NOTHING
      `).run(revision.namespace, revision.schemaVersion, timestamp, timestamp);
      this.db.prepare(`UPDATE config_revision SET status = 'rolled-back' WHERE namespace = ? AND status = 'active'`).run(revision.namespace);
      this.db.prepare(`
        INSERT INTO config_revision (
          id, namespace, revision_number, schema_version, status, values_json,
          actor_id, reason, previous_revision, checksum, created_at
        ) VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)
      `).run(
        revision.id,
        revision.namespace,
        revision.revisionNumber,
        revision.schemaVersion,
        JSON.stringify(revision.values),
        revision.actorId,
        revision.reason,
        revision.previousRevision,
        revision.checksum,
        revision.createdAt,
      );
      this.db.prepare(`
        UPDATE config_namespace SET active_revision = ?, schema_version = ?, updated_at = ? WHERE namespace = ?
      `).run(revision.revisionNumber, revision.schemaVersion, timestamp, revision.namespace);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.getRevision(revision.namespace, revision.revisionNumber)!;
  }

  activateRevision(namespace: ConfigurationNamespace, revisionNumber: number) {
    const target = this.getRevision(namespace, revisionNumber);
    if (!target) throw new Error(`No existe la revisión ${revisionNumber} para ${namespace}.`);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("UPDATE config_revision SET status = 'rolled-back' WHERE namespace = ? AND status = 'active'").run(namespace);
      this.db.prepare("UPDATE config_revision SET status = 'active' WHERE namespace = ? AND revision_number = ?").run(namespace, revisionNumber);
      const timestamp = this.now();
      this.db.prepare(`
        INSERT INTO config_namespace (namespace, active_revision, schema_version, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(namespace) DO UPDATE SET active_revision = excluded.active_revision, schema_version = excluded.schema_version, updated_at = excluded.updated_at
      `).run(namespace, revisionNumber, target.schemaVersion, timestamp, timestamp);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.getRevision(namespace, revisionNumber)!;
  }

  ensureInitialRevision(input: Parameters<ConfigurationRepository["ensureInitialRevision"]>[0]) {
    const active = this.getActive(input.namespace);
    if (active) return active;
    this.db.prepare(`
      INSERT INTO config_namespace (namespace, active_revision, schema_version, created_at, updated_at)
      VALUES (?, NULL, 1, ?, ?)
      ON CONFLICT(namespace) DO NOTHING
    `).run(input.namespace, input.createdAt, input.createdAt);
    const revision = this.appendRevision({
      namespace: input.namespace,
      revisionNumber: 1,
      schemaVersion: 1,
      values: input.values,
      actorId: input.actorId,
      reason: input.reason,
      previousRevision: null,
      checksum: configurationChecksum(input.values),
      createdAt: input.createdAt,
    });
    return this.activateRevision(input.namespace, revision.revisionNumber);
  }

  enqueueEvent(event: Parameters<ConfigurationRepository["enqueueEvent"]>[0]) {
    const id = randomUUID();
    this.db.prepare(`
      INSERT INTO config_outbox (id, event_type, namespace, revision_number, checksum, changed_keys_json, created_at, published_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
    `).run(id, event.type, event.namespace, event.revisionNumber, event.checksum, JSON.stringify(event.changedKeys), event.createdAt);
    return { ...event, id, publishedAt: null };
  }

  listPendingEvents() {
    const rows = (this.db.prepare(`
      SELECT id, event_type AS eventType, namespace, revision_number AS revisionNumber,
             checksum, changed_keys_json AS changedKeysJson, created_at AS createdAt, published_at AS publishedAt
      FROM config_outbox
      WHERE published_at IS NULL
      ORDER BY created_at ASC
    `).all?.() || []) as Record<string, unknown>[];
    return rows.map(row => ({
      id: String(row.id),
      type: String(row.eventType) as "configuration.changed",
      namespace: String(row.namespace) as ConfigurationNamespace,
      revisionNumber: Number(row.revisionNumber),
      checksum: String(row.checksum),
      changedKeys: JSON.parse(String(row.changedKeysJson)) as string[],
      createdAt: String(row.createdAt),
      publishedAt: null,
    }));
  }

  markEventPublished(id: string, publishedAt: string) {
    this.db.prepare("UPDATE config_outbox SET published_at = ? WHERE id = ?").run(publishedAt, id);
  }
}
