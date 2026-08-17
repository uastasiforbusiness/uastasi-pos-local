import { createHash } from "node:crypto";

export type ConfigurationNamespace = "business" | "runtime" | "station" | `plugin:${string}`;
export type ConfigurationValue = string | number | boolean | null | ConfigurationValue[] | { [key: string]: ConfigurationValue };
export type ConfigurationValueType = "string" | "number" | "boolean" | "enum" | "object" | "secret-reference";
export type ConfigurationSensitivity = "public" | "restricted" | "secret-reference";
export type ConfigurationApplyMode = "dynamic" | "new-operation-only" | "restart-required";

export type ConfigurationActor = {
  id: string;
  role: string;
  source?: "admin-ui" | "socket" | "plugin" | "system";
};

export type ConfigurationKeyDefinition = {
  namespace: ConfigurationNamespace;
  key: string;
  type: ConfigurationValueType;
  defaultValue: ConfigurationValue;
  sensitivity: ConfigurationSensitivity;
  applyMode: ConfigurationApplyMode;
  allowedRoles: string[];
  schemaVersion: number;
  description: string;
  validate?: (value: ConfigurationValue, values: Record<string, ConfigurationValue>) => string | null;
};

export type ConfigurationRevisionStatus = "draft" | "active" | "rolled-back";

export type ConfigurationRevision = {
  id: string;
  namespace: ConfigurationNamespace;
  revisionNumber: number;
  schemaVersion: number;
  status: ConfigurationRevisionStatus;
  values: Record<string, ConfigurationValue>;
  actorId: string;
  reason: string;
  previousRevision: number | null;
  checksum: string;
  createdAt: string;
};

export type ConfigurationSnapshot = {
  namespace: ConfigurationNamespace;
  revisionNumber: number;
  schemaVersion: number;
  values: Record<string, ConfigurationValue>;
  checksum: string;
  createdAt: string;
  source: "revisioned" | "legacy";
};

export type ConfigurationPatch = {
  namespace: ConfigurationNamespace;
  values: Record<string, ConfigurationValue>;
  expectedRevision?: number;
  reason: string;
};

export type ConfigurationValidationResult = {
  ok: boolean;
  errors: string[];
  warnings: string[];
  values: Record<string, ConfigurationValue>;
};

export type ConfigurationRepository = {
  ensureSchema(): void;
  getActive(namespace: ConfigurationNamespace): ConfigurationRevision | null;
  getRevision(namespace: ConfigurationNamespace, revisionNumber: number): ConfigurationRevision | null;
  listRevisions(namespace: ConfigurationNamespace): ConfigurationRevision[];
  appendRevision(input: Omit<ConfigurationRevision, "id" | "status">): ConfigurationRevision;
  activateRevision(namespace: ConfigurationNamespace, revisionNumber: number): ConfigurationRevision;
  publishRevision(input: Omit<ConfigurationRevision, "id" | "status">): ConfigurationRevision;
  ensureInitialRevision(input: {
    namespace: ConfigurationNamespace;
    values: Record<string, ConfigurationValue>;
    actorId: string;
    reason: string;
    createdAt: string;
  }): ConfigurationRevision;
  enqueueEvent(event: Omit<ConfigurationOutboxEvent, "id" | "publishedAt">): ConfigurationOutboxEvent;
  listPendingEvents(): ConfigurationOutboxEvent[];
  markEventPublished(id: string, publishedAt: string): void;
};

export type ConfigurationAuditPort = {
  append(actor: ConfigurationActor, event: string, detail: string): void;
};

export type ConfigurationChangedEvent = {
  type: "configuration.changed";
  namespace: ConfigurationNamespace;
  revisionNumber: number;
  checksum: string;
  changedKeys: string[];
};

export type ConfigurationOutboxEvent = ConfigurationChangedEvent & {
  id: string;
  createdAt: string;
  publishedAt: string | null;
};

export type ConfigurationEventPort = {
  publish(event: ConfigurationChangedEvent): void;
};

export const configurationDefinitions: ConfigurationKeyDefinition[] = [
  {
    namespace: "business",
    key: "businessName",
    type: "string",
    defaultValue: "UastasiProject POS",
    sensitivity: "public",
    applyMode: "dynamic",
    allowedRoles: ["admin"],
    schemaVersion: 1,
    description: "Nombre mostrado del negocio.",
    validate: value => typeof value === "string" && value.trim().length > 0 ? null : "businessName es obligatorio.",
  },
  {
    namespace: "business",
    key: "profile",
    type: "enum",
    defaultValue: "restaurant",
    sensitivity: "restricted",
    applyMode: "restart-required",
    allowedRoles: ["admin"],
    schemaVersion: 1,
    description: "Perfil operativo del negocio.",
    validate: value => ["taqueria", "cafe", "restaurant", "bar"].includes(String(value)) ? null : "profile no es válido.",
  },
  {
    namespace: "business",
    key: "taxRate",
    type: "number",
    defaultValue: 0.16,
    sensitivity: "restricted",
    applyMode: "new-operation-only",
    allowedRoles: ["admin"],
    schemaVersion: 1,
    description: "Tasa de impuesto decimal entre 0 y 1.",
    validate: value => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1 ? null : "taxRate debe estar entre 0 y 1.",
  },
  {
    namespace: "business",
    key: "currency",
    type: "string",
    defaultValue: "$",
    sensitivity: "restricted",
    applyMode: "new-operation-only",
    allowedRoles: ["admin"],
    schemaVersion: 1,
    description: "Símbolo de moneda.",
    validate: value => typeof value === "string" && value.trim().length > 0 ? null : "currency es obligatorio.",
  },
  {
    namespace: "business",
    key: "deliveryFee",
    type: "number",
    defaultValue: 0,
    sensitivity: "restricted",
    applyMode: "dynamic",
    allowedRoles: ["admin"],
    schemaVersion: 1,
    description: "Tarifa de delivery por defecto.",
    validate: value => typeof value === "number" && Number.isFinite(value) && value >= 0 ? null : "deliveryFee no puede ser negativo.",
  },
  {
    namespace: "business",
    key: "ticketDisclaimer",
    type: "string",
    defaultValue: "Comprobante operativo no fiscal",
    sensitivity: "public",
    applyMode: "dynamic",
    allowedRoles: ["admin"],
    schemaVersion: 1,
    description: "Texto operativo mostrado en tickets.",
  },
  {
    namespace: "business",
    key: "lanAddress",
    type: "string",
    defaultValue: "",
    sensitivity: "restricted",
    applyMode: "dynamic",
    allowedRoles: ["admin"],
    schemaVersion: 1,
    description: "Dirección LAN mostrada para conectar estaciones.",
  },
  {
    namespace: "business",
    key: "setupCompleted",
    type: "boolean",
    defaultValue: false,
    sensitivity: "restricted",
    applyMode: "dynamic",
    allowedRoles: ["admin", "system"],
    schemaVersion: 1,
    description: "Indica si la activación inicial está completada.",
  },
  {
    namespace: "business",
    key: "maxTipPct",
    type: "number",
    defaultValue: 20,
    sensitivity: "restricted",
    applyMode: "new-operation-only",
    allowedRoles: ["admin"],
    schemaVersion: 1,
    description: "Tope porcentual de propina.",
    validate: value => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100 ? null : "maxTipPct debe estar entre 0 y 100.",
  },
  {
    namespace: "business",
    key: "offlineMaxAmount",
    type: "number",
    defaultValue: 0,
    sensitivity: "restricted",
    applyMode: "new-operation-only",
    allowedRoles: ["admin"],
    schemaVersion: 1,
    description: "Límite máximo por pago offline condicional.",
    validate: value => typeof value === "number" && Number.isFinite(value) && value >= 0 ? null : "offlineMaxAmount no puede ser negativo.",
  },
];

const definitionKey = (namespace: ConfigurationNamespace, key: string) => `${namespace}:${key}`;

export function getConfigurationDefinition(namespace: ConfigurationNamespace, key: string) {
  return configurationDefinitions.find(item => item.namespace === namespace && item.key === key);
}

export function stableConfigurationJson(value: ConfigurationValue | Record<string, ConfigurationValue>): string {
  if (Array.isArray(value)) return `[${value.map(stableConfigurationJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableConfigurationJson((value as Record<string, ConfigurationValue>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function configurationChecksum(values: Record<string, ConfigurationValue>) {
  return createHash("sha256").update(stableConfigurationJson(values)).digest("hex");
}

export class ConfigurationService {
  constructor(
    private readonly repository: ConfigurationRepository,
    private readonly audit: ConfigurationAuditPort,
    private readonly events: ConfigurationEventPort,
    private readonly clock: () => string = () => new Date().toISOString(),
  ) {}

  initialize() {
    this.repository.ensureSchema();
  }

  initializeNamespace(namespace: ConfigurationNamespace, values: Record<string, ConfigurationValue>, actor: ConfigurationActor, reason = "Migración inicial de configuración") {
    return this.repository.ensureInitialRevision({ namespace, values, actorId: actor.id, reason, createdAt: this.clock() });
  }

  getActiveSnapshot(namespace: ConfigurationNamespace): ConfigurationSnapshot | null {
    const active = this.repository.getActive(namespace);
    if (!active) return null;
    return {
      namespace: active.namespace,
      revisionNumber: active.revisionNumber,
      schemaVersion: active.schemaVersion,
      values: { ...active.values },
      checksum: active.checksum,
      createdAt: active.createdAt,
      source: "revisioned",
    };
  }

  validate(patch: ConfigurationPatch): ConfigurationValidationResult {
    const errors: string[] = [];
    const warnings: string[] = [];
    const current = this.repository.getActive(patch.namespace);
    const values = { ...(current?.values || {}), ...patch.values };

    for (const [key, value] of Object.entries(patch.values)) {
      const definition = getConfigurationDefinition(patch.namespace, key);
      if (!definition) {
        warnings.push(`La clave ${definitionKey(patch.namespace, key)} no está registrada; se conservará solo si el namespace la permite.`);
        continue;
      }
      if (definition.type === "number" && typeof value !== "number") errors.push(`${key} debe ser numérico.`);
      if (definition.type === "boolean" && typeof value !== "boolean") errors.push(`${key} debe ser booleano.`);
      if (definition.type === "string" && typeof value !== "string") errors.push(`${key} debe ser texto.`);
      const validationError = definition.validate?.(value, values);
      if (validationError) errors.push(validationError);
    }

    if (!patch.reason.trim()) errors.push("El motivo del cambio es obligatorio.");
    return { ok: errors.length === 0, errors, warnings, values };
  }

  publish(patch: ConfigurationPatch, actor: ConfigurationActor): ConfigurationRevision {
    const validation = this.validate(patch);
    if (!validation.ok) throw new Error(validation.errors.join(" "));
    const current = this.repository.getActive(patch.namespace);
    for (const key of Object.keys(patch.values)) {
      const definition = getConfigurationDefinition(patch.namespace, key);
      if (definition && !definition.allowedRoles.includes(actor.role) && actor.role !== "system") {
        throw new Error(`El rol ${actor.role} no puede modificar ${patch.namespace}:${key}.`);
      }
    }
    if (patch.expectedRevision !== undefined && patch.expectedRevision !== (current?.revisionNumber || 0)) {
      throw new Error(`Conflicto de configuración: se esperaba la revisión ${patch.expectedRevision} y está activa la ${current?.revisionNumber || 0}.`);
    }
    const changedKeys = Object.keys(patch.values);
    const active = this.repository.publishRevision({
      namespace: patch.namespace,
      revisionNumber: (current?.revisionNumber || 0) + 1,
      schemaVersion: Math.max(...configurationDefinitions.filter(item => item.namespace === patch.namespace).map(item => item.schemaVersion), 1),
      values: validation.values,
      actorId: actor.id,
      reason: patch.reason.trim(),
      previousRevision: current?.revisionNumber || null,
      checksum: configurationChecksum(validation.values),
      createdAt: this.clock(),
    });
    this.audit.append(actor, "CONFIGURATION_PUBLISHED", `Publicado ${patch.namespace} revisión ${active.revisionNumber}: ${changedKeys.join(", ") || "sin claves"}.`);
    const event = this.repository.enqueueEvent({ type: "configuration.changed", namespace: patch.namespace, revisionNumber: active.revisionNumber, checksum: active.checksum, changedKeys, createdAt: this.clock() });
    this.events.publish(event);
    this.repository.markEventPublished(event.id, this.clock());
    return active;
  }

  rollback(namespace: ConfigurationNamespace, targetRevision: number, actor: ConfigurationActor, reason: string): ConfigurationRevision {
    const target = this.repository.getRevision(namespace, targetRevision);
    if (!target) throw new Error(`No existe la revisión ${targetRevision} para ${namespace}.`);
    return this.publish({ namespace, values: target.values, expectedRevision: this.repository.getActive(namespace)?.revisionNumber || 0, reason }, actor);
  }
}
