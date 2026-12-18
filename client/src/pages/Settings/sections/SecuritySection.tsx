import { Info } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";

import { controlClassName, FormField } from "../components/FormField";
import { SaveBar } from "../components/SaveBar";
import { Panel, SectionShell } from "../components/SectionShell";
import type { SectionState, SettingsMutation } from "../contracts";
import { useSectionForm } from "../hooks/useSectionForm";

export interface SecurityForm {
  idleMinutes: Array<{ role: string; roleLabel: string; minutes: number }>;
  pinAttemptsPerSocket: number;
  pinAttemptsPerIp: number;
  rateWindowMinutes: number;
  nextAccountReviewDate: string;
}

export interface SecuritySectionProps extends SectionState {
  data: {
    form: SecurityForm;
    sessionsPersistenceLabel: string;
  };
  onSave: SettingsMutation<SecurityForm>;
}

export function SecuritySection({ data, onSave, isSaving, ...state }: SecuritySectionProps) {
  const form = useSectionForm(data.form, onSave, { successMessage: "Seguridad y sesiones guardadas.", externalPending: isSaving });

  function updateIdle(role: string, minutes: number) {
    form.update({ idleMinutes: form.draft.idleMinutes.map(item => item.role === role ? { ...item, minutes } : item) });
  }

  return (
    <SectionShell title="Sesiones y seguridad" description="Tiempos de inactividad y límites de PIN. Los controles se envían al guard de Acceso; el fichaje no se cierra por inactividad." {...state}>
      <Alert className="border-[var(--line)] bg-white"><Info aria-hidden="true" /><AlertTitle>Sesiones persistentes</AlertTitle><AlertDescription>{data.sessionsPersistenceLabel} Restaurar un respaldo invalidará todas las sesiones.</AlertDescription></Alert>
      <form {...form.formProps} className="space-y-5">
        <Panel title="Inactividad por rol" description="Los límites nativos reflejan el máximo de 15 minutos; el schema compartido vuelve a validar en servidor.">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{form.draft.idleMinutes.map(item => <FormField key={item.role} id={`idle-${item.role}`} label={item.roleLabel} required><Input id={`idle-${item.role}`} name={`idle-${item.role}`} type="number" required min={1} max={15} step={1} value={item.minutes} onChange={event => updateIdle(item.role, event.target.valueAsNumber)} className={controlClassName} aria-describedby={`idle-${item.role}-hint`} /><p id={`idle-${item.role}-hint`} className="text-xs text-[var(--muted)]">Minutos; caja admite 5–15 según política del servidor.</p></FormField>)}</div>
        </Panel>
        <Panel title="Rate limit de PIN" description="No puede desactivarse desde la interfaz.">
          <div className="grid gap-4 sm:grid-cols-3"><FormField id="pin-socket" label="Intentos por socket" required><Input id="pin-socket" name="pinAttemptsPerSocket" type="number" required min={1} step={1} value={form.draft.pinAttemptsPerSocket} onChange={event => form.update({ pinAttemptsPerSocket: event.target.valueAsNumber })} className={controlClassName} /></FormField><FormField id="pin-ip" label="Intentos por IP" required><Input id="pin-ip" name="pinAttemptsPerIp" type="number" required min={1} step={1} value={form.draft.pinAttemptsPerIp} onChange={event => form.update({ pinAttemptsPerIp: event.target.valueAsNumber })} className={controlClassName} /></FormField><FormField id="pin-window" label="Ventana (minutos)" required><Input id="pin-window" name="rateWindowMinutes" type="number" required min={1} step={1} value={form.draft.rateWindowMinutes} onChange={event => form.update({ rateWindowMinutes: event.target.valueAsNumber })} className={controlClassName} /></FormField></div>
        </Panel>
        <Panel title="Revisión de cuentas" description="Fecha recordatorio; la política recomienda revisiones semestrales."><FormField id="account-review" label="Próxima revisión"><Input id="account-review" name="nextAccountReviewDate" type="date" value={form.draft.nextAccountReviewDate} onChange={event => form.update({ nextAccountReviewDate: event.target.value })} className={`${controlClassName} max-w-xs`} /></FormField></Panel>
        <SaveBar dirty={form.dirty} disabled={!form.isValid} isSaving={form.pending} error={form.error} onReset={form.reset} />
      </form>
    </SectionShell>
  );
}
