/**
 * Contratos de eventos del módulo Configuración (API pública, RT-12).
 *
 * Nombres y payloads canónicos: docs/reglas.md §8, docs/esquema-v2.md §4.3 y
 * docs/eventos.md. No conoce Socket.io: el gateway de Tiempo Real conecta los
 * listeners.
 */

import type { OnboardingSettings, SettingsCategory } from "../../../shared/settings";
import type { BusinessProfile, EventEnvelope } from "../../../shared/types";

export const ConfiguracionEvents = {
  SettingUpdated: "settings:updated",
  FeatureFlagsUpdated: "featureFlags:updated",
  ProfileChanged: "profile:changed",
  PrintersUpdated: "printers:updated",
  OnboardingStatusChanged: "onboarding:statusChanged",
  OnboardingCompleted: "onboarding:completed",
} as const;

export type SettingUpdatedPayload = EventEnvelope & {
  key: string;
  category: SettingsCategory;
};

export type FeatureFlagsUpdatedPayload = EventEnvelope & {
  profileId: BusinessProfile;
  flags: Record<string, boolean>;
  /** Solo los flags cuyo valor efectivo cambió (`from` → `to`). */
  flags_diff: Record<string, { from: boolean; to: boolean }>;
  actor_id: string;
};

export type ProfileChangedPayload = EventEnvelope & {
  newProfileId: BusinessProfile;
  from: BusinessProfile | null;
  to: BusinessProfile;
  actor_id: string;
};

export type PrinterUpdatedAction = "create" | "update" | "deactivate";

export type PrintersUpdatedPayload = EventEnvelope & {
  printerId: string;
  action: PrinterUpdatedAction;
};

export type OnboardingStatusChangedPayload = EventEnvelope & {
  checklist: OnboardingSettings["checklist"];
};

export type OnboardingCompletedPayload = EventEnvelope & {
  completedAt: string;
  noPrinterMode: boolean;
};

export type ConfiguracionEvent =
  | { type: typeof ConfiguracionEvents.SettingUpdated; payload: SettingUpdatedPayload }
  | { type: typeof ConfiguracionEvents.FeatureFlagsUpdated; payload: FeatureFlagsUpdatedPayload }
  | { type: typeof ConfiguracionEvents.ProfileChanged; payload: ProfileChangedPayload }
  | { type: typeof ConfiguracionEvents.PrintersUpdated; payload: PrintersUpdatedPayload }
  | {
      type: typeof ConfiguracionEvents.OnboardingStatusChanged;
      payload: OnboardingStatusChangedPayload;
    }
  | { type: typeof ConfiguracionEvents.OnboardingCompleted; payload: OnboardingCompletedPayload };

export type ConfiguracionEventListener = (event: ConfiguracionEvent) => void;

const globalListeners = new Set<ConfiguracionEventListener>();

/**
 * Suscribe el adaptador de Tiempo Real (Socket.io) a los eventos del módulo.
 * El servicio sigue sin conocer Socket.io; el composition root conecta ambos.
 */
export function subscribeConfiguracionEvents(listener: ConfiguracionEventListener): () => void {
  globalListeners.add(listener);
  return () => {
    globalListeners.delete(listener);
  };
}

/** Emisor tipado del módulo; el servicio no conoce a los consumidores. */
export class ConfiguracionEventEmitter {
  constructor(private readonly listener?: ConfiguracionEventListener) {}

  private dispatch(event: ConfiguracionEvent): void {
    this.listener?.(event);
    for (const listener of Array.from(globalListeners)) listener(event);
  }

  settingUpdated(payload: SettingUpdatedPayload): void {
    this.dispatch({ type: ConfiguracionEvents.SettingUpdated, payload });
  }

  featureFlagsUpdated(payload: FeatureFlagsUpdatedPayload): void {
    this.dispatch({ type: ConfiguracionEvents.FeatureFlagsUpdated, payload });
  }

  profileChanged(payload: ProfileChangedPayload): void {
    this.dispatch({ type: ConfiguracionEvents.ProfileChanged, payload });
  }

  printersUpdated(payload: PrintersUpdatedPayload): void {
    this.dispatch({ type: ConfiguracionEvents.PrintersUpdated, payload });
  }

  onboardingStatusChanged(payload: OnboardingStatusChangedPayload): void {
    this.dispatch({ type: ConfiguracionEvents.OnboardingStatusChanged, payload });
  }

  onboardingCompleted(payload: OnboardingCompletedPayload): void {
    this.dispatch({ type: ConfiguracionEvents.OnboardingCompleted, payload });
  }
}
