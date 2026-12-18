import { useState, type FormEvent } from "react";
import { Download, FileClock, Filter, ShieldAlert } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { EmptyState } from "../components/EmptyState";
import { controlClassName, FormField } from "../components/FormField";
import { SaveBar } from "../components/SaveBar";
import { Panel, SectionShell } from "../components/SectionShell";
import { StatusBadge, type StatusTone } from "../components/StatusBadge";
import type { SectionState, SettingsMutation } from "../contracts";
import { useSectionForm } from "../hooks/useSectionForm";
import { useSettingsAction } from "../hooks/useSettingsAction";

export interface AuditFilters {
  actorId: string;
  module: string;
  action: string;
  from: string;
  to: string;
}

export interface AuditSectionProps extends SectionState {
  data: {
    filters: AuditFilters;
    retention: { retentionDays: number };
    actors: Array<{ id: string; name: string }>;
    modules: string[];
    actions: string[];
    entries: Array<{ id: string; createdLabel: string; actorName: string; module: string; action: string; entity: string; detail: string; previousValue: string; newValue: string }>;
    fraudAlerts: Array<{ id: string; title: string; description: string; severityLabel: string; tone: StatusTone }>;
  };
  onFiltersChange: (filters: AuditFilters) => void;
  onExport: (filters: AuditFilters) => void | Promise<void>;
  onSaveRetention: SettingsMutation<{ retentionDays: number }>;
}

export function AuditSection({ data, onFiltersChange, onExport, onSaveRetention, isSaving, ...state }: AuditSectionProps) {
  const [filters, setFilters] = useState(data.filters);
  const retentionForm = useSectionForm(data.retention, onSaveRetention, { successMessage: "Retención de auditoría guardada.", externalPending: isSaving });
  const action = useSettingsAction();

  function applyFilters(event: FormEvent) {
    event.preventDefault();
    onFiltersChange(filters);
  }

  return (
    <SectionShell title="Auditoría" description="Consulta append-only con valores redactados por el servidor. Ninguna entrada se edita o elimina desde esta vista." {...state} actions={<Button type="button" variant="outline" className="border-[var(--line)] bg-white" disabled={action.hasPending} onClick={() => void action.execute("export", () => onExport(filters), "Exportación CSV preparada.")}><Download /> Exportar CSV</Button>}>
      {data.fraudAlerts.length > 0 ? <Panel title="Señales de fraude" description="Alertas generadas y priorizadas por Auditoría."><div className="grid gap-3 md:grid-cols-2">{data.fraudAlerts.map(alert => <Alert key={alert.id} className="border-[var(--line)] bg-[var(--paper)]"><ShieldAlert aria-hidden="true" /><AlertTitle className="flex items-center gap-2">{alert.title}<StatusBadge label={alert.severityLabel} tone={alert.tone} /></AlertTitle><AlertDescription>{alert.description}</AlertDescription></Alert>)}</div></Panel> : null}
      <Panel title="Filtros" description="La consulta se ejecuta al aplicar; no se almacena una copia operativa en el cliente.">
        <form onSubmit={applyFilters} className="grid items-end gap-4 sm:grid-cols-2 lg:grid-cols-5"><FormField id="audit-actor" label="Actor"><Select value={filters.actorId || "all"} onValueChange={value => setFilters(current => ({ ...current, actorId: value === "all" ? "" : value }))}><SelectTrigger id="audit-actor" className={`${controlClassName} w-full`}><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">Todos</SelectItem>{data.actors.map(actor => <SelectItem key={actor.id} value={actor.id}>{actor.name}</SelectItem>)}</SelectContent></Select></FormField><FormField id="audit-module" label="Módulo"><Select value={filters.module || "all"} onValueChange={value => setFilters(current => ({ ...current, module: value === "all" ? "" : value }))}><SelectTrigger id="audit-module" className={`${controlClassName} w-full`}><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">Todos</SelectItem>{data.modules.map(module => <SelectItem key={module} value={module}>{module}</SelectItem>)}</SelectContent></Select></FormField><FormField id="audit-action" label="Acción"><Select value={filters.action || "all"} onValueChange={value => setFilters(current => ({ ...current, action: value === "all" ? "" : value }))}><SelectTrigger id="audit-action" className={`${controlClassName} w-full`}><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">Todas</SelectItem>{data.actions.map(item => <SelectItem key={item} value={item}>{item}</SelectItem>)}</SelectContent></Select></FormField><FormField id="audit-from" label="Desde"><Input id="audit-from" type="date" value={filters.from} onChange={event => setFilters(current => ({ ...current, from: event.target.value }))} className={controlClassName} /></FormField><FormField id="audit-to" label="Hasta"><Input id="audit-to" type="date" value={filters.to} onChange={event => setFilters(current => ({ ...current, to: event.target.value }))} className={controlClassName} /></FormField><Button type="submit" className="bg-[var(--pine)] text-white lg:col-span-5 lg:justify-self-end"><Filter /> Aplicar filtros</Button></form>
      </Panel>
      <Panel title="Retención" description="El mínimo de 365 días se refleja en el control y se vuelve a exigir con Zod en servidor.">
        <form {...retentionForm.formProps} className="space-y-5"><FormField id="retention-days" label="Días de retención" required error={retentionForm.fieldErrors.retentionDays}><Input id="retention-days" name="retentionDays" type="number" required min={365} step={1} value={retentionForm.draft.retentionDays} onChange={event => retentionForm.update({ retentionDays: event.target.valueAsNumber })} className={`${controlClassName} max-w-xs`} /></FormField><SaveBar dirty={retentionForm.dirty} disabled={!retentionForm.isValid} isSaving={retentionForm.pending} error={retentionForm.error} onReset={retentionForm.reset} /></form>
      </Panel>
      <Panel title="Entradas" description="previous_value y new_value llegan ya redactados; no se solicitan PINs, hashes ni tokens.">
        {data.entries.length === 0 ? <EmptyState icon={FileClock} title="Sin entradas para estos filtros" description="Amplía el rango o cambia los filtros para consultar otras acciones." /> : <Table><TableHeader><TableRow><TableHead>Fecha</TableHead><TableHead>Actor</TableHead><TableHead>Módulo / acción</TableHead><TableHead>Detalle</TableHead><TableHead>Valores redactados</TableHead></TableRow></TableHeader><TableBody>{data.entries.map(entry => <TableRow key={entry.id}><TableCell>{entry.createdLabel}</TableCell><TableCell>{entry.actorName}</TableCell><TableCell><p>{entry.module}</p><p className="text-xs text-[var(--muted)]">{entry.action} · {entry.entity}</p></TableCell><TableCell>{entry.detail}</TableCell><TableCell><p className="max-w-xs truncate text-xs" title={entry.previousValue}>Antes: {entry.previousValue || "—"}</p><p className="max-w-xs truncate text-xs" title={entry.newValue}>Después: {entry.newValue || "—"}</p></TableCell></TableRow>)}</TableBody></Table>}
      </Panel>
    </SectionShell>
  );
}
