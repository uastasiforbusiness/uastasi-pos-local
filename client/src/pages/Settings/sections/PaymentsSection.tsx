import { useState } from "react";
import { CircleAlert, CreditCard, Vault } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

import { ConfirmAction } from "../components/ConfirmAction";
import { EmptyState } from "../components/EmptyState";
import { controlClassName } from "../components/FormField";
import { SaveBar } from "../components/SaveBar";
import { Panel, SectionShell } from "../components/SectionShell";
import type { SectionState, SettingsAction, SettingsMutation } from "../contracts";
import { useSectionForm } from "../hooks/useSectionForm";

export interface PaymentMethodSetting {
  id: string;
  label: string;
  active: boolean;
  opensDrawer: boolean;
  requiresChange: boolean;
}

export interface PaymentsForm {
  methods: PaymentMethodSetting[];
}

export interface PaymentsSectionProps extends SectionState {
  data: {
    form: PaymentsForm;
    cashierPrinterConfigured: boolean;
  };
  onSave: SettingsMutation<PaymentsForm>;
  onOpenDrawer: (reason: string, context: Parameters<SettingsAction>[0]) => void | Promise<void>;
}

export function PaymentsSection({ data, onSave, onOpenDrawer, isSaving, ...state }: PaymentsSectionProps) {
  const [reason, setReason] = useState("");
  const form = useSectionForm(data.form, onSave, { successMessage: "Métodos de pago guardados.", externalPending: isSaving });

  function updateMethod(id: string, patch: Partial<PaymentMethodSetting>) {
    form.update({ methods: form.draft.methods.map(method => method.id === id ? { ...method, ...patch } : method) });
  }

  return (
    <SectionShell title="Pagos" description="Métodos disponibles y comportamiento del cajón. La validez de pagos mixtos y sus importes se valida en Ventas." {...state}>
      <Alert className="border-[var(--line)] bg-white"><CircleAlert aria-hidden="true" /><AlertTitle>Sin datos bancarios</AlertTitle><AlertDescription>Esta configuración no solicita ni almacena datos de tarjetas ni terminales bancarias.</AlertDescription></Alert>
      <form {...form.formProps} className="space-y-5">
        <Panel title="Métodos de pago" description="El servidor garantiza la disponibilidad de mixto cuando corresponda.">
          {form.draft.methods.length === 0 ? (
            <EmptyState
              icon={CreditCard}
              title="Sin métodos de pago"
              description="El servidor no tiene métodos de pago registrados en esta instalación; no hay nada que activar aquí."
            />
          ) : (
            <div className="space-y-3">{form.draft.methods.map(method => <div key={method.id} className="rounded-lg border border-[var(--line)] p-4"><div className="flex items-center justify-between gap-4"><Label htmlFor={`payment-${method.id}`} className="text-sm font-medium">{method.label}</Label><Switch id={`payment-${method.id}`} checked={method.active} onCheckedChange={active => updateMethod(method.id, { active })} /></div><div className="mt-4 grid gap-3 sm:grid-cols-2"><label className="flex items-center justify-between gap-3 text-xs text-[var(--muted)]">Abre cajón<Switch checked={method.opensDrawer} onCheckedChange={opensDrawer => updateMethod(method.id, { opensDrawer })} aria-label={`${method.label} abre cajón`} /></label><label className="flex items-center justify-between gap-3 text-xs text-[var(--muted)]">Requiere cambio<Switch checked={method.requiresChange} onCheckedChange={requiresChange => updateMethod(method.id, { requiresChange })} aria-label={`${method.label} requiere cambio`} /></label></div></div>)}</div>
          )}
        </Panel>
        <SaveBar dirty={form.dirty} disabled={!form.isValid} isSaving={form.pending} error={form.error} onReset={form.reset} />
      </form>
      <Panel title="Apertura manual del cajón" description={data.cashierPrinterConfigured ? "Requiere motivo; el pulso ESC/POS lo ejecuta el servidor de impresión." : "No hay impresora de caja configurada; el servidor rechazará la acción."}>
        <div className="grid items-end gap-3 sm:grid-cols-[1fr_auto]"><div className="space-y-2"><Label htmlFor="drawer-reason">Motivo</Label><Textarea id="drawer-reason" rows={2} value={reason} onChange={event => setReason(event.target.value)} className={controlClassName} disabled={!data.cashierPrinterConfigured} /></div><ConfirmAction trigger={<Button type="button" variant="outline" className="border-[var(--line)] bg-white" disabled={!data.cashierPrinterConfigured || reason.trim().length === 0}><Vault /> Abrir cajón</Button>} title="Abrir el cajón de dinero" description="La apertura quedará asociada al actor y al motivo capturado en auditoría." confirmLabel="Abrir y auditar" successMessage="Solicitud de apertura enviada." destructive={false} onConfirm={context => onOpenDrawer(reason, context)} /></div>
      </Panel>
    </SectionShell>
  );
}
