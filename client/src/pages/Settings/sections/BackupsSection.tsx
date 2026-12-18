import { DatabaseBackup, HardDriveDownload, RotateCcw, ShieldCheck } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { ConfirmAction } from "../components/ConfirmAction";
import { EmptyState } from "../components/EmptyState";
import { controlClassName, FormField } from "../components/FormField";
import { SaveBar } from "../components/SaveBar";
import { Panel, SectionShell } from "../components/SectionShell";
import { StatusBadge } from "../components/StatusBadge";
import type { CommandContext, SectionState, SettingsAction, SettingsMutation } from "../contracts";
import { useSectionForm } from "../hooks/useSectionForm";
import { useSettingsAction } from "../hooks/useSettingsAction";

export interface BackupSettingsForm {
  intervalMinutes: number;
  externalPath: string;
  onShiftClose: boolean;
  dailyExternal: boolean;
}

export interface BackupsSectionProps extends SectionState {
  data: {
    form: BackupSettingsForm;
    backups: Array<{ id: string; createdLabel: string; sizeLabel: string; verified: boolean; locationLabel: string }>;
  };
  onSave: SettingsMutation<BackupSettingsForm>;
  onCreateBackup: SettingsAction;
  onRestore: (id: string, context: CommandContext) => void | Promise<void>;
}

export function BackupsSection({ data, onSave, onCreateBackup, onRestore, isSaving, ...state }: BackupsSectionProps) {
  const form = useSectionForm(data.form, onSave, { successMessage: "Política de respaldos guardada.", externalPending: isSaving });
  const action = useSettingsAction();

  return (
    <SectionShell title="Respaldos" description="Política automática, respaldo manual y restauración atómica. El servidor es el único que accede a archivos." {...state} actions={<Button type="button" className="bg-[var(--pine)] text-white" disabled={action.hasPending} onClick={() => void action.execute("create", onCreateBackup, "Respaldo creado y verificado.")}><DatabaseBackup /> {action.isPending("create") ? "Respaldando…" : "Respaldar ahora"}</Button>}>
      <Alert className="border-amber-200 bg-amber-50"><ShieldCheck aria-hidden="true" /><AlertTitle>Restaurar invalida todas las sesiones</AlertTitle><AlertDescription>Después de una restauración exitosa, todas las estaciones deberán autenticarse de nuevo. Si falla, el servidor conserva el estado anterior.</AlertDescription></Alert>
      {action.error ? <p role="alert" className="text-sm text-[var(--accent-dark)]">{action.error}</p> : null}
      <Panel title="Respaldo automático" description="El intervalo no puede desactivarse; la ruta externa apunta a USB o segundo disco fuera de la instalación.">
        <form {...form.formProps} className="space-y-5"><div className="grid gap-4 sm:grid-cols-2"><FormField id="backup-interval" label="Intervalo (minutos)" required error={form.fieldErrors.intervalMinutes}><Input id="backup-interval" name="intervalMinutes" type="number" required min={1} step={1} value={form.draft.intervalMinutes} onChange={event => form.update({ intervalMinutes: event.target.valueAsNumber })} className={controlClassName} /></FormField><FormField id="backup-path" label="Destino externo" required error={form.fieldErrors.externalPath}><Input id="backup-path" name="externalPath" required autoComplete="off" value={form.draft.externalPath} onChange={event => form.update({ externalPath: event.target.value })} className={controlClassName} /></FormField></div><div className="grid gap-3 sm:grid-cols-2"><label className="flex items-center justify-between rounded-lg border border-[var(--line)] p-3 text-sm">Respaldar al cierre de turno<Switch checked={form.draft.onShiftClose} onCheckedChange={onShiftClose => form.update({ onShiftClose })} /></label><label className="flex items-center justify-between rounded-lg border border-[var(--line)] p-3 text-sm">Copia externa diaria<Switch checked={form.draft.dailyExternal} onCheckedChange={dailyExternal => form.update({ dailyExternal })} /></label></div><SaveBar dirty={form.dirty} disabled={!form.isValid} isSaving={form.pending} error={form.error} onReset={form.reset} /></form>
      </Panel>
      <Panel title="Historial de respaldos" description="Sólo se muestran archivos registrados por el servidor; verificar y restaurar son comandos administrativos.">
        {data.backups.length === 0 ? <EmptyState icon={HardDriveDownload} title="Sin respaldos" description="Ejecuta el primer respaldo manual o espera la siguiente ejecución automática." /> : <Table><TableHeader><TableRow><TableHead>Fecha</TableHead><TableHead>Tamaño</TableHead><TableHead>Ubicación</TableHead><TableHead>Verificación</TableHead><TableHead className="text-right">Acción</TableHead></TableRow></TableHeader><TableBody>{data.backups.map(backup => <TableRow key={backup.id}><TableCell className="font-medium">{backup.createdLabel}</TableCell><TableCell>{backup.sizeLabel}</TableCell><TableCell>{backup.locationLabel}</TableCell><TableCell><StatusBadge label={backup.verified ? "Verificado" : "Sin verificar"} tone={backup.verified ? "success" : "warning"} /></TableCell><TableCell className="text-right"><ConfirmAction trigger={<Button type="button" variant="outline" size="sm" className="border-[var(--line)] bg-white"><RotateCcw /> Restaurar</Button>} title="Restaurar este respaldo" description={`Se reemplazará el estado actual con el respaldo ${backup.createdLabel}. Todas las sesiones se invalidarán.`} confirmLabel="Restaurar y cerrar sesiones" successMessage="Respaldo restaurado; las sesiones fueron invalidadas." requireText="RESTAURAR" onConfirm={context => onRestore(backup.id, context)} /></TableCell></TableRow>)}</TableBody></Table>}
      </Panel>
    </SectionShell>
  );
}
