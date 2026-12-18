import { BarChart3, ReceiptText, ShoppingBag, WalletCards } from "lucide-react";
import { formatMoney } from "@shared/money";
import type { Role } from "@shared/types";
import { Metric, MoneyBar, SectionIntro } from "@/components/pos/Primitives";
import { formatDateTime, PAYMENT_LABELS } from "@/lib/posFormat";
import { trpc } from "@/lib/trpc";

export default function ReportsView({ role }: { role: Role }) {
  const reportQuery = trpc.reports.operational.list.useQuery(undefined, { retry: false });
  const salesQuery = trpc.sales.list.useQuery({ limit: 12 }, { retry: false });
  const auditQuery = trpc.reports.audit.list.useQuery(
    { limit: 50 },
    { enabled: role === "admin", retry: false },
  );

  const report = reportQuery.data;
  const sales = salesQuery.data ?? [];
  const audit = auditQuery.data;

  return (
    <div className="section-stack">
      <SectionIntro
        eyebrow="Cierre operativo"
        title="Ventas y reportes"
        description="Indicadores de solo lectura calculados por el servidor desde ventas confirmadas, ledger y asistencia."
      />
      {report ? (
        <>
          <div className="metric-grid report-metrics">
            <Metric label="Ingresos" value={formatMoney(report.revenueCents)} icon={<WalletCards />} />
            <Metric label="Órdenes" value={String(report.salesCount)} icon={<ShoppingBag />} />
            <Metric
              label="Ticket promedio"
              value={formatMoney(report.averageTicketCents)}
              icon={<ReceiptText />}
            />
            <Metric
              label={report.approximateProfitLabel}
              value={formatMoney(report.approximateProfitCents)}
              icon={<BarChart3 />}
            />
          </div>
          <p className="muted-copy">{report.profitDisclaimer}</p>
          <div className="report-layout">
            <section className="panel-card revenue-card">
              <h3>Composición de ingresos</h3>
              <div className="report-bars">
                <MoneyBar
                  label="Ingresos"
                  valueCents={report.revenueCents}
                  maxCents={Math.max(report.revenueCents, 1)}
                  color="var(--accent)"
                />
                <MoneyBar
                  label="Costo de productos"
                  valueCents={report.productCostCents}
                  maxCents={Math.max(report.revenueCents, 1)}
                  color="var(--sun)"
                />
                <MoneyBar
                  label="Costo laboral aproximado"
                  valueCents={report.labor.costCents}
                  maxCents={Math.max(report.revenueCents, 1)}
                  color="var(--rose)"
                />
                <MoneyBar
                  label={report.approximateProfitLabel}
                  valueCents={Math.max(0, report.approximateProfitCents)}
                  maxCents={Math.max(report.revenueCents, 1)}
                  color="var(--ink)"
                />
              </div>
              <p className="muted-copy">{report.labor.disclaimer}</p>
              <p className="muted-copy">
                Ventana: {formatDateTime(report.window.from)} → {formatDateTime(report.window.to)}
              </p>
            </section>
            <section className="panel-card">
              <h3>Últimas ventas</h3>
              <div className="sales-list">
                {sales.map(sale => (
                  <div key={sale.id}>
                    <p>
                      <b>{sale.code}</b>
                      <small>
                        {formatDateTime(sale.createdAt)} · {PAYMENT_LABELS[sale.paymentMethod]}
                      </small>
                    </p>
                    <div className="sale-actions">
                      <b>{formatMoney(sale.totalCents)}</b>
                    </div>
                  </div>
                ))}
                {!sales.length && <p className="muted-copy">Aún no hay ventas cobradas.</p>}
              </div>
            </section>
          </div>
          <section className="panel-card">
            <h3>Stock bajo</h3>
            <div className="movement-list">
              {report.lowStock.map(item => (
                <div key={item.productId}>
                  <span className="movement-type out">Alerta</span>
                  <p>
                    {item.name}
                    <small>
                      Stock {item.stock} · mínimo {item.minStock}
                    </small>
                  </p>
                </div>
              ))}
              {!report.lowStock.length && <p className="muted-copy">Sin alertas de stock.</p>}
            </div>
          </section>
        </>
      ) : (
        <p className="muted-copy">
          {reportQuery.error ? reportQuery.error.message : "Cargando reporte operativo…"}
        </p>
      )}

      {role === "admin" && (
        <section className="panel-card">
          <h3>Auditoría y antifraude</h3>
          {audit ? (
            <>
              <p className="muted-copy">
                {audit.total} eventos · generado {formatDateTime(audit.generatedAt)}
              </p>
              <div className="audit-list">
                {audit.entries.map(entry => (
                  <div key={entry.id}>
                    <span>{formatDateTime(entry.createdAt)}</span>
                    <p>
                      <b>
                        {entry.module}/{entry.action}
                      </b>{" "}
                      · {entry.detail ?? entry.entity}
                      <small>{entry.actorName}</small>
                    </p>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <p className="muted-copy">
              {auditQuery.error ? auditQuery.error.message : "Cargando auditoría…"}
            </p>
          )}
        </section>
      )}
    </div>
  );
}
