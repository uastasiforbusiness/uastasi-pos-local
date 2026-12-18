import { AlertTriangle, BarChart3, Download } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import { EmptyState } from "../components/EmptyState";
import { controlClassName, FormField } from "../components/FormField";
import { SaveBar } from "../components/SaveBar";
import { Panel, SectionShell } from "../components/SectionShell";
import type { SectionState, SettingsMutation } from "../contracts";
import { useSectionForm } from "../hooks/useSectionForm";
import { useSettingsAction } from "../hooks/useSettingsAction";

export interface ReportThresholdsForm {
  laborTargetMin: number;
  laborTargetMax: number;
  lowStockDefault: number;
}

export interface ReportsSectionProps extends SectionState {
  data: {
    form: ReportThresholdsForm;
    warnings: string[];
    reports: Array<{ id: string; title: string; description: string; updatedLabel: string; metrics: Array<{ label: string; value: string }> }>;
  };
  onSave: SettingsMutation<ReportThresholdsForm>;
  onExport: (reportId: string) => void | Promise<void>;
}

export function ReportsSection({ data, onSave, onExport, isSaving, ...state }: ReportsSectionProps) {
  const form = useSectionForm(data.form, onSave, { successMessage: "Umbrales de reportes guardados.", externalPending: isSaving });
  const action = useSettingsAction();

  return (
    <SectionShell title="Reportes" description="Umbrales administrativos y consultas read-only. Los KPIs, incluida la utilidad aproximada, llegan calculados desde Reportes." {...state}>
      {data.warnings.length > 0 ? <Alert className="border-amber-200 bg-amber-50"><AlertTriangle aria-hidden="true" /><AlertTitle>Umbrales fuera del rango recomendado</AlertTitle><AlertDescription><ul className="list-disc pl-5">{data.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul></AlertDescription></Alert> : null}
      <Panel title="Umbrales" description="Fuera del rango laboral recomendado se advierte, pero el servidor decide si permite guardar.">
        <form {...form.formProps} className="space-y-5"><div className="grid gap-4 sm:grid-cols-3"><FormField id="labor-target-min" label="Objetivo laboral mínimo (%)" required error={form.fieldErrors.laborTargetMin}><Input id="labor-target-min" name="laborTargetMin" type="number" required min={0} max={100} step={1} value={form.draft.laborTargetMin} onChange={event => form.update({ laborTargetMin: event.target.valueAsNumber })} className={controlClassName} /></FormField><FormField id="labor-target-max" label="Objetivo laboral máximo (%)" required error={form.fieldErrors.laborTargetMax}><Input id="labor-target-max" name="laborTargetMax" type="number" required min={0} max={100} step={1} value={form.draft.laborTargetMax} onChange={event => form.update({ laborTargetMax: event.target.valueAsNumber })} className={controlClassName} /></FormField><FormField id="report-low-stock" label="Stock bajo por defecto" required error={form.fieldErrors.lowStockDefault}><Input id="report-low-stock" name="lowStockDefault" type="number" required min={0} step={1} value={form.draft.lowStockDefault} onChange={event => form.update({ lowStockDefault: event.target.valueAsNumber })} className={controlClassName} /></FormField></div><SaveBar dirty={form.dirty} disabled={!form.isValid} isSaving={form.pending} error={form.error} onReset={form.reset} /></form>
      </Panel>
      {action.error ? <p role="alert" className="text-sm text-[var(--accent-dark)]">{action.error}</p> : null}
      <div className="grid items-start gap-5 lg:grid-cols-2">
        {data.reports.length === 0 ? <div className="lg:col-span-2"><EmptyState icon={BarChart3} title="Sin reportes disponibles" description="El adaptador puede poblar tarjetas con métricas ya calculadas y etiquetadas por el servidor." /></div> : data.reports.map(report => <Panel key={report.id} title={report.title} description={`${report.description} · ${report.updatedLabel}`} actions={<Button type="button" variant="ghost" size="sm" disabled={action.hasPending} onClick={() => void action.execute(`report-${report.id}`, () => onExport(report.id), "Reporte CSV preparado.")}><Download /> CSV</Button>}><dl className="grid grid-cols-2 gap-3">{report.metrics.map(metric => <div key={metric.label} className="rounded-lg bg-[var(--paper)] p-3"><dt className="text-xs text-[var(--muted)]">{metric.label}</dt><dd className="mt-1 text-lg font-semibold text-[var(--ink)]">{metric.value}</dd></div>)}</dl></Panel>)}
      </div>
    </SectionShell>
  );
}
