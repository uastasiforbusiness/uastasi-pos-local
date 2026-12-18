/**
 * Contratos de eventos del módulo Configuración (API pública, RT-12).
 *
 * No conoce Socket.io: el gateway de Tiempo Real conecta los listeners.
 */

export const ConfiguracionEvents = {
  SettingUpdated: "settings:updated",
  FeatureFlagUpdated: "settings:feature-flag-updated",
  ProfileActivated: "settings:profile-activated",
} as const;

export type SettingUpdatedPayload = {
  key: string;
  category: string;
  updatedBy: string;
  updatedAt: string;
};

export type FeatureFlagUpdatedPayload = {
  key: string;
  profileId: string;
  enabled: boolean;
  isOverride: boolean;
  updatedBy: string;
  updatedAt: string;
};

export type ProfileActivatedPayload = {
  profileId: string;
  previousProfileId: string | null;
  updatedBy: string;
  updatedAt: string;
};
