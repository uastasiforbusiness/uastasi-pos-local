import { describe, expect, it } from "vitest";
import {
  ConfigurationService,
  type ConfigurationActor,
  type ConfigurationAuditPort,
  type ConfigurationEventPort,
  type ConfigurationRepository,
  type ConfigurationRevision,
  type ConfigurationNamespace,
} from "./configuration";

class MemoryConfigurationRepository implements ConfigurationRepository {
  private readonly revisions = new Map<ConfigurationNamespace, ConfigurationRevision[]>();

  ensureSchema() {}

  getActive(namespace: ConfigurationNamespace) {
    return [...(this.revisions.get(namespace) || [])].reverse().find(item => item.status === "active") || null;
  }

  getRevision(namespace: ConfigurationNamespace, revisionNumber: number) {
    return (this.revisions.get(namespace) || []).find(item => item.revisionNumber === revisionNumber) || null;
  }

  listRevisions(namespace: ConfigurationNamespace) {
    return [...(this.revisions.get(namespace) || [])];
  }

  appendRevision(input: Omit<ConfigurationRevision, "id" | "status">) {
    const revision: ConfigurationRevision = { ...input, id: `${input.namespace}-${input.revisionNumber}`, status: "draft" };
    this.revisions.set(input.namespace, [...(this.revisions.get(input.namespace) || []), revision]);
    return revision;
  }

  activateRevision(namespace: ConfigurationNamespace, revisionNumber: number) {
    const revisions = (this.revisions.get(namespace) || []).map(item => ({ ...item, status: item.revisionNumber === revisionNumber ? "active" as const : item.status === "active" ? "rolled-back" as const : item.status }));
    this.revisions.set(namespace, revisions);
    return revisions.find(item => item.revisionNumber === revisionNumber)!;
  }

  publishRevision(input: Omit<ConfigurationRevision, "id" | "status">) {
    const revision = this.appendRevision(input);
    return this.activateRevision(input.namespace, revision.revisionNumber);
  }

  ensureInitialRevision(input: Parameters<ConfigurationRepository["ensureInitialRevision"]>[0]) {
    const existing = this.getActive(input.namespace);
    if (existing) return existing;
    const revision = this.appendRevision({
      namespace: input.namespace,
      revisionNumber: 1,
      schemaVersion: 1,
      values: input.values,
      actorId: input.actorId,
      reason: input.reason,
      previousRevision: null,
      checksum: "initial",
      createdAt: input.createdAt,
    });
    return this.activateRevision(input.namespace, revision.revisionNumber);
  }

  private readonly pendingEvents: Array<Parameters<ConfigurationRepository["enqueueEvent"]>[0] & { id: string; publishedAt: string | null }> = [];

  enqueueEvent(event: Parameters<ConfigurationRepository["enqueueEvent"]>[0]) {
    const created = { ...event, id: `event-${this.pendingEvents.length + 1}`, publishedAt: null };
    this.pendingEvents.push(created);
    return created;
  }

  listPendingEvents() {
    return this.pendingEvents.filter(event => !event.publishedAt);
  }

  markEventPublished(id: string, publishedAt: string) {
    const event = this.pendingEvents.find(item => item.id === id);
    if (event) event.publishedAt = publishedAt;
  }
}

function createService() {
  const repository = new MemoryConfigurationRepository();
  const auditEntries: string[] = [];
  const events: Array<{ namespace: ConfigurationNamespace; revisionNumber: number }> = [];
  const audit: ConfigurationAuditPort = { append: (_actor, event, detail) => auditEntries.push(`${event}:${detail}`) };
  const eventPort: ConfigurationEventPort = { publish: event => events.push({ namespace: event.namespace, revisionNumber: event.revisionNumber }) };
  const service = new ConfigurationService(repository, audit, eventPort, () => "2026-08-17T00:00:00.000Z");
  service.initialize();
  return { service, repository, auditEntries, events };
}

const admin: ConfigurationActor = { id: "emp-admin", role: "admin", source: "admin-ui" };

describe("ConfigurationService", () => {
  it("valida y publica una revisión de business con checksum y evento", () => {
    const { service, repository, auditEntries, events } = createService();
    const revision = service.publish({ namespace: "business", values: { businessName: "Casa Uastasi", taxRate: 0.16 }, reason: "Configuración inicial" }, admin);

    expect(revision.revisionNumber).toBe(1);
    expect(revision.status).toBe("active");
    expect(revision.values.businessName).toBe("Casa Uastasi");
    expect(revision.checksum).toHaveLength(64);
    expect(repository.getActive("business")?.revisionNumber).toBe(1);
    expect(events).toEqual([{ namespace: "business", revisionNumber: 1 }]);
    expect(auditEntries[0]).toContain("CONFIGURATION_PUBLISHED");
  });

  it("rechaza valores fuera del schema antes de persistir", () => {
    const { service, repository } = createService();

    expect(() => service.publish({ namespace: "business", values: { taxRate: 1.5 }, reason: "Prueba inválida" }, admin)).toThrow("taxRate debe estar entre 0 y 1");
    expect(repository.listRevisions("business")).toHaveLength(0);
  });

  it("rechaza una publicación con revisión esperada obsoleta", () => {
    const { service } = createService();
    service.publish({ namespace: "business", values: { businessName: "Primera" }, reason: "Primera publicación" }, admin);

    expect(() => service.publish({ namespace: "business", values: { businessName: "Segunda" }, expectedRevision: 0, reason: "Conflicto" }, admin)).toThrow("Conflicto de configuración");
  });

  it("hace rollback mediante una nueva revisión y conserva el historial", () => {
    const { service, repository } = createService();
    service.publish({ namespace: "business", values: { businessName: "Primera" }, reason: "Primera publicación" }, admin);
    service.publish({ namespace: "business", values: { businessName: "Segunda" }, reason: "Segunda publicación" }, admin);
    const rollback = service.rollback("business", 1, admin, "Revertir cambio de nombre");

    expect(rollback.revisionNumber).toBe(3);
    expect(rollback.values.businessName).toBe("Primera");
    expect(repository.listRevisions("business")).toHaveLength(3);
    expect(repository.getActive("business")?.revisionNumber).toBe(3);
  });
});
