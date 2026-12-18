import { ChefHat, ClipboardList, Plus, UsersRound } from "lucide-react";
import { useMemo, useState } from "react";
import { formatMoney, roundHalfUp } from "@shared/money";
import { ROLES, type Employee, type Role } from "@shared/types";
import { Metric, SectionIntro } from "@/components/pos/Primitives";
import { newCommandId } from "@/lib/commandId";
import {
  centsToPesosInput,
  formatDateTime,
  minutesSince,
  parsePesosToCents,
  ROLE_LABELS,
} from "@/lib/posFormat";
import { trpc } from "@/lib/trpc";

type EmployeeFormState = {
  id: string | null;
  name: string;
  role: Role;
  rate: string;
  pin: string;
};

const EMPTY_FORM: EmployeeFormState = { id: null, name: "", role: "waiter", rate: "0", pin: "" };

export default function StaffView({ notify }: { notify: (message: string) => void }) {
  const employeesQuery = trpc.employees.list.useQuery({}, { retry: false });
  const attendanceQuery = trpc.employees.attendance.list.useQuery({}, { retry: false });
  const utils = trpc.useUtils();

  const createEmployee = trpc.employees.create.useMutation();
  const updateEmployee = trpc.employees.update.useMutation();
  const deactivateEmployee = trpc.employees.deactivate.useMutation();
  const resetPin = trpc.employees.pin.reset.useMutation();

  const employees = useMemo(() => employeesQuery.data ?? [], [employeesQuery.data]);
  const attendance = useMemo(() => attendanceQuery.data ?? [], [attendanceQuery.data]);
  const activeRecords = attendance.filter(record => !record.checkOut);
  const activeEmployeeIds = new Set(activeRecords.map(record => record.employeeId));

  const [form, setForm] = useState<EmployeeFormState>(EMPTY_FORM);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);

  function beginCreate() {
    setForm(EMPTY_FORM);
    setShowForm(true);
  }

  function beginEdit(employee: Employee) {
    setForm({
      id: employee.id,
      name: employee.name,
      role: employee.role,
      rate: centsToPesosInput(employee.rateCentsPerHour),
      pin: "",
    });
    setShowForm(true);
  }

  async function saveEmployee() {
    if (!form.name.trim()) return notify("Indica el nombre del empleado.");
    if (!form.id && !/^\d{4}$/.test(form.pin)) return notify("El PIN debe tener cuatro dígitos.");
    if (form.id && form.pin && !/^\d{4}$/.test(form.pin)) {
      return notify("El nuevo PIN debe tener cuatro dígitos.");
    }
    const rateCentsPerHour = parsePesosToCents(form.rate || "0");
    if (rateCentsPerHour === null) return notify("La tarifa por hora no es válida.");
    setBusy(true);
    try {
      if (form.id) {
        await updateEmployee.mutateAsync({
          commandId: newCommandId(),
          id: form.id,
          name: form.name.trim(),
          role: form.role,
          rateCentsPerHour,
          ...(form.pin ? { pin: form.pin } : {}),
        });
      } else {
        await createEmployee.mutateAsync({
          commandId: newCommandId(),
          name: form.name.trim(),
          role: form.role,
          pin: form.pin,
          rateCentsPerHour,
        });
      }
      setShowForm(false);
      setForm(EMPTY_FORM);
      await utils.invalidate();
      notify("Personal actualizado. El PIN se conserva si se dejó vacío.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "No se pudo guardar el empleado.");
    } finally {
      setBusy(false);
    }
  }

  async function removeEmployee(employee: Employee) {
    if (!window.confirm(`¿Dar de baja a ${employee.name}?`)) return;
    setBusy(true);
    try {
      await deactivateEmployee.mutateAsync({ commandId: newCommandId(), id: employee.id });
      await utils.invalidate();
      notify("Empleado dado de baja.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "No se pudo dar de baja al empleado.");
    } finally {
      setBusy(false);
    }
  }

  async function resetEmployeePin(employee: Employee) {
    if (!window.confirm(`¿Restablecer el PIN de ${employee.name}?`)) return;
    setBusy(true);
    try {
      const result = await resetPin.mutateAsync({ commandId: newCommandId(), id: employee.id });
      await utils.invalidate();
      notify(`Nuevo PIN de ${employee.name}: ${result.newPin}`);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "No se pudo restablecer el PIN.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="section-stack">
      <div className="section-action-head">
        <SectionIntro
          eyebrow="Equipo"
          title="Personal y asistencia"
          description="Crea usuarios, restablece PINes sin exponerlos en listados y consulta los fichajes del turno."
        />
        <button className="primary-button compact" onClick={beginCreate}>
          <Plus size={16} /> Nuevo empleado
        </button>
      </div>

      <div className="metric-grid">
        <Metric label="En turno ahora" value={String(activeEmployeeIds.size)} icon={<UsersRound />} />
        <Metric label="Registros" value={String(attendance.length)} icon={<ClipboardList />} />
        <Metric
          label="Empleados activos"
          value={String(employees.filter(employee => employee.active).length)}
          icon={<ChefHat />}
        />
        <Metric
          label="Tarifa media"
          value={
            employees.length
              ? `${formatMoney(
                  roundHalfUp(
                    employees.reduce((total, employee) => total + employee.rateCentsPerHour, 0) /
                      employees.length,
                  ),
                )}/h`
              : "—"
          }
          icon={<UsersRound />}
        />
      </div>

      {showForm && (
        <section className="product-form panel-card">
          <div className="form-grid">
            <label>
              Nombre
              <input
                className="field-control"
                value={form.name}
                onChange={event => setForm({ ...form, name: event.target.value })}
              />
            </label>
            <label>
              Rol
              <select
                className="field-control"
                value={form.role}
                onChange={event => setForm({ ...form, role: event.target.value as Role })}
              >
                {ROLES.map(role => (
                  <option key={role} value={role}>
                    {ROLE_LABELS[role]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Tarifa por hora
              <input
                className="field-control"
                value={form.rate}
                onChange={event => setForm({ ...form, rate: event.target.value })}
                inputMode="decimal"
              />
            </label>
            <label>
              {form.id ? "Nuevo PIN (opcional)" : "PIN de 4 dígitos"}
              <input
                className="field-control"
                value={form.pin}
                onChange={event =>
                  setForm({ ...form, pin: event.target.value.replace(/\D/g, "").slice(0, 4) })
                }
                inputMode="numeric"
                type="password"
              />
            </label>
          </div>
          <div className="form-button-row">
            <button className="outline-button" onClick={() => setShowForm(false)}>
              Cancelar
            </button>
            <button className="primary-button compact" disabled={busy} onClick={() => void saveEmployee()}>
              {form.id ? "Guardar empleado" : "Crear empleado"}
            </button>
          </div>
        </section>
      )}

      <div className="personal-layout">
        <section className="panel-card">
          <h3>Resumen por empleado</h3>
          <div className="staff-list">
            {employees.map(employee => (
              <div key={employee.id}>
                <div className="staff-avatar">{employee.name.charAt(0)}</div>
                <p>
                  <b>{employee.name}</b>
                  <small>
                    {ROLE_LABELS[employee.role]} · {formatMoney(employee.rateCentsPerHour)}/h
                  </small>
                </p>
                <span className={activeEmployeeIds.has(employee.id) ? "online-tag" : "offline-tag"}>
                  {employee.active ? (activeEmployeeIds.has(employee.id) ? "En turno" : "Fuera") : "Inactivo"}
                </span>
                <button className="tiny-button" onClick={() => beginEdit(employee)}>
                  Editar
                </button>
                <button className="tiny-button" disabled={busy} onClick={() => void resetEmployeePin(employee)}>
                  PIN
                </button>
                {employee.active && (
                  <button
                    className="tiny-button danger"
                    disabled={busy}
                    onClick={() => void removeEmployee(employee)}
                  >
                    Baja
                  </button>
                )}
              </div>
            ))}
            {!employees.length && <p className="muted-copy">Aún no hay empleados registrados.</p>}
          </div>
        </section>
        <section className="panel-card">
          <h3>Últimas asistencias</h3>
          <div className="attendance-list">
            {attendance.slice(0, 20).map(record => (
              <div key={record.id}>
                <p>
                  <b>{record.employeeName}</b>
                  <small>Entrada {formatDateTime(record.checkIn)}</small>
                </p>
                <span>
                  {record.checkOut
                    ? `Salida ${formatDateTime(record.checkOut)}`
                    : `En curso · ${minutesSince(record.checkIn)}`}
                </span>
              </div>
            ))}
            {!attendance.length && <p className="muted-copy">Sin fichajes registrados.</p>}
          </div>
        </section>
      </div>
    </div>
  );
}
