import type { ReactNode } from "react";
import { formatMoney } from "@shared/money";

export function SectionIntro({
  eyebrow,
  title,
  description,
}: {
  eyebrow: string;
  title: string;
  description: string;
}) {
  return (
    <div className="section-intro">
      <p className="eyebrow">{eyebrow}</p>
      <h2>{title}</h2>
      <p>{description}</p>
    </div>
  );
}

export function Metric({
  label,
  value,
  icon,
}: {
  label: string;
  value: string;
  icon: ReactNode;
}) {
  return (
    <article className="metric-card">
      <span>{icon}</span>
      <div>
        <p>{label}</p>
        <b>{value}</b>
      </div>
    </article>
  );
}

export function MoneyBar({
  label,
  valueCents,
  maxCents,
  color,
}: {
  label: string;
  valueCents: number;
  maxCents: number;
  color: string;
}) {
  const safeMax = maxCents > 0 ? maxCents : 1;
  const width = Math.max(3, Math.min(100, (valueCents / safeMax) * 100));
  return (
    <div className="bar-row">
      <div>
        <span>{label}</span>
        <b>{formatMoney(valueCents)}</b>
      </div>
      <i>
        <em style={{ width: `${width}%`, background: color }} />
      </i>
    </div>
  );
}

export function LoadingPanel({ label = "Recuperando el estado del servidor local…" }: { label?: string }) {
  return (
    <div className="loading-panel">
      <span className="loading-pulse" />
      {label}
    </div>
  );
}
