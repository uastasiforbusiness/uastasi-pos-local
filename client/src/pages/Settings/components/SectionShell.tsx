import type { ReactNode } from "react";
import { AlertCircle } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

interface SectionShellProps {
  title: string;
  description: string;
  actions?: ReactNode;
  isLoading?: boolean;
  error?: string | null;
  children: ReactNode;
}

export function SectionShell({
  title,
  description,
  actions,
  isLoading,
  error,
  children,
}: SectionShellProps) {
  return (
    <section aria-labelledby="settings-section-title" className="space-y-5">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
        <div className="space-y-2">
          <h2
            id="settings-section-title"
            tabIndex={-1}
            className="text-2xl font-semibold tracking-tight text-[var(--ink)] outline-none"
          >
            {title}
          </h2>
          <p className="max-w-3xl text-sm leading-6 text-[var(--muted)]">{description}</p>
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
      </div>
      {error ? (
        <Alert variant="destructive" className="border-[var(--rose)] bg-white">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>No se pudo cargar la sección</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {isLoading ? (
        <div aria-label="Cargando configuración" className="space-y-4">
          <Skeleton className="h-36 w-full bg-[var(--canvas)]" />
          <Skeleton className="h-64 w-full bg-[var(--canvas)]" />
        </div>
      ) : (
        children
      )}
    </section>
  );
}

interface PanelProps {
  title: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function Panel({ title, description, actions, children, className }: PanelProps) {
  return (
    <Card className={`gap-0 border-[var(--line)] bg-white py-0 shadow-none ${className ?? ""}`}>
      <CardHeader className="border-b border-[var(--line)] px-5 py-4 [.border-b]:pb-4">
        <CardTitle className="text-base text-[var(--ink)]">{title}</CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
        {actions ? <div className="col-start-2 row-span-2 row-start-1 self-center">{actions}</div> : null}
      </CardHeader>
      <CardContent className="px-5 py-5">{children}</CardContent>
    </Card>
  );
}
