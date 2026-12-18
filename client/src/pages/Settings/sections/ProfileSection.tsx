import { useEffect, useState } from "react";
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
  /** Default del perfil según el servidor; usado al volver a heredar. */
  defaultEnabled: boolean;
}

export interface ProfileForm {
  profileId: string;
  features: FeatureSetting[];
}

export interface ProfileCoherence {
  valid: boolean;
  status: "coherente" | "incoherente";
  errors: string[];
}

export interface ProfileSectionProps extends SectionState {
  data: {
    form: ProfileForm;
    profiles: ProfileOption[];
    warnings: string[];
    coherence: ProfileCoherence;
    featuresByProfile?: Record<string, FeatureSetting[]>;
  };
  onSave: SettingsMutation<ProfileForm>;
  /** Valida el borrador en servidor sin escribir (coherencia antes de guardar). */
  onValidate?: (form: ProfileForm) => Promise<ProfileCoherence>;
}

export function ProfileSection({ data, onSave, onValidate, isSaving, ...state }: ProfileSectionProps) {
  const [validation, setValidation] = useState<ProfileCoherence | null>(null);
  const [validating, setValidating] = useState(false);

  async function guardedSave(draft: ProfileForm, context: { commandId: string }) {
    if (onValidate) {
      const result = await onValidate(draft);
      setValidation(result);
      if (!result.valid) throw new Error(result.errors.join(" "));
    }
    await onSave(draft, context);
  }

  const form = useSectionForm(data.form, guardedSave, {
    successMessage: "Perfil y módulos guardados.",
    externalPending: isSaving,
  });

  useEffect(() => {
    if (!onValidate) {
      setValidation(null);
      setValidating(false);
      return;
    }
    let cancelled = false;
    setValidating(true);
    const timer = setTimeout(() => {
      onValidate(form.draft)
        .then(result => {
          if (cancelled) return;
          setValidation(result);
          setValidating(false);
        })
        .catch(error => {
          if (cancelled) return;
          setValidation({
            valid: false,
            status: "incoherente",
            errors: [error instanceof Error ? error.message : "No se pudo validar la coherencia."],
          });
          setValidating(false);
        });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [form.draft, onValidate]);

  function updateFeature(key: string, patch: Partial<FeatureSetting>) {
    form.update({
      features: form.draft.features.map(feature =>
        feature.key === key ? { ...feature, ...patch } : feature,
      ),
    });
  }

  function selectProfile(profileId: string) {
    const features = data.featuresByProfile?.[profileId];
    form.update(features ? { profileId, features: features.map(feature => ({ ...feature })) } : { profileId });
  }

  const effectiveCoherence = validation ?? data.coherence;
  const errors = Array.from(new Set([
    ...data.warnings,
    ...(effectiveCoherence.valid ? [] : effectiveCoherence.errors),
  ]));
  const coherenceLabel = validating
    ? "Validando…"
    : effectiveCoherence.valid
      ? "Coherente"
      : "Incoherente";

  return (
    <SectionShell
      title="Perfil y módulos activos"
      description="Selecciona el perfil y administra overrides explícitos. Las compatibilidades y comandas pendientes se validan en servidor antes de guardar."
      {...state}
      actions={
        <StatusBadge
          label={coherenceLabel}
          tone={validating ? "neutral" : effectiveCoherence.valid ? "success" : "danger"}
        />
      }
    >
      {errors.length > 0 ? (
        <Alert variant="destructive" className="border-[var(--rose)] bg-white">
          <AlertTriangle aria-hidden="true" />
          <AlertTitle>Configuración incoherente: no se puede guardar</AlertTitle>
          <AlertDescription>
            <ul className="list-disc space-y-1 pl-5">
              {errors.map(error => <li key={error}>{error}</li>)}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
      <form {...form.formProps} className="space-y-5">
        <Panel title="Perfil de negocio" description="Sólo un perfil queda activo; los cambios se confirman al guardar.">
          <RadioGroup
            aria-label="Perfil de negocio"
            value={form.draft.profileId}
            onValueChange={selectProfile}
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
        <Panel
          title="Módulos"
          description="Heredar devuelve el control al perfil; el servidor recalcula el valor efectivo y bloquea combinaciones incoherentes."
          actions={
            <StatusBadge
              label={coherenceLabel}
              tone={validating ? "neutral" : effectiveCoherence.valid ? "success" : "danger"}
            />
          }
        >
          <div className="divide-y divide-[var(--line)]">
            {form.draft.features.map(feature => (
              <div key={feature.key} className="flex flex-col gap-4 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Label htmlFor={`feature-${feature.key}`} className="font-medium text-[var(--ink)]">{feature.label}</Label>
                    <StatusBadge
                      label={feature.isOverride ? "Override" : "Heredado"}
                      tone={feature.isOverride ? "info" : "neutral"}
                    />
                  </div>
                  <p className="mt-1 text-xs leading-5 text-[var(--muted)]">{feature.description}</p>
                </div>
                <div className="flex items-center gap-3">
                  {feature.isOverride ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        updateFeature(feature.key, {
                          enabled: feature.defaultEnabled ?? feature.enabled,
                          isOverride: false,
                        })
                      }
                    >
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
        <SaveBar
          dirty={form.dirty}
          disabled={!form.isValid || errors.length > 0 || validating}
          isSaving={form.pending}
          error={form.error}
          onReset={form.reset}
        />
      </form>
    </SectionShell>
  );
}
