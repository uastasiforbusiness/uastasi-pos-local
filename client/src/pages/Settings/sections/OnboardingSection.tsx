import { useState } from "react";
import { Ban, Check, ChevronRight, Circle, LockKeyhole } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

import { ConfirmAction } from "../components/ConfirmAction";
import { EmptyState } from "../components/EmptyState";
import { controlClassName } from "../components/FormField";
import { Panel, SectionShell } from "../components/SectionShell";
import { StatusBadge, type StatusTone } from "../components/StatusBadge";
import type { CommandContext, SectionState, SettingsAction } from "../contracts";
import { useSettingsAction } from "../hooks/useSettingsAction";
import type { SettingsSectionId } from "../navigation";

export interface OnboardingItem {
  id: string;
  title: string;
  description: string;
  status: "done" | "current" | "pending" | "warning";
  blocking: boolean;
  targetSection?: SettingsSectionId;
}

export interface OnboardingSectionProps extends SectionState {
  data: {
    completed: boolean;
    statusLabel: string;
    items: OnboardingItem[];
    noPrinterMode: boolean;
  };
  onNavigate: (section: SettingsSectionId) => void;
  onEnableNoPrinterMode: (reason: string, context: CommandContext) => void | Promise<void>;
  onComplete: SettingsAction;
}

const statusPresentation: Record<OnboardingItem["status"], { label: string; tone: StatusTone }> = {
  done: { label: "Completo", tone: "success" },
  current: { label: "Paso actual", tone: "info" },
  pending: { label: "Pendiente", tone: "neutral" },
  warning: { label: "Advertencia", tone: "warning" },
};

export function OnboardingSection({ data, onNavigate, onEnableNoPrinterMode, onComplete, ...state }: OnboardingSectionProps) {
  const [reason, setReason] = useState("");
  const action = useSettingsAction();
  const hasBlockingPending = data.items.some(item => item.blocking && item.status !== "done");

  return (
    <SectionShell
      title="Activación inicial"
      description="Checklist ordenado y calculado por el servidor. Una instalación activada queda en modo consulta."
      {...state}
      actions={<StatusBadge label={data.statusLabel} tone={data.completed ? "success" : "warning"} />}
    >
      <Panel title="Checklist de activación" description={data.completed ? "Configuración inicial completada; edita cada dato en su sección." : "Completa los pasos bloqueantes en el orden indicado."}>
        {data.items.length === 0 ? (
          <EmptyState icon={Circle} title="Checklist no disponible" description="El adaptador debe devolver el estado ordenado del onboarding desde el servidor." />
        ) : (
          <ol className="space-y-3">
            {data.items.map((item, index) => {
              const presentation = statusPresentation[item.status];
              return (
                <li key={item.id} className="flex flex-col gap-3 rounded-lg border border-[var(--line)] p-4 sm:flex-row sm:items-center">
                  <span className={`grid size-8 shrink-0 place-items-center rounded-full ${item.status === "done" ? "bg-emerald-100 text-emerald-800" : "bg-[var(--canvas)] text-[var(--muted)]"}`} aria-hidden="true">
                    {item.status === "done" ? <Check className="size-4" /> : item.blocking && item.status === "pending" ? <LockKeyhole className="size-4" /> : <span className="text-xs font-semibold">{index + 1}</span>}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-medium text-[var(--ink)]">{item.title}</h3>
                      <StatusBadge label={presentation.label} tone={presentation.tone} />
                      {!item.blocking ? <StatusBadge label="No bloquea" tone="neutral" /> : null}
                    </div>
                    <p className="mt-1 text-xs leading-5 text-[var(--muted)]">{item.description}</p>
                  </div>
                  {!data.completed && item.status === "current" && item.targetSection ? (
                    <Button type="button" variant="outline" className="border-[var(--line)] bg-white" onClick={() => onNavigate(item.targetSection!)}>
                      Configurar <ChevronRight aria-hidden="true" />
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}
      </Panel>
      {!data.completed ? (
        <div className="grid gap-5 lg:grid-cols-2">
          <Panel title="Contingencia sin impresora" description="Requiere motivo y queda asentada en auditoría; no desactiva ninguna regla en el cliente.">
            <div className="space-y-4">
              <Label htmlFor="no-printer-reason">Motivo</Label>
              <Textarea id="no-printer-reason" rows={3} value={reason} onChange={event => setReason(event.target.value)} className={controlClassName} />
              <ConfirmAction
                trigger={<Button type="button" variant="outline" className="border-[var(--line)] bg-white" disabled={data.noPrinterMode || reason.trim().length === 0}><Ban aria-hidden="true" />{data.noPrinterMode ? "Modo sin impresora activo" : "Activar modo Solo KDS"}</Button>}
                title="Activar modo sin impresora"
                description="El servidor registrará el motivo y reevaluará el checklist. Esta acción no imprime ni modifica estados desde el navegador."
                confirmLabel="Activar y auditar"
                successMessage="Modo sin impresora actualizado."
                destructive={false}
                onConfirm={context => onEnableNoPrinterMode(reason, context)}
              />
            </div>
          </Panel>
          <Panel title="Finalizar activación" description="El servidor sólo confirmará si todos los pasos bloqueantes están resueltos.">
            <p className="mb-4 text-sm leading-6 text-[var(--muted)]">Al completar, el PIN inicial desechable se purga y se liberan los módulos operativos.</p>
            {action.error ? <p role="alert" className="mb-3 text-sm text-[var(--accent-dark)]">{action.error}</p> : null}
            {hasBlockingPending ? <p className="mb-3 text-xs text-[var(--muted)]">Resuelve primero los pasos bloqueantes pendientes.</p> : null}
            <Button type="button" className="bg-[var(--pine)] text-white" disabled={action.hasPending || hasBlockingPending} onClick={() => void action.execute("complete", onComplete, "Activación inicial completada.")}>
              <Check aria-hidden="true" /> Completar activación
            </Button>
          </Panel>
        </div>
      ) : null}
    </SectionShell>
  );
}
