import { useState } from "react";
import { Clock3, Pencil, Plus, Trash2, Users } from "lucide-react";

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

export interface EmployeeForm {
  id?: string;
  name: string;
  role: string;
  pin: string;
  hourlyRateCents: number;
  startDate: string;
}

export interface EmployeeRow extends EmployeeForm {
  active: boolean;
  roleLabel: string;
}

export interface AttendanceCorrectionForm {
  id: string;
  checkInAt: string;
  checkOutAt: string;
  reason: string;
}

export interface AttendanceRow extends AttendanceCorrectionForm {
  employeeName: string;
  open: boolean;
  checkInLabel: string;
  checkOutLabel: string;
}

export interface StaffSectionProps extends SectionState {
  data: {
    employees: EmployeeRow[];
    roles: Array<{ id: string; label: string }>;
    attendance: AttendanceRow[];
  };
  onSaveEmployee: SettingsMutation<EmployeeForm>;
  onDeactivateEmployee: (id: string, context: CommandContext) => void | Promise<void>;
  onCorrectAttendance: SettingsMutation<AttendanceCorrectionForm>;
}

const newEmployee: EmployeeForm = { name: "", role: "", pin: "", hourlyRateCents: 0, startDate: "" };
const noCorrection: AttendanceCorrectionForm = { id: "", checkInAt: "", checkOutAt: "", reason: "" };

export function StaffSection({ data, onSaveEmployee, onDeactivateEmployee, onCorrectAttendance, isSaving, ...state }: StaffSectionProps) {
  const [employee, setEmployee] = useState<EmployeeForm>(newEmployee);
  const [correction, setCorrection] = useState<AttendanceCorrectionForm>(noCorrection);
  const employeeForm = useSectionForm(employee, onSaveEmployee, { successMessage: "Empleado guardado.", externalPending: isSaving });
  const correctionForm = useSectionForm(correction, onCorrectAttendance, { successMessage: "Asistencia corregida y auditada.", externalPending: isSaving });

  return (
    <SectionShell title="Personal" description="Empleados, roles y asistencia. Los PINs son campos de sólo escritura y nunca se muestran en listados." {...state}>
      <Tabs defaultValue="employees" className="gap-4">
        <TabsList className="bg-[var(--canvas)]"><TabsTrigger value="employees">Empleados</TabsTrigger><TabsTrigger value="attendance">Asistencia</TabsTrigger></TabsList>
        <TabsContent value="employees" className="space-y-5">
          <Panel title={employee.id ? "Editar empleado" : "Nuevo empleado"} description="Para conservar el PIN durante una edición, deja el campo vacío." actions={employee.id ? <Button type="button" variant="ghost" size="sm" onClick={() => setEmployee(newEmployee)}><Plus /> Nuevo</Button> : undefined}>
            <form {...employeeForm.formProps} className="space-y-5">
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <FormField id="employee-name" label="Nombre" required error={employeeForm.fieldErrors.name}><Input id="employee-name" name="name" required maxLength={120} value={employeeForm.draft.name} onChange={event => employeeForm.update({ name: event.target.value })} className={controlClassName} /></FormField>
                <FormField id="employee-role" label="Rol" required>
                  <Select value={employeeForm.draft.role} onValueChange={role => employeeForm.update({ role })}><SelectTrigger id="employee-role" className={`${controlClassName} w-full`}><SelectValue placeholder="Selecciona rol" /></SelectTrigger><SelectContent>{data.roles.map(role => <SelectItem key={role.id} value={role.id}>{role.label}</SelectItem>)}</SelectContent></Select>
                  <input name="role" required value={employeeForm.draft.role} onChange={() => undefined} className="sr-only" tabIndex={-1} aria-hidden="true" />
                </FormField>
                <FormField id="employee-pin" label={employee.id ? "Nuevo PIN (opcional)" : "PIN de 4 dígitos"} required={!employee.id} error={employeeForm.fieldErrors.pin} description="Se transmite sólo al comando; no se almacena en esta vista."><Input id="employee-pin" name="pin" type="password" inputMode="numeric" autoComplete="new-password" required={!employee.id} pattern="[0-9]{4}" maxLength={4} value={employeeForm.draft.pin} onChange={event => employeeForm.update({ pin: event.target.value })} className={controlClassName} /></FormField>
                <FormField id="employee-rate" label="Tarifa por hora (centavos)" description="Entero MXN; el formateo y cálculo laboral ocurren fuera de la UI."><Input id="employee-rate" name="hourlyRateCents" type="number" min={0} step={1} value={employeeForm.draft.hourlyRateCents} onChange={event => employeeForm.update({ hourlyRateCents: event.target.valueAsNumber })} className={controlClassName} /></FormField>
                <FormField id="employee-start" label="Fecha de ingreso"><Input id="employee-start" name="startDate" type="date" value={employeeForm.draft.startDate} onChange={event => employeeForm.update({ startDate: event.target.value })} className={controlClassName} /></FormField>
              </div>
              <SaveBar dirty={employeeForm.dirty} disabled={!employeeForm.isValid} isSaving={employeeForm.pending} error={employeeForm.error} onReset={employeeForm.reset} />
            </form>
          </Panel>
          <Panel title="Directorio" description="Incluye altas y bajas lógicas; ninguna columna contiene PIN o hash.">
            {data.employees.length === 0 ? <EmptyState icon={Users} title="Sin empleados" description="Registra el personal de caja, producción, servicio y reparto." /> : <Table>
              <TableHeader><TableRow><TableHead>Nombre</TableHead><TableHead>Rol</TableHead><TableHead>Estado</TableHead><TableHead className="text-right">Acciones</TableHead></TableRow></TableHeader>
              <TableBody>{data.employees.map(item => <TableRow key={item.id}><TableCell className="font-medium">{item.name}</TableCell><TableCell>{item.roleLabel}</TableCell><TableCell><StatusBadge label={item.active ? "Activo" : "Inactivo"} tone={item.active ? "success" : "neutral"} /></TableCell><TableCell><div className="flex justify-end gap-1"><Button type="button" variant="ghost" size="sm" onClick={() => setEmployee({ ...item, pin: "" })}><Pencil /> Editar</Button>{item.active && item.id ? <ConfirmAction trigger={<Button type="button" variant="ghost" size="sm" className="text-[var(--accent-dark)]"><Trash2 /> Dar de baja</Button>} title={`Dar de baja a ${item.name}`} description="El servidor cerrará primero cualquier fichaje abierto y conservará el historial." confirmLabel="Dar de baja" successMessage="Empleado dado de baja." onConfirm={context => onDeactivateEmployee(item.id!, context)} /> : null}</div></TableCell></TableRow>)}</TableBody>
            </Table>}
          </Panel>
        </TabsContent>
        <TabsContent value="attendance" className="space-y-5">
          {correction.id ? <Panel title="Corregir asistencia" description="Toda corrección exige motivo y se envía como asiento auditado.">
            <form {...correctionForm.formProps} className="space-y-5"><div className="grid gap-4 md:grid-cols-3"><FormField id="attendance-in" label="Entrada corregida"><Input id="attendance-in" name="checkInAt" type="datetime-local" value={correctionForm.draft.checkInAt} onChange={event => correctionForm.update({ checkInAt: event.target.value })} className={controlClassName} /></FormField><FormField id="attendance-out" label="Salida corregida"><Input id="attendance-out" name="checkOutAt" type="datetime-local" value={correctionForm.draft.checkOutAt} onChange={event => correctionForm.update({ checkOutAt: event.target.value })} className={controlClassName} /></FormField><FormField id="attendance-reason" label="Motivo" required error={correctionForm.fieldErrors.reason}><Input id="attendance-reason" name="reason" required maxLength={300} value={correctionForm.draft.reason} onChange={event => correctionForm.update({ reason: event.target.value })} className={controlClassName} /></FormField></div><SaveBar dirty={correctionForm.dirty} disabled={!correctionForm.isValid} isSaving={correctionForm.pending} error={correctionForm.error} onReset={correctionForm.reset} /></form>
          </Panel> : null}
          <Panel title="Fichajes" description="El idle timeout no cierra fichajes; su estado llega resuelto desde Personal.">
            {data.attendance.length === 0 ? <EmptyState icon={Clock3} title="Sin fichajes" description="Los fichajes aparecerán cuando el personal inicie y cierre sesión." /> : <Table><TableHeader><TableRow><TableHead>Empleado</TableHead><TableHead>Entrada</TableHead><TableHead>Salida</TableHead><TableHead>Estado</TableHead><TableHead className="text-right">Acción</TableHead></TableRow></TableHeader><TableBody>{data.attendance.map(item => <TableRow key={item.id}><TableCell className="font-medium">{item.employeeName}</TableCell><TableCell>{item.checkInLabel}</TableCell><TableCell>{item.checkOutLabel || "—"}</TableCell><TableCell><StatusBadge label={item.open ? "Abierto" : "Cerrado"} tone={item.open ? "info" : "neutral"} /></TableCell><TableCell className="text-right"><Button type="button" size="sm" variant="ghost" onClick={() => setCorrection({ id: item.id, checkInAt: item.checkInAt, checkOutAt: item.checkOutAt, reason: "" })}><Pencil /> Corregir</Button></TableCell></TableRow>)}</TableBody></Table>}
          </Panel>
        </TabsContent>
      </Tabs>
    </SectionShell>
  );
}
