import { BarChart3, Download, ReceiptText, ShieldAlert, ShoppingBag, WalletCards } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { formatMoney } from "@shared/money";
import type { Role } from "@shared/types";
import { Metric, MoneyBar, SectionIntro } from "@/components/pos/Primitives";
import { formatDateTime, PAYMENT_LABELS } from "@/lib/posFormat";
import { trpc } from "@/lib/trpc";

function useDebouncedValue<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

function downloadCsvFile(file: { fileUrl: string; fileName: string; csv?: string }) {
  if (typeof document === "undefined") return;
  const anchor = document.createElement("a");
  let objectUrl: string | null = null;
  if (file.csv !== undefined) {
    objectUrl = URL.createObjectURL(new Blob([file.csv], { type: "text/csv;charset=utf-8" }));
    anchor.href = objectUrl;
  } else {
    anchor.href = file.fileUrl;
  }
  anchor.download = file.fileName;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  if (objectUrl) setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
}

const paymentOptions = [
  { value: "", label: "Todos los métodos" },
  { value: "cash", label: "Efectivo" },
  { value: "card", label: "Tarjeta" },
  { value: "transfer", label: "Transferencia" },
  { value: "mixed", label: "Pago mixto" },
];

export default function ReportsView({ role }: { role: Role }) {
  const isAdmin = role === "admin";
  const utils = trpc.useUtils();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [shiftId, setShiftId] = useState("");
  const [cashierId, setCashierId] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("");
  const [page, setPage] = useState(1);
  const [fraudPage, setFraudPage] = useState(1);
  const [auditPage, setAuditPage] = useState(1);
  const [selectedEntryIds, setSelectedEntryIds] = useState<string[] | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const debounced = useDebouncedValue({ from, to, shiftId, cashierId, paymentMethod, isAdmin });
  useEffect(() => {
    setPage(1);
    setFraudPage(1);
    setAuditPage(1);
  }, [debounced.from, debounced.to, debounced.shiftId, debounced.cashierId, debounced.paymentMethod, debounced.isAdmin]);

  const baseFilters = useMemo(() => {
    const filters: {
      from?: string;
      to?: string;
      shiftId?: string;
      cashierId?: string;
      paymentMethod?: "cash" | "card" | "transfer" | "mixed";
    } = {};
    if (debounced.from) filters.from = debounced.from;
    if (debounced.to) filters.to = debounced.to;
    if (isAdmin && debounced.shiftId) filters.shiftId = debounced.shiftId;
    if (isAdmin && debounced.cashierId) filters.cashierId = debounced.cashierId;
    if (debounced.paymentMethod) {
      filters.paymentMethod = debounced.paymentMethod as "cash" | "card" | "transfer" | "mixed";
    }
    return filters;
  }, [debounced, isAdmin]);

  const shiftOptionsQuery = trpc.reports.shift.list.useQuery(undefined, { retry: false });
  const salesQuery = trpc.reports.sales.list.useQuery(
    { ...baseFilters, page, pageSize: 50 },
    { retry: false },
  );
  const fraudQuery = trpc.reports.admin.fraudSignals.list.useQuery(
    { from: baseFilters.from, to: baseFilters.to, page: fraudPage, pageSize: 50 },
    { enabled: isAdmin, retry: false },
  );
  const auditQuery = trpc.reports.admin.audit.list.useQuery(
    { from: baseFilters.from, to: baseFilters.to, page: auditPage, pageSize: 50 },
    { enabled: isAdmin, retry: false },
  );
  const drillQuery = trpc.reports.admin.fraudSignals.entries.useQuery(
    { ids: selectedEntryIds ?? [] },
    { enabled: isAdmin && Boolean(selectedEntryIds?.length), retry: false },
  );

  const report = salesQuery.data;
  const pagination = report?.pagination;
  const shiftOptions = shiftOptionsQuery.data;

  async function exportCsv(dataset: "sales" | "payments" | "products" | "cash" | "audit" | "fraud") {
    setExportError(null);
    try {
      if (dataset === "audit") {
        const file = await utils.reports.admin.audit.csv.fetch({ from: baseFilters.from, to: baseFilters.to });
        downloadCsvFile(file);
        return;
      }
      if (dataset === "fraud") {
        const file = await utils.reports.admin.fraudSignals.csv.fetch({ from: baseFilters.from, to: baseFilters.to });
        downloadCsvFile(file);
        return;
      }
      const file = await utils.reports.sales.csv.fetch({ ...baseFilters, dataset });
      downloadCsvFile(file);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : "No se pudo exportar el CSV.");
    }
  }

  return (
    <div className="section-stack">
      <SectionIntro
        eyebrow="Cierre operativo"
        title="Ventas y reportes"
        description="Indicadores de solo lectura calculados por el servidor desde ventas confirmadas, ledger y asistencia. El cajero solo consulta su turno actual."
      />

      <section className="panel-card" aria-label="Filtros de reportes">
        <h3>Filtros</h3>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">
            Desde
            <input className="rounded-lg border border-[var(--line)] bg-white px-3 py-2 text-sm text-[var(--ink)]" type="date" value={from} onChange={event => setFrom(event.target.value)} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">
            Hasta
            <input className="rounded-lg border border-[var(--line)] bg-white px-3 py-2 text-sm text-[var(--ink)]" type="date" value={to} onChange={event => setTo(event.target.value)} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">
            Método de pago
            <select className="rounded-lg border border-[var(--line)] bg-white px-3 py-2 text-sm text-[var(--ink)]" value={paymentMethod} onChange={event => setPaymentMethod(event.target.value)}>
              {paymentOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          {isAdmin ? (
            <>
              <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">
                Turno
                <select className="rounded-lg border border-[var(--line)] bg-white px-3 py-2 text-sm text-[var(--ink)]" value={shiftId} onChange={event => setShiftId(event.target.value)}>
                  <option value="">Todos los turnos</option>
                  {(shiftOptions?.shifts ?? []).map(shift => (
                    <option key={shift.id} value={shift.id}>{shift.code} · {formatDateTime(shift.openedAt)}</option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">
                Cajero
                <select className="rounded-lg border border-[var(--line)] bg-white px-3 py-2 text-sm text-[var(--ink)]" value={cashierId} onChange={event => setCashierId(event.target.value)}>
                  <option value="">Todos los cajeros</option>
                  {(shiftOptions?.cashiers ?? []).map(cashier => (
                    <option key={cashier.id} value={cashier.id}>{cashier.name}</option>
                  ))}
                </select>
              </label>
            </>
          ) : (
            <p className="muted-copy">Cajero: reportes limitados a tu turno abierto actual.</p>
          )}
        </div>
      </section>

      {report ? (
        <>
          <div className="metric-grid report-metrics">
            <Metric label="Ingresos" value={formatMoney(report.revenueCents)} icon={<WalletCards />} />
            <Metric label="Órdenes / tickets" value={String(report.salesCount)} icon={<ShoppingBag />} />
            <Metric label="Ticket promedio" value={formatMoney(report.averageTicketCents)} icon={<ReceiptText />} />
            <Metric label={report.approximateProfitLabel} value={formatMoney(report.approximateProfitCents)} icon={<BarChart3 />} />
          </div>
          <p className="muted-copy" title={report.profitDisclaimer}>{report.profitDisclaimer}</p>
          <p className="muted-copy">
            {report.shift
              ? `Turno ${report.shift.code} · ${formatDateTime(report.window.from)} → ${formatDateTime(report.window.to)}`
              : `Ventana ${formatDateTime(report.window.from)} → ${formatDateTime(report.window.to)}${isAdmin ? "" : " · Sin turno abierto propio"}`}
          </p>

          <div className="flex flex-wrap gap-2">
            <button type="button" className="tiny-button inline-flex items-center gap-1" onClick={() => void exportCsv("sales")}><Download size={13} /> Ventas CSV</button>
            <button type="button" className="tiny-button inline-flex items-center gap-1" onClick={() => void exportCsv("payments")}><Download size={13} /> Métodos CSV</button>
            <button type="button" className="tiny-button inline-flex items-center gap-1" onClick={() => void exportCsv("products")}><Download size={13} /> Productos CSV</button>
            <button type="button" className="tiny-button inline-flex items-center gap-1" onClick={() => void exportCsv("cash")}><Download size={13} /> Corte de caja CSV</button>
          </div>
          {exportError ? <p role="alert" className="text-sm text-[var(--accent-dark)]">{exportError}</p> : null}

          <div className="report-layout">
            <section className="panel-card revenue-card">
              <h3>Composición de ingresos</h3>
              <div className="report-bars">
                <MoneyBar label="Ingresos" valueCents={report.revenueCents} maxCents={Math.max(report.revenueCents, 1)} color="var(--accent)" />
                <MoneyBar label="Costo de productos" valueCents={report.productCostCents} maxCents={Math.max(report.revenueCents, 1)} color="var(--sun)" />
                <MoneyBar label="Costo laboral aproximado" valueCents={report.labor.costCents} maxCents={Math.max(report.revenueCents, 1)} color="var(--rose)" />
                <MoneyBar label={report.approximateProfitLabel} valueCents={Math.max(0, report.approximateProfitCents)} maxCents={Math.max(report.revenueCents, 1)} color="var(--ink)" />
              </div>
              <p className="muted-copy">{report.labor.disclaimer}</p>
            </section>

            <section className="panel-card">
              <h3>Ventas por método de pago</h3>
              <div className="movement-list">
                {report.byPaymentMethod.map(item => (
                  <div key={item.method}>
                    <span className="movement-type in">{item.label}</span>
                    <p>
                      {formatMoney(item.amountCents)}
                      <small>{item.count} venta(s)</small>
                    </p>
                  </div>
                ))}
                {!report.byPaymentMethod.length && <p className="muted-copy">Sin pagos en el rango.</p>}
              </div>
            </section>
          </div>

          <div className="report-layout">
            <section className="panel-card">
              <h3>Ventas por categoría</h3>
              <div className="movement-list">
                {report.byCategory.map(item => (
                  <div key={item.categoryId}>
                    <span className="movement-type out">{item.qty} u.</span>
                    <p>
                      {item.categoryName}
                      <small>Ingresos {formatMoney(item.revenueCents)} · costo {formatMoney(item.costCents)}</small>
                    </p>
                  </div>
                ))}
                {!report.byCategory.length && <p className="muted-copy">Sin categorías vendidas en el rango.</p>}
              </div>
            </section>

            <section className="panel-card">
              <h3>Top productos vendidos</h3>
              <div className="movement-list">
                {report.topProducts.map(item => (
                  <div key={item.productId}>
                    <span className="movement-type in">{item.qty} u.</span>
                    <p>
                      {item.name}
                      <small>{item.categoryName} · ingresos {formatMoney(item.revenueCents)}</small>
                    </p>
                  </div>
                ))}
                {!report.topProducts.length && <p className="muted-copy">Sin productos vendidos en el rango.</p>}
              </div>
            </section>
          </div>

          <section className="panel-card">
            <h3>Corte de caja</h3>
            {report.cashSummary ? (
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div><dt className="muted-copy">Turno</dt><dd>{report.cashSummary.shiftCode} ({report.cashSummary.status === "open" ? "Abierto" : "Cerrado"})</dd></div>
                <div><dt className="muted-copy">Fondo inicial</dt><dd>{formatMoney(report.cashSummary.openingFloatCents)}</dd></div>
                <div><dt className="muted-copy">Efectivo esperado</dt><dd>{formatMoney(report.cashSummary.expectedCashCents)}</dd></div>
                <div><dt className="muted-copy">Efectivo contado</dt><dd>{report.cashSummary.countedCashCents === null ? "Pendiente de corte" : formatMoney(report.cashSummary.countedCashCents)}</dd></div>
                <div><dt className="muted-copy">Diferencia</dt><dd>{report.cashSummary.differenceCents === null ? "—" : formatMoney(report.cashSummary.differenceCents)}</dd></div>
                <div><dt className="muted-copy">Movimientos</dt><dd>Entradas {formatMoney(report.cashSummary.movementsInCents)} · salidas {formatMoney(report.cashSummary.movementsOutCents)}</dd></div>
              </dl>
            ) : (
              <p className="muted-copy">Selecciona un turno para ver su corte de caja.</p>
            )}
          </section>

          <section className="panel-card">
            <h3>Ventas del rango</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--line)] text-[var(--muted)]">
                    <th className="py-2 pr-3">Folio</th>
                    <th className="py-2 pr-3">Fecha</th>
                    <th className="py-2 pr-3">Cajero</th>
                    <th className="py-2 pr-3">Método</th>
                    <th className="py-2 text-right">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {report.sales.map(sale => (
                    <tr key={sale.id} className="border-b border-[var(--line)]/60">
                      <td className="py-2 pr-3 font-semibold">{sale.code}</td>
                      <td className="py-2 pr-3">{formatDateTime(sale.createdAt)}</td>
                      <td className="py-2 pr-3">{sale.employeeId}</td>
                      <td className="py-2 pr-3">{PAYMENT_LABELS[sale.paymentMethod]}</td>
                      <td className="py-2 text-right">{formatMoney(sale.totalCents)}</td>
                    </tr>
                  ))}
                  {!report.sales.length && (
                    <tr><td colSpan={5} className="py-3 muted-copy">Sin ventas para los filtros seleccionados.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            {pagination && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted)]">
                <span>Página {pagination.page} de {Math.max(1, pagination.totalPages)} · {pagination.total} venta(s)</span>
                <div className="flex gap-2">
                  <button type="button" className="tiny-button" disabled={pagination.page <= 1} onClick={() => setPage(current => Math.max(1, current - 1))}>Anterior</button>
                  <button type="button" className="tiny-button" disabled={!pagination.hasMore} onClick={() => setPage(current => current + 1)}>Siguiente</button>
                </div>
              </div>
            )}
          </section>
        </>
      ) : (
        <p className="muted-copy">{salesQuery.error ? salesQuery.error.message : "Cargando reporte operativo…"}</p>
      )}

      {isAdmin && (
        <>
          <section className="panel-card" aria-label="Señales de fraude">
            <h3 className="flex items-center gap-2"><ShieldAlert size={16} /> Señales de fraude</h3>
            {fraudQuery.data ? (
              !fraudQuery.data.enabled ? (
                <p className="muted-copy">Las señales de fraude están desactivadas en Configuración → Reportes.</p>
              ) : (
                <>
                  <p className="muted-copy">{fraudQuery.data.total} señal(es) en el rango · umbrales: diferencia de caja {fraudQuery.data.thresholds.cashDifferencePercent}% o {formatMoney(fraudQuery.data.thresholds.cashDifferenceCents)}; descuento {fraudQuery.data.thresholds.maxDiscountPercent}% o {formatMoney(fraudQuery.data.thresholds.maxDiscountCents)}</p>
                  <div className="audit-list">
                    {fraudQuery.data.signals.map(signal => (
                      <div key={signal.id}>
                        <span>{formatDateTime(signal.createdAt)} · {signal.severity}</span>
                        <p>
                          <b>{signal.title}</b>
                          <small>{signal.description} · {signal.actorName}</small>
                          <button type="button" className="tiny-button mt-1" onClick={() => setSelectedEntryIds(signal.entryIds)}>Ver entradas ({signal.entryIds.length})</button>
                        </p>
                      </div>
                    ))}
                    {!fraudQuery.data.signals.length && <p className="muted-copy">Sin señales de fraude en el rango.</p>}
                  </div>
                  {fraudQuery.data.total > fraudQuery.data.pageSize && (
                    <div className="mt-3 flex items-center justify-between text-xs text-[var(--muted)]">
                      <span>Página {fraudQuery.data.page} de {fraudQuery.data.totalPages}</span>
                      <div className="flex gap-2">
                        <button type="button" className="tiny-button" disabled={fraudQuery.data.page <= 1} onClick={() => setFraudPage(current => Math.max(1, current - 1))}>Anterior</button>
                        <button type="button" className="tiny-button" disabled={fraudQuery.data.page >= fraudQuery.data.totalPages} onClick={() => setFraudPage(current => current + 1)}>Siguiente</button>
                      </div>
                    </div>
                  )}
                  <button type="button" className="tiny-button mt-3 inline-flex items-center gap-1" onClick={() => void exportCsv("fraud")}><Download size={13} /> Señales CSV</button>
                </>
              )
            ) : (
              <p className="muted-copy">{fraudQuery.error ? fraudQuery.error.message : "Cargando señales de fraude…"}</p>
            )}
          </section>

          {selectedEntryIds && (
            <section className="panel-card" aria-label="Detalle de entradas de auditoría">
              <div className="flex items-center justify-between gap-3">
                <h3>Entradas de auditoría de la señal ({selectedEntryIds.length})</h3>
                <button type="button" className="tiny-button" onClick={() => setSelectedEntryIds(null)}>Cerrar detalle</button>
              </div>
              {drillQuery.data ? (
                <div className="audit-list">
                  {drillQuery.data.map(entry => (
                    <div key={entry.id}>
                      <span>{formatDateTime(entry.createdAt)}</span>
                      <p>
                        <b>{entry.module}/{entry.action}</b> · {entry.detail ?? entry.entity}
                        <small>{entry.actorName}{entry.reason ? ` · motivo: ${entry.reason}` : ""}</small>
                      </p>
                    </div>
                  ))}
                  {!drillQuery.data.length && <p className="muted-copy">No se encontraron entradas para esta señal.</p>}
                </div>
              ) : (
                <p className="muted-copy">{drillQuery.error ? drillQuery.error.message : "Cargando entradas…"}</p>
              )}
            </section>
          )}

          <section className="panel-card" aria-label="Auditoría">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3>Auditoría</h3>
              <button type="button" className="tiny-button inline-flex items-center gap-1" onClick={() => void exportCsv("audit")}><Download size={13} /> Exportar auditoría CSV</button>
            </div>
            {auditQuery.data ? (
              <>
                <p className="muted-copy">{auditQuery.data.total} evento(s) · página {auditQuery.data.page} de {Math.max(1, auditQuery.data.totalPages)}</p>
                <div className="audit-list">
                  {auditQuery.data.entries.map(entry => (
                    <div key={entry.id}>
                      <span>{formatDateTime(entry.createdAt)}</span>
                      <p>
                        <b>{entry.module}/{entry.action}</b> · {entry.detail ?? entry.entity}
                        <small>{entry.actorName}</small>
                      </p>
                    </div>
                  ))}
                  {!auditQuery.data.entries.length && <p className="muted-copy">Sin eventos de auditoría en el rango.</p>}
                </div>
                {auditQuery.data.total > auditQuery.data.pageSize && (
                  <div className="mt-3 flex items-center justify-end gap-2">
                    <button type="button" className="tiny-button" disabled={auditQuery.data.page <= 1} onClick={() => setAuditPage(current => Math.max(1, current - 1))}>Anterior</button>
                    <button type="button" className="tiny-button" disabled={auditQuery.data.page >= auditQuery.data.totalPages} onClick={() => setAuditPage(current => current + 1)}>Siguiente</button>
                  </div>
                )}
              </>
            ) : (
              <p className="muted-copy">{auditQuery.error ? auditQuery.error.message : "Cargando auditoría…"}</p>
            )}
          </section>
        </>
      )}
    </div>
  );
}
