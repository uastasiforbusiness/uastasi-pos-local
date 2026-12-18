import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

import { controlClassName, FormField } from "../components/FormField";
import { SaveBar } from "../components/SaveBar";
import { Panel, SectionShell } from "../components/SectionShell";
import type { SectionState, SettingsMutation } from "../contracts";
import { useSectionForm } from "../hooks/useSectionForm";

export interface BusinessForm {
  name: string;
  rfc: string;
  address: string;
  phone: string;
  currency: string;
  ivaRatePct: number;
  rounding: string;
  ticketLegend: string;
}

export interface BusinessSectionProps extends SectionState {
  data: BusinessForm;
  onSave: SettingsMutation<BusinessForm>;
}

export function BusinessSection({ data, onSave, isSaving, ...state }: BusinessSectionProps) {
  const form = useSectionForm(data, onSave, {
    successMessage: "Datos del negocio guardados.",
    externalPending: isSaving,
  });
  const { draft } = form;

  return (
    <SectionShell
      title="Negocio"
      description="Identidad que se presenta en tickets, reportes y respaldos. Los importes históricos no se recalculan al editar esta información."
      {...state}
    >
      <form {...form.formProps} className="space-y-5">
      <Panel title="Datos generales" description="Los campos marcados con * son obligatorios.">
        <>
          <div className="grid gap-4 md:grid-cols-2">
            <FormField id="business-name" label="Nombre del negocio" required error={form.fieldErrors.name}>
              <Input
                id="business-name"
                name="name"
                required
                maxLength={120}
                autoComplete="organization"
                value={draft.name}
                onChange={event => form.update({ name: event.target.value })}
                aria-invalid={Boolean(form.fieldErrors.name)}
                aria-describedby="business-name-error"
                className={controlClassName}
              />
            </FormField>
            <FormField id="business-rfc" label="RFC" description="Opcional; la validación fiscal se resuelve en servidor." error={form.fieldErrors.rfc}>
              <Input
                id="business-rfc"
                name="rfc"
                maxLength={13}
                autoComplete="off"
                value={draft.rfc}
                onChange={event => form.update({ rfc: event.target.value })}
                aria-invalid={Boolean(form.fieldErrors.rfc)}
                aria-describedby="business-rfc-error"
                className={controlClassName}
              />
            </FormField>
            <FormField id="business-phone" label="Teléfono" error={form.fieldErrors.phone}>
              <Input
                id="business-phone"
                name="phone"
                type="tel"
                maxLength={20}
                autoComplete="tel"
                value={draft.phone}
                onChange={event => form.update({ phone: event.target.value })}
                aria-invalid={Boolean(form.fieldErrors.phone)}
                aria-describedby="business-phone-error"
                className={controlClassName}
              />
            </FormField>
            <FormField id="business-currency" label="Moneda" description="Fija durante el piloto.">
              <Input id="business-currency" value={draft.currency} readOnly aria-readonly="true" className={`${controlClassName} bg-[var(--canvas)]`} />
            </FormField>
            <FormField id="business-address" label="Dirección" className="md:col-span-2" error={form.fieldErrors.address}>
              <Textarea
                id="business-address"
                name="address"
                maxLength={300}
                rows={3}
                value={draft.address}
                onChange={event => form.update({ address: event.target.value })}
                aria-invalid={Boolean(form.fieldErrors.address)}
                aria-describedby="business-address-error"
                className={controlClassName}
              />
            </FormField>
          </div>
        </>
      </Panel>
      <Panel title="Impuestos y ticket" description="La tasa capturada se envía como puntos porcentuales enteros; ningún cálculo ocurre en esta vista.">
        <>
          <div className="grid gap-4 md:grid-cols-2">
            <FormField id="business-tax" label="IVA (%)" required error={form.fieldErrors.ivaRatePct}>
              <Input
                id="business-tax"
                name="ivaRatePct"
                type="number"
                required
                min={0}
                max={100}
                step={1}
                value={draft.ivaRatePct}
                onChange={event => form.update({ ivaRatePct: event.target.valueAsNumber })}
                aria-invalid={Boolean(form.fieldErrors.ivaRatePct)}
                aria-describedby="business-tax-error"
                className={controlClassName}
              />
            </FormField>
            <FormField id="business-rounding" label="Redondeo" description="Definido por el módulo compartido de dinero.">
              <Input id="business-rounding" value={draft.rounding} readOnly aria-readonly="true" className={`${controlClassName} bg-[var(--canvas)]`} />
            </FormField>
            <FormField id="business-legend" label="Leyenda del ticket" required className="md:col-span-2" error={form.fieldErrors.ticketLegend}>
              <Input
                id="business-legend"
                name="ticketLegend"
                required
                maxLength={120}
                value={draft.ticketLegend}
                onChange={event => form.update({ ticketLegend: event.target.value })}
                aria-invalid={Boolean(form.fieldErrors.ticketLegend)}
                aria-describedby="business-legend-error"
                className={controlClassName}
              />
            </FormField>
          </div>
        </>
      </Panel>
      <>
        <SaveBar dirty={form.dirty} disabled={!form.isValid} isSaving={form.pending} error={form.error} onReset={form.reset} />
      </>
      </form>
    </SectionShell>
  );
}
