import { useState } from "react";
import { Pencil, Plus, Printer, RefreshCw, Send, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import { ConfirmAction } from "../components/ConfirmAction";
import { EmptyState } from "../components/EmptyState";
import { controlClassName, FormField } from "../components/FormField";
import { SaveBar } from "../components/SaveBar";
import { Panel, SectionShell } from "../components/SectionShell";
import { StatusBadge, type StatusTone } from "../components/StatusBadge";
import type { CommandContext, SectionState, SettingsMutation } from "../contracts";
import { useSectionForm } from "../hooks/useSectionForm";
import { useSettingsAction } from "../hooks/useSettingsAction";

export interface PrinterForm {
  id?: string;
  name: string;
  ipAddress: string;
  port: number;
  station: string;
  widthMm: number;
  codepage: string;
  supportsDleEot: boolean;
  defaultFallback: boolean;
}

export interface PrinterRow extends PrinterForm {
  active: boolean;
  statusLabel: string;
  statusTone: StatusTone;
}

export interface PrinterRouteForm {
  id?: string;
  station: string;
  categoryId: string;
  printerId: string;
  priority: number;
}

export interface PrintJobRow {
  id: string;
  documentLabel: string;
  printerName: string;
  statusLabel: string;
  statusTone: StatusTone;
  attempts: number;
  canReprint: boolean;
}

export interface PrintersSectionProps extends SectionState {
  data: {
    printers: PrinterRow[];
    routes: Array<PrinterRouteForm & { stationLabel: string; categoryLabel: string; printerName: string; active: boolean }>;
    jobs: PrintJobRow[];
    stations: Array<{ id: string; label: string }>;
    categories: Array<{ id: string; name: string }>;
    codepages: string[];
  };
  onSavePrinter: SettingsMutation<PrinterForm>;
  onSaveRoute: SettingsMutation<PrinterRouteForm>;
  onTestPrinter: (id: string, context: CommandContext) => void | Promise<void>;
  onReprintJob: (id: string, context: CommandContext) => void | Promise<void>;
  onDeactivatePrinter: (id: string, context: CommandContext) => void | Promise<void>;
  onDeactivateRoute: (id: string, context: CommandContext) => void | Promise<void>;
}

const newPrinter: PrinterForm = { name: "", ipAddress: "", port: 9100, station: "", widthMm: 80, codepage: "PC858", supportsDleEot: true, defaultFallback: false };
const newRoute: PrinterRouteForm = { station: "", categoryId: "", printerId: "", priority: 0 };

export function PrintersSection({ data, onSavePrinter, onSaveRoute, onTestPrinter, onReprintJob, onDeactivatePrinter, onDeactivateRoute, isSaving, ...state }: PrintersSectionProps) {
  const [printer, setPrinter] = useState<PrinterForm>(newPrinter);
  const printerForm = useSectionForm(printer, onSavePrinter, { successMessage: "Impresora guardada.", externalPending: isSaving });
  const routeForm = useSectionForm(newRoute, onSaveRoute, { successMessage: "Ruta guardada.", externalPending: isSaving });
  const action = useSettingsAction();

  return (
    <SectionShell title="Impresoras y ruteo" description="Configuración ESC/POS, rutas resueltas en servidor y cola de impresión. Esta vista nunca decide el destino de una comanda." {...state}>
      {action.error ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{action.error}</p> : null}
      <Tabs defaultValue="printers" className="gap-4">
        <TabsList className="bg-[var(--canvas)]"><TabsTrigger value="printers">Impresoras</TabsTrigger><TabsTrigger value="routes">Ruteo</TabsTrigger><TabsTrigger value="jobs">Cola</TabsTrigger></TabsList>
        <TabsContent value="printers" className="space-y-5">
          <Panel title={printer.id ? "Editar impresora" : "Nueva impresora"} actions={printer.id ? <Button type="button" variant="ghost" size="sm" onClick={() => setPrinter(newPrinter)}><Plus /> Nueva</Button> : undefined}>
            <form {...printerForm.formProps} className="space-y-5"><div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"><FormField id="printer-name" label="Nombre" required><Input id="printer-name" name="name" required maxLength={100} value={printerForm.draft.name} onChange={event => printerForm.update({ name: event.target.value })} className={controlClassName} /></FormField><FormField id="printer-ip" label="Dirección IP" required><Input id="printer-ip" name="ipAddress" required autoComplete="off" value={printerForm.draft.ipAddress} onChange={event => printerForm.update({ ipAddress: event.target.value })} className={controlClassName} /></FormField><FormField id="printer-port" label="Puerto" required><Input id="printer-port" name="port" type="number" required min={1} max={65535} step={1} value={printerForm.draft.port} onChange={event => printerForm.update({ port: event.target.valueAsNumber })} className={controlClassName} /></FormField><FormField id="printer-station" label="Estación" required><Select value={printerForm.draft.station} onValueChange={station => printerForm.update({ station })}><SelectTrigger id="printer-station" className={`${controlClassName} w-full`}><SelectValue placeholder="Estación" /></SelectTrigger><SelectContent>{data.stations.map(station => <SelectItem key={station.id} value={station.id}>{station.label}</SelectItem>)}</SelectContent></Select><input name="station" required value={printerForm.draft.station} onChange={() => undefined} className="sr-only" tabIndex={-1} aria-hidden="true" /></FormField><FormField id="printer-width" label="Ancho (mm)"><Input id="printer-width" name="widthMm" type="number" min={1} step={1} value={printerForm.draft.widthMm} onChange={event => printerForm.update({ widthMm: event.target.valueAsNumber })} className={controlClassName} /></FormField><FormField id="printer-codepage" label="Codepage"><Select value={printerForm.draft.codepage} onValueChange={codepage => printerForm.update({ codepage })}><SelectTrigger id="printer-codepage" className={`${controlClassName} w-full`}><SelectValue /></SelectTrigger><SelectContent>{data.codepages.map(codepage => <SelectItem key={codepage} value={codepage}>{codepage}</SelectItem>)}</SelectContent></Select></FormField></div><div className="grid gap-3 sm:grid-cols-2"><label className="flex items-center justify-between rounded-lg border border-[var(--line)] p-3 text-sm">Soporta DLE EOT<Switch checked={printerForm.draft.supportsDleEot} onCheckedChange={supportsDleEot => printerForm.update({ supportsDleEot })} /></label><label className="flex items-center justify-between rounded-lg border border-[var(--line)] p-3 text-sm">Fallback global<Switch checked={printerForm.draft.defaultFallback} onCheckedChange={defaultFallback => printerForm.update({ defaultFallback })} /></label></div><SaveBar dirty={printerForm.dirty} disabled={!printerForm.isValid} isSaving={printerForm.pending} error={printerForm.error} onReset={printerForm.reset} /></form>
          </Panel>
          <Panel title="Impresoras registradas" description="El estado es consulta efímera del worker; no se guarda como configuración.">
            {data.printers.length === 0 ? <EmptyState icon={Printer} title="Sin impresoras" description="Registra una impresora TCP para probarla y definir rutas." /> : <Table><TableHeader><TableRow><TableHead>Nombre</TableHead><TableHead>Conexión</TableHead><TableHead>Estación</TableHead><TableHead>Estado</TableHead><TableHead className="text-right">Acciones</TableHead></TableRow></TableHeader><TableBody>{data.printers.map(item => <TableRow key={item.id}><TableCell className="font-medium">{item.name}</TableCell><TableCell>{item.ipAddress}:{item.port}</TableCell><TableCell>{data.stations.find(station => station.id === item.station)?.label ?? item.station}</TableCell><TableCell><StatusBadge label={item.statusLabel} tone={item.statusTone} /></TableCell><TableCell><div className="flex flex-wrap justify-end gap-1"><Button type="button" variant="outline" size="sm" className="border-[var(--line)] bg-white" disabled={action.hasPending || !item.id} onClick={() => void action.execute(`test-${item.id}`, context => onTestPrinter(item.id!, context), "Prueba de impresión enviada.")}><Send /> {action.isPending(`test-${item.id}`) ? "Probando…" : "Probar"}</Button><Button type="button" variant="ghost" size="sm" onClick={() => setPrinter(item)}><Pencil /> Editar</Button>{item.active && item.id ? <ConfirmAction trigger={<Button type="button" variant="ghost" size="sm" className="text-[var(--accent-dark)]"><Trash2 /></Button>} title={`Dar de baja ${item.name}`} description="El servidor rechazará la baja si todavía tiene rutas activas (PRINTER_IN_USE)." confirmLabel="Dar de baja" successMessage="Impresora dada de baja." onConfirm={context => onDeactivatePrinter(item.id!, context)} /> : null}</div></TableCell></TableRow>)}</TableBody></Table>}
          </Panel>
        </TabsContent>
        <TabsContent value="routes" className="space-y-5">
          <Panel title="Nueva ruta" description="Prioridad 0 identifica la primaria; categoría vacía representa la ruta base de estación.">
            <form {...routeForm.formProps} className="space-y-5"><div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"><FormField id="route-station" label="Estación" required><Select value={routeForm.draft.station} onValueChange={station => routeForm.update({ station })}><SelectTrigger id="route-station" className={`${controlClassName} w-full`}><SelectValue placeholder="Estación" /></SelectTrigger><SelectContent>{data.stations.map(station => <SelectItem key={station.id} value={station.id}>{station.label}</SelectItem>)}</SelectContent></Select><input name="station" required value={routeForm.draft.station} onChange={() => undefined} className="sr-only" tabIndex={-1} aria-hidden="true" /></FormField><FormField id="route-category" label="Categoría"><Select value={routeForm.draft.categoryId || "base"} onValueChange={value => routeForm.update({ categoryId: value === "base" ? "" : value })}><SelectTrigger id="route-category" className={`${controlClassName} w-full`}><SelectValue /></SelectTrigger><SelectContent><SelectItem value="base">Ruta base</SelectItem>{data.categories.map(category => <SelectItem key={category.id} value={category.id}>{category.name}</SelectItem>)}</SelectContent></Select></FormField><FormField id="route-printer" label="Impresora" required><Select value={routeForm.draft.printerId} onValueChange={printerId => routeForm.update({ printerId })}><SelectTrigger id="route-printer" className={`${controlClassName} w-full`}><SelectValue placeholder="Impresora" /></SelectTrigger><SelectContent>{data.printers.filter(item => item.active && item.id).map(item => <SelectItem key={item.id} value={item.id!}>{item.name}</SelectItem>)}</SelectContent></Select><input name="printerId" required value={routeForm.draft.printerId} onChange={() => undefined} className="sr-only" tabIndex={-1} aria-hidden="true" /></FormField><FormField id="route-priority" label="Prioridad"><Input id="route-priority" name="priority" type="number" min={0} step={1} value={routeForm.draft.priority} onChange={event => routeForm.update({ priority: event.target.valueAsNumber })} className={controlClassName} /></FormField></div><SaveBar dirty={routeForm.dirty} disabled={!routeForm.isValid} isSaving={routeForm.pending} error={routeForm.error} onReset={routeForm.reset} /></form>
          </Panel>
          <Panel title="Rutas configuradas">{data.routes.length === 0 ? <EmptyState icon={Printer} title="Sin rutas" description="Define una ruta primaria por estación activa y fallbacks opcionales." /> : <div className="space-y-2">{data.routes.map(item => <div key={item.id} className="flex flex-col gap-3 rounded-lg border border-[var(--line)] p-3 sm:flex-row sm:items-center"><div className="flex-1"><p className="text-sm font-medium">{item.stationLabel} · {item.categoryLabel}</p><p className="text-xs text-[var(--muted)]">{item.printerName} · prioridad {item.priority}</p></div><StatusBadge label={item.active ? "Activa" : "Inactiva"} tone={item.active ? "success" : "neutral"} />{item.active && item.id ? <ConfirmAction trigger={<Button type="button" variant="ghost" size="sm" className="text-[var(--accent-dark)]"><Trash2 /> Desactivar</Button>} title="Desactivar ruta" description="Verifica que la estación conserve una ruta primaria antes de continuar; el servidor validará la coherencia." confirmLabel="Desactivar" successMessage="Ruta desactivada." onConfirm={context => onDeactivateRoute(item.id!, context)} /> : null}</div>)}</div>}</Panel>
        </TabsContent>
        <TabsContent value="jobs">
          <Panel title="Cola de impresión" description="Reintentos y dead letters recibidos del módulo de impresión.">
            {data.jobs.length === 0 ? <EmptyState icon={Printer} title="Cola vacía" description="No hay trabajos pendientes, en reintento o dead letter." /> : <Table><TableHeader><TableRow><TableHead>Documento</TableHead><TableHead>Impresora</TableHead><TableHead>Estado</TableHead><TableHead>Intentos</TableHead><TableHead className="text-right">Acción</TableHead></TableRow></TableHeader><TableBody>{data.jobs.map(job => <TableRow key={job.id}><TableCell className="font-medium">{job.documentLabel}</TableCell><TableCell>{job.printerName}</TableCell><TableCell><StatusBadge label={job.statusLabel} tone={job.statusTone} /></TableCell><TableCell>{job.attempts}</TableCell><TableCell className="text-right">{job.canReprint ? <ConfirmAction trigger={<Button type="button" variant="outline" size="sm" className="border-[var(--line)] bg-white"><RefreshCw /> Reimprimir</Button>} title="Solicitar reimpresión" description="El ticket incluirá REIMPRESIÓN / COPIA y el servidor auditará la acción." confirmLabel="Reimprimir" successMessage="Reimpresión solicitada." destructive={false} onConfirm={context => onReprintJob(job.id, context)} /> : <span className="text-xs text-[var(--muted)]">Sin acciones</span>}</TableCell></TableRow>)}</TableBody></Table>}
          </Panel>
        </TabsContent>
      </Tabs>
    </SectionShell>
  );
}
