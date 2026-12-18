import { History, Plus, Trash2, WalletCards } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { ConfirmAction } from "../components/ConfirmAction";
import { EmptyState } from "../components/EmptyState";
import { controlClassName, FormField } from "../components/FormField";
import { SaveBar } from "../components/SaveBar";
import { Panel, SectionShell } from "../components/SectionShell";
import { StatusBadge, type StatusTone } from "../components/StatusBadge";
import type { CommandContext, SectionState, SettingsMutation } from "../contracts";
import { useSectionForm } from "../hooks/useSectionForm";
const newReason = { label: "", direction: "out" };

export interface CashSettingsForm {
  minimumOpeningCents: number;
  cashRoundingCents: number;
}

export interface CashSectionProps extends SectionState {
  data: {
    form: CashSettingsForm;
    roundingOptions: Array<{ cents: number; label: string }>;
    movementReasons: Array<{ id: string; label: string; direction: string; active: boolean }>;
    shifts: Array<{ id: string; folio: string; openedLabel: string; closedLabel: string; differenceLabel: string; statusLabel: string; statusTone: StatusTone }>;
  };
  onSave: SettingsMutation<CashSettingsForm>;
  onAddMovementReason: SettingsMutation<{ label: string; direction: string }>;
  onDeactivateMovementReason: (id: string, context: CommandContext) => void | Promise<void>;
}

export function CashSection({ data, onSave, onAddMovementReason, onDeactivateMovementReason, isSaving, ...state }: CashSectionProps) {
  const form = useSectionForm(data.form, onSave, { successMessage: "Reglas de caja guardadas.", externalPending: isSaving });
  const reasonForm = useSectionForm(newReason, onAddMovementReason, { successMessage: "Motivo agregado.", externalPending: isSaving });

  return (
    <SectionShell title="Caja y turnos" description="Reglas globales de apertura, motivos y redondeo. Los cortes son consulta y nunca representan cierre fiscal." {...state}>
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Panel title="Reglas de efectivo" description="Los importes se capturan como centavos enteros.">
          <form {...form.formProps} className="space-y-5"><FormField id="cash-minimum" label="Fondo mínimo de apertura (centavos)" required><Input id="cash-minimum" name="minimumOpeningCents" type="number" required min={0} step={1} value={form.draft.minimumOpeningCents} onChange={event => form.update({ minimumOpeningCents: event.target.valueAsNumber })} className={controlClassName} /></FormField><FormField id="cash-rounding" label="Redondeo de efectivo"><Select value={String(form.draft.cashRoundingCents)} onValueChange={value => form.update({ cashRoundingCents: Number(value) })}><SelectTrigger id="cash-rounding" className={`${controlClassName} w-full`}><SelectValue /></SelectTrigger><SelectContent>{data.roundingOptions.map(option => <SelectItem key={option.cents} value={String(option.cents)}>{option.label}</SelectItem>)}</SelectContent></Select></FormField><SaveBar dirty={form.dirty} disabled={!form.isValid} isSaving={form.pending} error={form.error} onReset={form.reset} /></form>
        </Panel>
        <Panel title="Nuevo motivo de movimiento" description="Entradas y salidas siempre requieren un motivo.">
          <form {...reasonForm.formProps} className="space-y-5"><div className="grid gap-4 sm:grid-cols-2"><FormField id="reason-label" label="Motivo" required><Input id="reason-label" name="label" required maxLength={120} value={reasonForm.draft.label} onChange={event => reasonForm.update({ label: event.target.value })} className={controlClassName} /></FormField><FormField id="reason-direction" label="Dirección"><Select value={reasonForm.draft.direction} onValueChange={direction => reasonForm.update({ direction })}><SelectTrigger id="reason-direction" className={`${controlClassName} w-full`}><SelectValue /></SelectTrigger><SelectContent><SelectItem value="in">Entrada</SelectItem><SelectItem value="out">Salida</SelectItem></SelectContent></Select></FormField></div><SaveBar dirty={reasonForm.dirty} disabled={!reasonForm.isValid} isSaving={reasonForm.pending} error={reasonForm.error} onReset={reasonForm.reset} /></form>
        </Panel>
      </div>
      <Panel title="Catálogo de motivos">{data.movementReasons.length === 0 ? <EmptyState icon={Plus} title="Sin motivos configurados" description="Agrega motivos para entradas y salidas de efectivo." /> : <div className="space-y-2">{data.movementReasons.map(reason => <div key={reason.id} className="flex items-center gap-3 rounded-lg border border-[var(--line)] p-3"><div className="flex-1"><p className="text-sm font-medium">{reason.label}</p><p className="text-xs text-[var(--muted)]">{reason.direction === "in" ? "Entrada" : "Salida"}</p></div><StatusBadge label={reason.active ? "Activo" : "Inactivo"} tone={reason.active ? "success" : "neutral"} />{reason.active ? <ConfirmAction trigger={<Button type="button" size="sm" variant="ghost" className="text-[var(--accent-dark)]"><Trash2 /> Desactivar</Button>} title="Desactivar motivo" description="Los movimientos históricos conservan su motivo; no se permitirá usarlo en nuevos movimientos." confirmLabel="Desactivar" successMessage="Motivo desactivado." onConfirm={context => onDeactivateMovementReason(reason.id, context)} /> : null}</div>)}</div>}</Panel>
      <Panel title="Historial de cortes" description="Consulta read-only proporcionada por Caja.">
        {data.shifts.length === 0 ? <EmptyState icon={History} title="Sin cortes" description="Los turnos cerrados aparecerán aquí con sus diferencias explicadas por el servidor." /> : <Table><TableHeader><TableRow><TableHead>Folio</TableHead><TableHead>Apertura</TableHead><TableHead>Cierre</TableHead><TableHead>Diferencia</TableHead><TableHead>Estado</TableHead></TableRow></TableHeader><TableBody>{data.shifts.map(shift => <TableRow key={shift.id}><TableCell className="font-medium">{shift.folio}</TableCell><TableCell>{shift.openedLabel}</TableCell><TableCell>{shift.closedLabel}</TableCell><TableCell>{shift.differenceLabel}</TableCell><TableCell><StatusBadge label={shift.statusLabel} tone={shift.statusTone} /></TableCell></TableRow>)}</TableBody></Table>}
      </Panel>
    </SectionShell>
  );
}
