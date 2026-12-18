import { Info, LogOut, ShieldOff } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { ConfirmAction } from "../components/ConfirmAction";
import { EmptyState } from "../components/EmptyState";
import { controlClassName, FormField } from "../components/FormField";
import { SaveBar } from "../components/SaveBar";
import { Panel, SectionShell } from "../components/SectionShell";
import type { CommandContext, SectionState, SettingsMutation } from "../contracts";
import { useSectionForm } from "../hooks/useSectionForm";

export interface SecurityForm {
  idleMinutes: Array<{ role: string; roleLabel: string; minutes: number }>;
  pinAttemptsPerSocket: number;
  pinAttemptsPerIp: number;
  rateWindowMinutes: number;
  nextAccountReviewDate: string;
}

export interface SecuritySessionRow {
  id: string;
  employeeId: string;
  employeeName: string;
  roleLabel: string;
  deviceLabel: string;
  lastSeenLabel: string;
  expiresLabel: string;
}

export interface SecuritySectionProps extends SectionState {
  data: {
    form: SecurityForm;
    sessionsPersistenceLabel: string;
    sessions: SecuritySessionRow[];
  };
  onSave: SettingsMutation<SecurityForm>;
  onRevokeSessions: (employeeId: string | undefined, context: CommandContext) => void | Promise<void>;
}

export function SecuritySection({ data, onSave, onRevokeSessions, isSaving, ...state }: SecuritySectionProps) {
  const form = useSectionForm(data.form, onSave, { successMessage: "Seguridad y sesiones guardadas.", externalPending: isSaving });

  function updateIdle(role: string, minutes: number) {
    form.update({ idleMinutes: form.draft.idleMinutes.map(item => item.role === role ? { ...item, minutes } : item) });
  }

  return (
    <SectionShell title="Sesiones y seguridad" description="Tiempos de inactividad, límites de PIN y sesiones activas. Los controles se envían al guard de Acceso; el fichaje no se cierra por inactividad." {...state}>
      <Alert className="border-[var(--line)] bg-white"><Info aria-hidden="true" /><AlertTitle>Sesiones persistentes</AlertTitle><AlertDescription>{data.sessionsPersistenceLabel} Restaurar un respaldo invalidará todas las sesiones.</AlertDescription></Alert>
      <Panel title="Sesiones activas" description="Solo se muestran metadatos; el servidor nunca expone tokens ni hashes." actions={<ConfirmAction trigger={<Button type="button" variant="outline" size="sm" className="border-[var(--line)] bg-white"><ShieldOff /> Revocar todas</Button>} title="Revocar todas las sesiones" description="Todas las estaciones deberán ingresar su PIN nuevamente. Los fichajes abiertos no se cierran." confirmLabel="Revocar sesiones" successMessage="Sesiones revocadas." onConfirm={context => onRevokeSessions(undefined, context)} />}>
        {data.sessions.length === 0 ? <EmptyState icon={LogOut} title="Sin sesiones activas" description="Las sesiones iniciadas por PIN aparecerán aquí con su última actividad." /> : <Table><TableHeader><TableRow><TableHead>Empleado</TableHead><TableHead>Rol</TableHead><TableHead>Dispositivo</TableHead><TableHead>Última actividad</TableHead><TableHead>Expira</TableHead><TableHead className="text-right">Acción</TableHead></TableRow></TableHeader><TableBody>{data.sessions.map(session => <TableRow key={session.id}><TableCell className="font-medium">{session.employeeName}</TableCell><TableCell>{session.roleLabel}</TableCell><TableCell>{session.deviceLabel}</TableCell><TableCell>{session.lastSeenLabel}</TableCell><TableCell>{session.expiresLabel}</TableCell><TableCell className="text-right"><ConfirmAction trigger={<Button type="button" variant="ghost" size="sm" className="text-[var(--accent-dark)]"><ShieldOff /> Revocar</Button>} title={`Revocar sesiones de ${session.employeeName}`} description="La estación de este empleado deberá ingresar su PIN nuevamente." confirmLabel="Revocar sesiones" successMessage="Sesiones del empleado revocadas." onConfirm={context => onRevokeSessions(session.employeeId, context)} /></TableCell></TableRow>)}</TableBody></Table>}
      </Panel>
      <form {...form.formProps} className="space-y-5">
        <Panel title="Inactividad por rol" description="Los límites nativos reflejan el máximo de 15 minutos; el schema compartido vuelve a validar en servidor.">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{form.draft.idleMinutes.map(item => <FormField key={item.role} id={`idle-${item.role}`} label={item.roleLabel} required><Input id={`idle-${item.role}`} name={`idle-${item.role}`} type="number" required min={5} max={15} step={1} value={item.minutes} onChange={event => updateIdle(item.role, event.target.valueAsNumber)} className={controlClassName} aria-describedby={`idle-${item.role}-hint`} /><p id={`idle-${item.role}-hint`} className="text-xs text-[var(--muted)]">Minutos (5–15). Las sesiones existentes conservan su valor anterior; las nuevas toman este.</p></FormField>)}</div>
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
