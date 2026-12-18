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
};

export type ProfileChangedPayload = EventEnvelope & {
  newProfileId: BusinessProfile;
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

/** Emisor tipado del módulo; el servicio no conoce a los consumidores. */
export class ConfiguracionEventEmitter {
  constructor(private readonly listener?: ConfiguracionEventListener) {}

  settingUpdated(payload: SettingUpdatedPayload): void {
    this.listener?.({ type: ConfiguracionEvents.SettingUpdated, payload });
  }

  featureFlagsUpdated(payload: FeatureFlagsUpdatedPayload): void {
    this.listener?.({ type: ConfiguracionEvents.FeatureFlagsUpdated, payload });
  }

  profileChanged(payload: ProfileChangedPayload): void {
    this.listener?.({ type: ConfiguracionEvents.ProfileChanged, payload });
  }

  printersUpdated(payload: PrintersUpdatedPayload): void {
    this.listener?.({ type: ConfiguracionEvents.PrintersUpdated, payload });
  }

  onboardingStatusChanged(payload: OnboardingStatusChangedPayload): void {
    this.listener?.({ type: ConfiguracionEvents.OnboardingStatusChanged, payload });
  }

  onboardingCompleted(payload: OnboardingCompletedPayload): void {
    this.listener?.({ type: ConfiguracionEvents.OnboardingCompleted, payload });
  }
}
