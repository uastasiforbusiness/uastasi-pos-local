import { useState } from "react";
import { LayoutGrid, MapPin, Pencil, Plus, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import { ConfirmAction } from "../components/ConfirmAction";
import { EmptyState } from "../components/EmptyState";
import { controlClassName, FormField } from "../components/FormField";
import { SaveBar } from "../components/SaveBar";
import { Panel, SectionShell } from "../components/SectionShell";
import { StatusBadge } from "../components/StatusBadge";
import type { CommandContext, SectionState, SettingsMutation } from "../contracts";
import { useSectionForm } from "../hooks/useSectionForm";

export interface ZoneForm {
  id?: string;
  name: string;
  profileId: string;
  layout: string;
}

export interface DiningTableForm {
  id?: string;
  zoneId: string;
  number: string;
  capacity: number;
  positionX: number;
  positionY: number;
}

export interface DiningTableRow extends DiningTableForm {
  zoneName: string;
  active: boolean;
  occupied: boolean;
}

export interface TablesSectionProps extends SectionState {
  data: {
    zones: Array<ZoneForm & { active: boolean }>;
    tables: DiningTableRow[];
    profiles: Array<{ id: string; name: string }>;
  };
  onSaveZone: SettingsMutation<ZoneForm>;
  onSaveTable: SettingsMutation<DiningTableForm>;
  onDeactivateZone: (id: string, context: CommandContext) => void | Promise<void>;
  onDeactivateTable: (id: string, context: CommandContext) => void | Promise<void>;
}

const newZone: ZoneForm = { name: "", profileId: "", layout: "grid" };
const newTable: DiningTableForm = { zoneId: "", number: "", capacity: 1, positionX: 0, positionY: 0 };

export function TablesSection({ data, onSaveZone, onSaveTable, onDeactivateZone, onDeactivateTable, isSaving, ...state }: TablesSectionProps) {
  const [zone, setZone] = useState<ZoneForm>(newZone);
  const [table, setTable] = useState<DiningTableForm>(newTable);
  const zoneForm = useSectionForm(zone, onSaveZone, { successMessage: "Zona guardada.", externalPending: isSaving });
  const tableForm = useSectionForm(table, onSaveTable, { successMessage: "Mesa guardada.", externalPending: isSaving });

  return (
    <SectionShell title="Mesas y zonas" description="Administra la topología del salón. Ocupación, comandas abiertas y bajas válidas las determina el servidor." {...state}>
      <Tabs defaultValue="zones" className="gap-4">
        <TabsList className="bg-[var(--canvas)]">
          <TabsTrigger value="zones">Zonas</TabsTrigger>
          <TabsTrigger value="tables">Mesas</TabsTrigger>
        </TabsList>
        <TabsContent value="zones" className="space-y-5">
          <Panel title={zone.id ? "Editar zona" : "Nueva zona"} actions={zone.id ? <Button type="button" variant="ghost" size="sm" onClick={() => setZone(newZone)}><Plus /> Nueva zona</Button> : undefined}>
            <form {...zoneForm.formProps} className="space-y-5">
              <div className="grid gap-4 md:grid-cols-3">
                <FormField id="zone-name" label="Nombre" required error={zoneForm.fieldErrors.name}>
                  <Input id="zone-name" name="name" required maxLength={80} value={zoneForm.draft.name} onChange={event => zoneForm.update({ name: event.target.value })} className={controlClassName} />
                </FormField>
                <FormField id="zone-profile" label="Perfil asociado" required>
                  <Select value={zoneForm.draft.profileId} onValueChange={profileId => zoneForm.update({ profileId })}>
                    <SelectTrigger id="zone-profile" className={`${controlClassName} w-full`}><SelectValue placeholder="Selecciona perfil" /></SelectTrigger>
                    <SelectContent>{data.profiles.map(profile => <SelectItem key={profile.id} value={profile.id}>{profile.name}</SelectItem>)}</SelectContent>
                  </Select>
                  <input name="profileId" required value={zoneForm.draft.profileId} onChange={() => undefined} className="sr-only" tabIndex={-1} aria-hidden="true" />
                </FormField>
                <FormField id="zone-layout" label="Layout inicial">
                  <Input id="zone-layout" name="layout" value={zoneForm.draft.layout} onChange={event => zoneForm.update({ layout: event.target.value })} className={controlClassName} />
                </FormField>
              </div>
              <SaveBar dirty={zoneForm.dirty} disabled={!zoneForm.isValid} isSaving={zoneForm.pending} error={zoneForm.error} onReset={zoneForm.reset} />
            </form>
          </Panel>
          <Panel title="Zonas registradas">
            {data.zones.length === 0 ? <EmptyState icon={MapPin} title="Sin zonas" description="Captura la primera zona para organizar las mesas del salón." /> : (
              <div className="space-y-2">
                {data.zones.map(item => (
                  <div key={item.id} className="flex flex-col gap-3 rounded-lg border border-[var(--line)] p-3 sm:flex-row sm:items-center">
                    <div className="flex-1"><p className="text-sm font-medium">{item.name}</p><p className="text-xs text-[var(--muted)]">Layout: {item.layout}</p></div>
                    <StatusBadge label={item.active ? "Activa" : "Inactiva"} tone={item.active ? "success" : "neutral"} />
                    <Button type="button" size="sm" variant="ghost" onClick={() => setZone(item)}><Pencil /> Editar</Button>
                    {item.active && item.id ? <ConfirmAction trigger={<Button type="button" size="sm" variant="ghost" className="text-[var(--accent-dark)]"><Trash2 /> Dar de baja</Button>} title={`Dar de baja ${item.name}`} description="La baja es lógica. El servidor rechazará la acción si existen dependencias activas." confirmLabel="Dar de baja" successMessage="Zona dada de baja." onConfirm={context => onDeactivateZone(item.id!, context)} /> : null}
                  </div>
                ))}
              </div>
            )}
          </Panel>
        </TabsContent>
        <TabsContent value="tables" className="space-y-5">
          <Panel title={table.id ? "Editar mesa" : "Nueva mesa"} actions={table.id ? <Button type="button" variant="ghost" size="sm" onClick={() => setTable(newTable)}><Plus /> Nueva mesa</Button> : undefined}>
            <form {...tableForm.formProps} className="space-y-5">
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
                <FormField id="table-zone" label="Zona" required>
                  <Select value={tableForm.draft.zoneId} onValueChange={zoneId => tableForm.update({ zoneId })}>
                    <SelectTrigger id="table-zone" className={`${controlClassName} w-full`}><SelectValue placeholder="Zona" /></SelectTrigger>
                    <SelectContent>{data.zones.filter(item => item.active && item.id).map(item => <SelectItem key={item.id} value={item.id!}>{item.name}</SelectItem>)}</SelectContent>
                  </Select>
                  <input name="zoneId" required value={tableForm.draft.zoneId} onChange={() => undefined} className="sr-only" tabIndex={-1} aria-hidden="true" />
                </FormField>
                <FormField id="table-number" label="Número" required error={tableForm.fieldErrors.number}><Input id="table-number" name="number" required maxLength={20} value={tableForm.draft.number} onChange={event => tableForm.update({ number: event.target.value })} className={controlClassName} /></FormField>
                <FormField id="table-capacity" label="Capacidad" required><Input id="table-capacity" name="capacity" type="number" required min={1} step={1} value={tableForm.draft.capacity} onChange={event => tableForm.update({ capacity: event.target.valueAsNumber })} className={controlClassName} /></FormField>
                <FormField id="table-x" label="Posición X"><Input id="table-x" name="positionX" type="number" step={1} value={tableForm.draft.positionX} onChange={event => tableForm.update({ positionX: event.target.valueAsNumber })} className={controlClassName} /></FormField>
                <FormField id="table-y" label="Posición Y"><Input id="table-y" name="positionY" type="number" step={1} value={tableForm.draft.positionY} onChange={event => tableForm.update({ positionY: event.target.valueAsNumber })} className={controlClassName} /></FormField>
              </div>
              <SaveBar dirty={tableForm.dirty} disabled={!tableForm.isValid} isSaving={tableForm.pending} error={tableForm.error} onReset={tableForm.reset} />
            </form>
          </Panel>
          <Panel title="Mesas registradas" description="La ocupación es una proyección recibida del servidor, no un campo editable.">
            {data.tables.length === 0 ? <EmptyState icon={LayoutGrid} title="Sin mesas" description="Agrega mesas a una zona activa para habilitar su administración." /> : (
              <Table>
                <TableHeader><TableRow><TableHead>Mesa</TableHead><TableHead>Zona</TableHead><TableHead>Capacidad</TableHead><TableHead>Estado</TableHead><TableHead className="text-right">Acciones</TableHead></TableRow></TableHeader>
                <TableBody>{data.tables.map(item => <TableRow key={item.id}>
                  <TableCell className="font-medium">{item.number}</TableCell><TableCell>{item.zoneName}</TableCell><TableCell>{item.capacity}</TableCell>
                  <TableCell><div className="flex gap-1"><StatusBadge label={item.active ? "Activa" : "Inactiva"} tone={item.active ? "success" : "neutral"} />{item.occupied ? <StatusBadge label="Ocupada" tone="info" /> : null}</div></TableCell>
                  <TableCell className="text-right"><div className="inline-flex gap-1"><Button type="button" variant="ghost" size="sm" onClick={() => setTable(item)} aria-label={`Editar mesa ${item.number}`}><Pencil /></Button>{item.active && item.id ? <ConfirmAction trigger={<Button type="button" variant="ghost" size="sm" className="text-[var(--accent-dark)]" aria-label={`Dar de baja mesa ${item.number}`}><Trash2 /></Button>} title={`Dar de baja mesa ${item.number}`} description="La baja es lógica. Si tiene comandas abiertas, el servidor devolverá TABLE_HAS_OPEN_ORDERS." confirmLabel="Dar de baja" successMessage="Mesa dada de baja." onConfirm={context => onDeactivateTable(item.id!, context)} /> : null}</div></TableCell>
                </TableRow>)}</TableBody>
              </Table>
            )}
          </Panel>
        </TabsContent>
      </Tabs>
    </SectionShell>
  );
}
