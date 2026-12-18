import { AlertTriangle } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";

import { SaveBar } from "../components/SaveBar";
import { Panel, SectionShell } from "../components/SectionShell";
import { StatusBadge } from "../components/StatusBadge";
import type { SectionState, SettingsMutation } from "../contracts";
import { useSectionForm } from "../hooks/useSectionForm";

export interface ProfileOption {
  id: string;
  name: string;
  description: string;
}

export interface FeatureSetting {
  key: string;
  label: string;
  description: string;
  enabled: boolean;
  isOverride: boolean;
}

export interface ProfileForm {
  profileId: string;
  features: FeatureSetting[];
}

export interface ProfileSectionProps extends SectionState {
  data: {
    form: ProfileForm;
    profiles: ProfileOption[];
    warnings: string[];
  };
  onSave: SettingsMutation<ProfileForm>;
}

export function ProfileSection({ data, onSave, isSaving, ...state }: ProfileSectionProps) {
  const form = useSectionForm(data.form, onSave, {
    successMessage: "Perfil y módulos guardados.",
    externalPending: isSaving,
  });

  function updateFeature(key: string, patch: Partial<FeatureSetting>) {
    form.update({
      features: form.draft.features.map(feature =>
        feature.key === key ? { ...feature, ...patch } : feature,
      ),
    });
  }

  return (
    <SectionShell
      title="Perfil y módulos activos"
      description="Selecciona el perfil y administra overrides explícitos. Las compatibilidades y comandas pendientes se validan en servidor."
      {...state}
    >
      {data.warnings.length > 0 ? (
        <Alert className="border-amber-200 bg-amber-50 text-amber-950">
          <AlertTriangle aria-hidden="true" />
          <AlertTitle>Revisa la configuración antes de guardar</AlertTitle>
          <AlertDescription>
            <ul className="list-disc space-y-1 pl-5">
              {data.warnings.map(warning => <li key={warning}>{warning}</li>)}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
      <form {...form.formProps} className="space-y-5">
        <Panel title="Perfil de negocio" description="Sólo un perfil queda activo; los cambios se confirman al guardar.">
          <RadioGroup
            aria-label="Perfil de negocio"
            value={form.draft.profileId}
            onValueChange={profileId => form.update({ profileId })}
            className="grid gap-3 sm:grid-cols-2"
          >
            {data.profiles.map(profile => (
              <Label
                key={profile.id}
                htmlFor={`profile-${profile.id}`}
                className="flex cursor-pointer items-start gap-3 rounded-lg border border-[var(--line)] p-4 font-normal has-checked:border-[var(--pine)] has-checked:bg-[var(--mint)]/40"
              >
                <RadioGroupItem id={`profile-${profile.id}`} value={profile.id} className="mt-0.5" />
                <span>
                  <span className="block font-medium text-[var(--ink)]">{profile.name}</span>
                  <span className="mt-1 block text-xs leading-5 text-[var(--muted)]">{profile.description}</span>
                </span>
              </Label>
            ))}
          </RadioGroup>
        </Panel>
        <Panel title="Módulos" description="Heredar devuelve el control al perfil; el servidor devuelve el valor efectivo actualizado.">
          <div className="divide-y divide-[var(--line)]">
            {form.draft.features.map(feature => (
              <div key={feature.key} className="flex flex-col gap-4 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Label htmlFor={`feature-${feature.key}`} className="font-medium text-[var(--ink)]">{feature.label}</Label>
                    <StatusBadge label={feature.isOverride ? "Override manual" : "Heredado"} tone={feature.isOverride ? "info" : "neutral"} />
                  </div>
                  <p className="mt-1 text-xs leading-5 text-[var(--muted)]">{feature.description}</p>
                </div>
                <div className="flex items-center gap-3">
                  {feature.isOverride ? (
                    <Button type="button" variant="ghost" size="sm" onClick={() => updateFeature(feature.key, { isOverride: false })}>
                      Heredar del perfil
                    </Button>
                  ) : null}
                  <Switch
                    id={`feature-${feature.key}`}
                    checked={feature.enabled}
                    onCheckedChange={enabled => updateFeature(feature.key, { enabled, isOverride: true })}
                    aria-label={`${feature.enabled ? "Desactivar" : "Activar"} ${feature.label}`}
                  />
                </div>
              </div>
            ))}
          </div>
        </Panel>
        <SaveBar dirty={form.dirty} disabled={!form.isValid || data.warnings.length > 0} isSaving={form.pending} error={form.error} onReset={form.reset} />
      </form>
    </SectionShell>
  );
}
