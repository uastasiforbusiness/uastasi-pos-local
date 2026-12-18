import { useState } from "react";
import { Bike, MapPinned, Pencil, Plus, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { ConfirmAction } from "../components/ConfirmAction";
import { EmptyState } from "../components/EmptyState";
import { controlClassName, FormField } from "../components/FormField";
import { SaveBar } from "../components/SaveBar";
import { Panel, SectionShell } from "../components/SectionShell";
import { StatusBadge } from "../components/StatusBadge";
import type { CommandContext, SectionState, SettingsMutation } from "../contracts";
import { useSectionForm } from "../hooks/useSectionForm";

export interface DeliveryZoneForm {
  id?: string;
  name: string;
  feeCents: number;
  promisedMinutes: number;
}

export interface DeliveryZoneRow extends DeliveryZoneForm {
  active: boolean;
  feeLabel: string;
}

export interface DeliverySectionProps extends SectionState {
  data: {
    zones: DeliveryZoneRow[];
    couriers: Array<{ id: string; name: string; active: boolean }>;
  };
  onSaveZone: SettingsMutation<DeliveryZoneForm>;
  onDeactivateZone: (id: string, context: CommandContext) => void | Promise<void>;
}

const newZone: DeliveryZoneForm = { name: "", feeCents: 0, promisedMinutes: 30 };

export function DeliverySection({ data, onSaveZone, onDeactivateZone, isSaving, ...state }: DeliverySectionProps) {
  const [zone, setZone] = useState<DeliveryZoneForm>(newZone);
  const form = useSectionForm(zone, onSaveZone, { successMessage: "Zona de delivery guardada.", externalPending: isSaving });

  return (
    <SectionShell title="Delivery" description="Zonas, tarifas enteras en centavos y tiempos prometidos. La asignación de pedidos permanece en la vista operativa." {...state}>
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-5">
          <Panel title={zone.id ? "Editar zona" : "Nueva zona"} actions={zone.id ? <Button type="button" variant="ghost" size="sm" onClick={() => setZone(newZone)}><Plus /> Nueva</Button> : undefined}>
            <form {...form.formProps} className="space-y-5"><div className="grid gap-4 sm:grid-cols-3"><FormField id="delivery-name" label="Nombre" required error={form.fieldErrors.name}><Input id="delivery-name" name="name" required maxLength={100} value={form.draft.name} onChange={event => form.update({ name: event.target.value })} className={controlClassName} /></FormField><FormField id="delivery-fee" label="Tarifa (centavos)" required><Input id="delivery-fee" name="feeCents" type="number" required min={0} step={1} value={form.draft.feeCents} onChange={event => form.update({ feeCents: event.target.valueAsNumber })} className={controlClassName} /></FormField><FormField id="delivery-minutes" label="Minutos prometidos" required><Input id="delivery-minutes" name="promisedMinutes" type="number" required min={1} step={1} value={form.draft.promisedMinutes} onChange={event => form.update({ promisedMinutes: event.target.valueAsNumber })} className={controlClassName} /></FormField></div><SaveBar dirty={form.dirty} disabled={!form.isValid} isSaving={form.pending} error={form.error} onReset={form.reset} /></form>
          </Panel>
          <Panel title="Zonas de cobertura">
            {data.zones.length === 0 ? <EmptyState icon={MapPinned} title="Sin zonas de delivery" description="Crea una zona con tarifa y tiempo prometido para comenzar." /> : <Table><TableHeader><TableRow><TableHead>Zona</TableHead><TableHead>Tarifa</TableHead><TableHead>Promesa</TableHead><TableHead>Estado</TableHead><TableHead className="text-right">Acciones</TableHead></TableRow></TableHeader><TableBody>{data.zones.map(item => <TableRow key={item.id}><TableCell className="font-medium">{item.name}</TableCell><TableCell>{item.feeLabel}</TableCell><TableCell>{item.promisedMinutes} min</TableCell><TableCell><StatusBadge label={item.active ? "Activa" : "Inactiva"} tone={item.active ? "success" : "neutral"} /></TableCell><TableCell><div className="flex justify-end gap-1"><Button type="button" variant="ghost" size="sm" onClick={() => setZone(item)}><Pencil /> Editar</Button>{item.active && item.id ? <ConfirmAction trigger={<Button type="button" variant="ghost" size="sm" className="text-[var(--accent-dark)]"><Trash2 /> Dar de baja</Button>} title={`Dar de baja ${item.name}`} description="Los pedidos históricos se conservan; la zona dejará de estar disponible para nuevas asignaciones." confirmLabel="Dar de baja" successMessage="Zona de delivery dada de baja." onConfirm={context => onDeactivateZone(item.id!, context)} /> : null}</div></TableCell></TableRow>)}</TableBody></Table>}
          </Panel>
        </div>
        <Panel title="Repartidores activos" description="Consulta proporcionada por Personal; aquí no se asignan pedidos.">
          {data.couriers.length === 0 ? <EmptyState icon={Bike} title="Sin repartidores" description="Registra empleados con rol courier desde Personal." /> : <ul className="divide-y divide-[var(--line)]">{data.couriers.map(courier => <li key={courier.id} className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"><span className="text-sm font-medium">{courier.name}</span><StatusBadge label={courier.active ? "Activo" : "Inactivo"} tone={courier.active ? "success" : "neutral"} /></li>)}</ul>}
        </Panel>
      </div>
    </SectionShell>
  );
}
