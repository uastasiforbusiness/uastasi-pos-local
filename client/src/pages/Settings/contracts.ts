export interface CommandContext {
  /** Generado por intento de envío; el adaptador tRPC lo propaga a la mutación. */
  commandId: string;
}

export type SettingsMutation<T> = (
  input: T,
  context: CommandContext,
) => void | Promise<void>;

export type SettingsAction = (context: CommandContext) => void | Promise<void>;

export interface SectionState {
  isLoading?: boolean;
  isSaving?: boolean;
  error?: string | null;
}

export interface SelectOption {
  value: string;
  label: string;
}
