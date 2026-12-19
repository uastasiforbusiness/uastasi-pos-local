import { useEffect, useState } from "react";
import { AlertTriangle, LayoutGrid, MapPin, Pencil, Plus, Trash2 } from "lucide-react";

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
  sortOrder: number;
  layout: string;
  active: boolean;
}

export interface ZoneRow extends ZoneForm {
  activeTables: number;
  occupiedTables: number;
}

export interface DiningTableForm {
  id?: string;
  zoneId: string;
  number: string;
  name: string;
  capacity: number;
  positionX: number;
  positionY: number;
}

export interface DiningTableRow extends DiningTableForm {
  zoneName: string;
  active: boolean;
  occupied: boolean;
  openOrderCodes: string[];
}

export interface TablesSectionProps extends SectionState {
  data: {
    zones: ZoneRow[];
    tables: DiningTableRow[];
    profiles: Array<{ id: string; name: string; active?: boolean }>;
  };
  onSaveZone: SettingsMutation<ZoneForm>;
  onSaveTable: SettingsMutation<DiningTableForm>;
  onDeactivateZone: (id: string, context: CommandContext) => void | Promise<void>;
  onDeactivateTable: (id: string, context: CommandContext) => void | Promise<void>;
}

/** Prefiere el perfil activo del negocio; `profiles[0]` no representa la configuración vigente. */
function defaultProfileId(profiles: TablesSectionProps["data"]["profiles"]): string {
  return (profiles.find(profile => profile.active) ?? profiles[0])?.id ?? "";
}

function emptyZone(profiles: TablesSectionProps["data"]["profiles"]): ZoneForm {
  return { name: "", profileId: defaultProfileId(profiles), sortOrder: 0, layout: "grid", active: true };
}

function emptyTable(zones: ZoneRow[]): DiningTableForm {
  const firstActive = zones.find(zone => zone.active) ?? zones[0];
  return {
    zoneId: firstActive?.id ?? "",
    number: "",
    name: "",
    capacity: 4,
    positionX: 0,
    positionY: 0,
  };
}

export function TablesSection({
  data,
  onSaveZone,
  onSaveTable,
  onDeactivateZone,
  onDeactivateTable,
  isSaving,
  ...state
}: TablesSectionProps) {
  const [zone, setZone] = useState<ZoneForm>(() => emptyZone(data.profiles));
  const [table, setTable] = useState<DiningTableForm>(() => emptyTable(data.zones));
  const zoneForm = useSectionForm(zone, onSaveZone, {
    successMessage: "Zona guardada.",
    externalPending: isSaving,
  });
  const tableForm = useSectionForm(table, onSaveTable, {
    successMessage: "Mesa guardada.",
    externalPending: isSaving,
  });

  useEffect(() => {
    if (zone.id || zone.profileId) return;
    const profileId = defaultProfileId(data.profiles);
    if (profileId) setZone(current => ({ ...current, profileId }));
  }, [data.profiles, zone.id, zone.profileId]);

  useEffect(() => {
    if (!table.id && !table.zoneId) {
      const first = data.zones.find(item => item.active) ?? data.zones[0];
      if (first) setTable(current => ({ ...current, zoneId: first.id! }));
    }
  }, [data.zones, table.id, table.zoneId]);

  const profileName = new Map(data.profiles.map(profile => [profile.id, profile.name]));
  const editedZone = zone.id ? data.zones.find(item => item.id === zone.id) : undefined;

  return (
    <SectionShell
      title="Mesas y zonas"
      description="Administra la topología del salón. La ocupación, las comandas abiertas y la validez de bajas y transferencias las determina el servidor."
      {...state}
    >
      <Tabs defaultValue="zones" className="gap-4">
        <TabsList className="bg-[var(--canvas)]">
          <TabsTrigger value="zones">Zonas</TabsTrigger>
          <TabsTrigger value="tables">Mesas</TabsTrigger>
        </TabsList>

        <TabsContent value="zones" className="space-y-5">
          <Panel
            title={zone.id ? "Editar zona" : "Nueva zona"}
            actions={
              zone.id ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setZone(emptyZone(data.profiles))}
                >
                  <Plus /> Nueva zona
                </Button>
              ) : undefined
            }
          >
            <form {...zoneForm.formProps} className="space-y-5">
              <div className="grid gap-4 md:grid-cols-3">
                <FormField id="zone-name" label="Nombre" required error={zoneForm.fieldErrors.name}>
                  <Input
                    id="zone-name"
                    name="name"
                    required
                    maxLength={80}
                    value={zoneForm.draft.name}
                    onChange={event => zoneForm.update({ name: event.target.value })}
                    className={controlClassName}
                  />
                </FormField>
                <FormField id="zone-profile" label="Perfil asociado" required>
                  <Select
                    value={zoneForm.draft.profileId}
                    onValueChange={profileId => zoneForm.update({ profileId })}
                  >
                    <SelectTrigger id="zone-profile" className={`${controlClassName} w-full`}>
                      <SelectValue placeholder="Selecciona perfil" />
                    </SelectTrigger>
                    <SelectContent>
                      {data.profiles.map(profile => (
                        <SelectItem key={profile.id} value={profile.id}>
                          {profile.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <input
                    name="profileId"
                    required
                    value={zoneForm.draft.profileId}
                    onChange={() => undefined}
                    className="sr-only"
                    tabIndex={-1}
                    aria-hidden="true"
                  />
                </FormField>
                <FormField
                  id="zone-sort-order"
                  label="Orden"
                  required
                  error={zoneForm.fieldErrors.sortOrder}
                >
                  <Input
                    id="zone-sort-order"
                    name="sortOrder"
                    type="number"
                    required
                    min={0}
                    step={1}
                    value={zoneForm.draft.sortOrder}
                    onChange={event => zoneForm.update({ sortOrder: event.target.valueAsNumber })}
                    className={controlClassName}
                  />
                </FormField>
                <FormField id="zone-layout" label="Layout inicial">
                  <Input
                    id="zone-layout"
                    name="layout"
                    value={zoneForm.draft.layout}
                    onChange={event => zoneForm.update({ layout: event.target.value })}
                    className={controlClassName}
                  />
                </FormField>
                <div className="flex items-end pb-2">
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={zoneForm.draft.active}
                      onChange={event => zoneForm.update({ active: event.target.checked })}
                      className="size-4"
                    />
                    Zona activa
                  </label>
                </div>
              </div>
              {editedZone && editedZone.activeTables > 0 && !zoneForm.draft.active ? (
                <p
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800"
                >
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  Esta zona tiene {editedZone.activeTables} mesa(s) activa(s)
                  {editedZone.occupiedTables > 0 ? ` (${editedZone.occupiedTables} ocupada(s))` : ""}.
                  El servidor rechazará desactivarla mientras existan mesas activas.
                </p>
              ) : null}
              <SaveBar
                dirty={zoneForm.dirty}
                disabled={!zoneForm.isValid}
                isSaving={zoneForm.pending}
                error={zoneForm.error}
                onReset={zoneForm.reset}
              />
            </form>
          </Panel>

          <Panel title="Zonas registradas">
            {data.zones.length === 0 ? (
              <EmptyState
                icon={MapPin}
                title="Sin zonas"
                description="Captura la primera zona para organizar las mesas del salón."
              />
            ) : (
              <div className="space-y-2">
                {data.zones.map(item => (
                  <div
                    key={item.id}
                    className="flex flex-col gap-3 rounded-lg border border-[var(--line)] p-3 sm:flex-row sm:items-center"
                  >
                    <div className="flex-1">
                      <p className="text-sm font-medium">
                        {item.name}
                        <span className="ml-2 text-xs font-normal text-[var(--muted)]">
                          Orden {item.sortOrder}
                        </span>
                      </p>
                      <p className="text-xs text-[var(--muted)]">
                        Perfil: {profileName.get(item.profileId) ?? item.profileId} · Layout:{" "}
                        {item.layout || "—"} · Mesas activas: {item.activeTables}
                        {item.occupiedTables > 0 ? ` · Ocupadas: ${item.occupiedTables}` : ""}
                      </p>
                      {item.active && item.activeTables > 0 ? (
                        <p className="mt-1 flex items-center gap-1 text-xs text-amber-800">
                          <AlertTriangle className="size-3.5" aria-hidden="true" />
                          No se puede dar de baja mientras tenga mesas activas
                          {item.occupiedTables > 0
                            ? ` (${item.occupiedTables} ocupada(s) por comandas abiertas)`
                            : ""}
                          .
                        </p>
                      ) : null}
                    </div>
                    <StatusBadge
                      label={item.active ? "Activa" : "Inactiva"}
                      tone={item.active ? "success" : "neutral"}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        setZone({
                          id: item.id,
                          name: item.name,
                          profileId: item.profileId,
                          sortOrder: item.sortOrder,
                          layout: item.layout,
                          active: item.active,
                        })
                      }
                    >
                      <Pencil /> Editar
                    </Button>
                    {item.active && item.id && item.activeTables === 0 ? (
                      <ConfirmAction
                        trigger={
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="text-[var(--accent-dark)]"
                          >
                            <Trash2 /> Dar de baja
                          </Button>
                        }
                        title={`Dar de baja ${item.name}`}
                        description="La baja es lógica. El servidor rechazará la acción si existen dependencias activas."
                        confirmLabel="Dar de baja"
                        successMessage="Zona dada de baja."
                        onConfirm={context => onDeactivateZone(item.id!, context)}
                      />
                    ) : item.active && item.id ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled
                        title="Desactiva o elimina primero las mesas activas de esta zona."
                        className="text-[var(--muted)]"
                      >
                        <Trash2 /> Dar de baja
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </Panel>
        </TabsContent>

        <TabsContent value="tables" className="space-y-5">
          <Panel
            title={table.id ? "Editar mesa" : "Nueva mesa"}
            actions={
              table.id ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setTable(emptyTable(data.zones))}
                >
                  <Plus /> Nueva mesa
                </Button>
              ) : undefined
            }
          >
            <form {...tableForm.formProps} className="space-y-5">
              <div className="grid gap-4 md:grid-cols-3">
                <FormField id="table-zone" label="Zona" required>
                  <Select
                    value={tableForm.draft.zoneId}
                    onValueChange={zoneId => tableForm.update({ zoneId })}
                  >
                    <SelectTrigger id="table-zone" className={`${controlClassName} w-full`}>
                      <SelectValue placeholder="Selecciona zona" />
                    </SelectTrigger>
                    <SelectContent>
                      {data.zones.map(item => (
                        <SelectItem key={item.id} value={item.id!}>
                          {item.name}
                          {item.active ? "" : " (inactiva)"}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <input
                    name="zoneId"
                    required
                    value={tableForm.draft.zoneId}
                    onChange={() => undefined}
                    className="sr-only"
                    tabIndex={-1}
                    aria-hidden="true"
                  />
                </FormField>
                <FormField id="table-number" label="Número" required error={tableForm.fieldErrors.number}>
                  <Input
                    id="table-number"
                    name="number"
                    required
                    maxLength={20}
                    value={tableForm.draft.number}
                    onChange={event => tableForm.update({ number: event.target.value })}
                    className={controlClassName}
                  />
                </FormField>
                <FormField id="table-name" label="Nombre">
                  <Input
                    id="table-name"
                    name="name"
                    maxLength={80}
                    placeholder={`Mesa ${tableForm.draft.number || "1"}`}
                    value={tableForm.draft.name}
                    onChange={event => tableForm.update({ name: event.target.value })}
                    className={controlClassName}
                  />
                </FormField>
                <FormField id="table-capacity" label="Capacidad" required>
                  <Input
                    id="table-capacity"
                    name="capacity"
                    type="number"
                    required
                    min={1}
                    step={1}
                    value={tableForm.draft.capacity}
                    onChange={event => tableForm.update({ capacity: event.target.valueAsNumber })}
                    className={controlClassName}
                  />
                </FormField>
                <FormField id="table-x" label="Posición X">
                  <Input
                    id="table-x"
                    name="positionX"
                    type="number"
                    step={1}
                    value={tableForm.draft.positionX}
                    onChange={event => tableForm.update({ positionX: event.target.valueAsNumber })}
                    className={controlClassName}
                  />
                </FormField>
                <FormField id="table-y" label="Posición Y">
                  <Input
                    id="table-y"
                    name="positionY"
                    type="number"
                    step={1}
                    value={tableForm.draft.positionY}
                    onChange={event => tableForm.update({ positionY: event.target.valueAsNumber })}
                    className={controlClassName}
                  />
                </FormField>
              </div>
              <SaveBar
                dirty={tableForm.dirty}
                disabled={!tableForm.isValid}
                isSaving={tableForm.pending}
                error={tableForm.error}
                onReset={tableForm.reset}
              />
            </form>
          </Panel>

          <Panel
            title="Mesas registradas"
            description="La ocupación es una proyección recibida del servidor (`v_table_status`), no un campo editable. Las posiciones X/Y se capturan con números; no hay arrastre visual."
          >
            {data.tables.length === 0 ? (
              <EmptyState
                icon={LayoutGrid}
                title="Sin mesas"
                description="Agrega mesas a una zona activa para habilitar su administración."
              />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Mesa</TableHead>
                    <TableHead>Zona</TableHead>
                    <TableHead>Capacidad</TableHead>
                    <TableHead>Posición</TableHead>
                    <TableHead>Estado</TableHead>
                    <TableHead className="text-right">Acciones</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.tables.map(item => (
                    <TableRow key={item.id}>
                      <TableCell>
                        <p className="font-medium">Mesa {item.number}</p>
                        {item.name ? (
                          <p className="text-xs text-[var(--muted)]">{item.name}</p>
                        ) : null}
                      </TableCell>
                      <TableCell>{item.zoneName}</TableCell>
                      <TableCell>{item.capacity}</TableCell>
                      <TableCell>
                        X {item.positionX} · Y {item.positionY}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          <StatusBadge
                            label={item.active ? "Activa" : "Inactiva"}
                            tone={item.active ? "success" : "neutral"}
                          />
                          {item.occupied ? <StatusBadge label="Ocupada" tone="info" /> : null}
                          {item.active && !item.occupied ? (
                            <StatusBadge label="Libre" tone="neutral" />
                          ) : null}
                        </div>
                        {item.openOrderCodes.length > 0 ? (
                          <p className="mt-1 text-xs text-[var(--muted)]">
                            Comandas: {item.openOrderCodes.join(", ")}
                          </p>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="inline-flex gap-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() =>
                              setTable({
                                id: item.id,
                                zoneId: item.zoneId,
                                number: item.number,
                                name: item.name,
                                capacity: item.capacity,
                                positionX: item.positionX,
                                positionY: item.positionY,
                              })
                            }
                            aria-label={`Editar mesa ${item.number}`}
                          >
                            <Pencil />
                          </Button>
                          {item.active && item.id ? (
                            <ConfirmAction
                              trigger={
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  className="text-[var(--accent-dark)]"
                                  aria-label={`Dar de baja mesa ${item.number}`}
                                >
                                  <Trash2 />
                                </Button>
                              }
                              title={`Dar de baja mesa ${item.number}`}
                              description={
                                item.openOrderCodes.length > 0
                                  ? `La mesa tiene comandas abiertas: ${item.openOrderCodes.join(", ")}. El servidor rechazará la baja con TABLE_HAS_OPEN_ORDERS y el detalle de las comandas que la impiden.`
                                  : "La baja es lógica. Si tiene comandas abiertas, el servidor devolverá TABLE_HAS_OPEN_ORDERS con el detalle de las comandas."
                              }
                              confirmLabel="Dar de baja"
                              successMessage="Mesa dada de baja."
                              onConfirm={context => onDeactivateTable(item.id!, context)}
                            />
                          ) : null}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Panel>
        </TabsContent>
      </Tabs>
    </SectionShell>
  );
}
