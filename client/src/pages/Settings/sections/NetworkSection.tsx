import { Activity, MonitorSmartphone, Network, RefreshCw, Server } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { EmptyState } from "../components/EmptyState";
import { Panel, SectionShell } from "../components/SectionShell";
import { StatusBadge, type StatusTone } from "../components/StatusBadge";
import type { SectionState } from "../contracts";
import { useSettingsAction } from "../hooks/useSettingsAction";

export interface NetworkSectionProps extends SectionState {
  data: {
    server: { lanAddress: string; portLabel: string; uptimeLabel: string; version: string; build: string; serverUrl: string };
    health: Array<{ id: string; label: string; detail: string; statusLabel: string; tone: StatusTone }>;
    stations: Array<{ id: string; name: string; roleLabel: string; lastActivityLabel: string; ipAddress: string; statusLabel: string; tone: StatusTone }>;
  };
  onRefresh: () => void | Promise<void>;
}

export function NetworkSection({ data, onRefresh, ...state }: NetworkSectionProps) {
  const action = useSettingsAction();

  return (
    <SectionShell title="Red y servidor" description="Estado de la instalación local y estaciones conectadas. Toda la información es una proyección del health check del servidor." {...state} actions={<Button type="button" variant="outline" className="border-[var(--line)] bg-white" disabled={action.hasPending} onClick={() => void action.execute("refresh", onRefresh, "Estado de red actualizado.")}><RefreshCw className={action.hasPending ? "animate-spin" : undefined} /> Actualizar</Button>}>
      {action.error ? <p role="alert" className="text-sm text-[var(--accent-dark)]">{action.error}</p> : null}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[{ label: "Dirección LAN", value: data.server.lanAddress, icon: Network }, { label: "Puerto", value: data.server.portLabel, icon: Server }, { label: "Uptime", value: data.server.uptimeLabel, icon: Activity }, { label: "Versión / build", value: `${data.server.version} · ${data.server.build}`, icon: MonitorSmartphone }].map(item => <div key={item.label} className="rounded-xl border border-[var(--line)] bg-white p-4"><item.icon className="mb-3 size-5 text-[var(--accent-dark)]" aria-hidden="true" /><p className="text-xs text-[var(--muted)]">{item.label}</p><p className="mt-1 break-words text-sm font-semibold text-[var(--ink)]">{item.value}</p></div>)}
      </div>
      <Panel title="Dirección para estaciones" description="Usa esta URL en los navegadores de la misma LAN; la IP debe permanecer fija por reserva DHCP."><code className="block overflow-x-auto rounded-lg bg-[var(--pine)] p-4 text-sm text-white">{data.server.serverUrl}</code></Panel>
      <div className="grid items-start gap-5 xl:grid-cols-[360px_minmax(0,1fr)]">
        <Panel title="Health check">{data.health.length === 0 ? <EmptyState icon={Activity} title="Sin diagnóstico" description="Actualiza para solicitar el estado de DB, impresión y respaldos." /> : <ul className="space-y-3">{data.health.map(check => <li key={check.id} className="rounded-lg border border-[var(--line)] p-3"><div className="flex items-center justify-between gap-3"><p className="text-sm font-medium">{check.label}</p><StatusBadge label={check.statusLabel} tone={check.tone} /></div><p className="mt-1 text-xs leading-5 text-[var(--muted)]">{check.detail}</p></li>)}</ul>}</Panel>
        <Panel title="Estaciones conectadas">{data.stations.length === 0 ? <EmptyState icon={MonitorSmartphone} title="Sin estaciones conectadas" description="Las estaciones autenticadas aparecerán con su rol y última actividad." /> : <Table><TableHeader><TableRow><TableHead>Estación</TableHead><TableHead>Rol</TableHead><TableHead>IP</TableHead><TableHead>Última actividad</TableHead><TableHead>Estado</TableHead></TableRow></TableHeader><TableBody>{data.stations.map(station => <TableRow key={station.id}><TableCell className="font-medium">{station.name}</TableCell><TableCell>{station.roleLabel}</TableCell><TableCell>{station.ipAddress}</TableCell><TableCell>{station.lastActivityLabel}</TableCell><TableCell><StatusBadge label={station.statusLabel} tone={station.tone} /></TableCell></TableRow>)}</TableBody></Table>}</Panel>
      </div>
    </SectionShell>
  );
}
