import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Menu, Settings2, ShieldCheck } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

import { useSettingsNavigation } from "./hooks/useSettingsNavigation";
import { settingsNavigation, type SettingsSectionId } from "./navigation";
import {
  AuditSection,
  BackupsSection,
  BusinessSection,
  CashSection,
  CatalogSection,
  DeliverySection,
  NetworkSection,
  OnboardingSection,
  PaymentsSection,
  PrintersSection,
  PrintersSectionConnected,
  ProfileSection,
  ReportsSection,
  SecuritySection,
  StaffSection,
  TablesSection,
  type AuditSectionProps,
  type BackupsSectionProps,
  type BusinessSectionProps,
  type CashSectionProps,
  type CatalogSectionProps,
  type DeliverySectionProps,
  type NetworkSectionProps,
  type OnboardingSectionProps,
  type PaymentsSectionProps,
  type PrintersSectionProps,
  type ProfileSectionProps,
  type ReportsSectionProps,
  type SecuritySectionProps,
  type StaffSectionProps,
  type TablesSectionProps,
} from "./sections";

export interface SettingsSectionAdapters {
  business: BusinessSectionProps;
  profile: ProfileSectionProps;
  onboarding: Omit<OnboardingSectionProps, "onNavigate">;
  tables: TablesSectionProps;
  staff: StaffSectionProps;
  catalog: CatalogSectionProps;
  printers: PrintersSectionProps;
  delivery: DeliverySectionProps;
  payments: PaymentsSectionProps;
  security: SecuritySectionProps;
  cash: CashSectionProps;
  audit: AuditSectionProps;
  reports: ReportsSectionProps;
  network: NetworkSectionProps;
  backups: BackupsSectionProps;
}

export interface SettingsPageProps {
  /** Cada entrada conecta una query y sus mutaciones tRPC; no hay datos semilla en la página. */
  sections: SettingsSectionAdapters;
  activeSection?: SettingsSectionId;
  defaultSection?: SettingsSectionId;
  onSectionChange?: (section: SettingsSectionId) => void;
  sessionLabel?: string;
  onExit?: () => void;
}

interface NavigationProps {
  selected: SettingsSectionId;
  onSelect: (section: SettingsSectionId) => void;
}

function SettingsNavigation({ selected, onSelect }: NavigationProps) {
  function handleKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
    const currentIndex = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (currentIndex < 0 || buttons.length === 0) return;
    event.preventDefault();
    const nextIndex =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? buttons.length - 1
          : event.key === "ArrowDown"
            ? (currentIndex + 1) % buttons.length
            : (currentIndex - 1 + buttons.length) % buttons.length;
    buttons[nextIndex]?.focus();
  }
  return (
    <nav aria-label="Secciones de configuración" onKeyDown={handleKeyDown} className="space-y-5 px-3 py-5">
      {settingsNavigation.map(group => (
        <div key={group.id}>
          <h2 className="mb-2 px-3 text-[10px] font-bold uppercase tracking-[0.16em] text-white/55">
            {group.id} · {group.label}
          </h2>
          <ul className="space-y-1">
            {group.items.map(item => {
              const Icon = item.icon;
              const active = item.id === selected;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    aria-current={active ? "page" : undefined}
                    aria-label={`${item.number}. ${item.label}`}
                    tabIndex={0}
                    onClick={() => onSelect(item.id)}
                    className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--pine)] ${active ? "bg-white/12 font-semibold text-white shadow-[inset_3px_0_0_var(--accent)]" : "text-white/72 hover:bg-white/8 hover:text-white"}`}
                  >
                    <Icon className="size-4 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 flex-1 leading-4">{item.number}. {item.label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function NavigationBrand() {
  return (
    <div className="flex items-center gap-3 border-b border-white/10 px-6 py-6">
      <span className="grid size-10 place-items-center rounded-xl bg-[var(--accent)] text-white"><Settings2 className="size-5" aria-hidden="true" /></span>
      <div><p className="text-sm font-semibold text-white">Configuración</p><p className="mt-0.5 text-[10px] uppercase tracking-wider text-white/55">Uastasi POS Local</p></div>
    </div>
  );
}

export default function SettingsPage({
  sections,
  activeSection,
  defaultSection,
  onSectionChange,
  sessionLabel = "Sesión de administrador",
  onExit,
}: SettingsPageProps) {
  const { selectedSection, selectSection } = useSettingsNavigation({ activeSection, defaultSection, onSectionChange });
  const [mobileOpen, setMobileOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const previousSection = useRef(selectedSection);
  const activeItem = settingsNavigation.flatMap(group => group.items).find(item => item.id === selectedSection);

  useEffect(() => {
    if (previousSection.current === selectedSection) return;
    previousSection.current = selectedSection;
    scrollRef.current?.scrollTo({ top: 0 });
    scrollRef.current?.querySelector<HTMLElement>("#settings-section-title")?.focus({ preventScroll: true });
  }, [selectedSection]);

  function navigate(section: SettingsSectionId) {
    selectSection(section);
    setMobileOpen(false);
  }

  function renderSection() {
    switch (selectedSection) {
      case "business": return <BusinessSection {...sections.business} />;
      case "profile": return <ProfileSection {...sections.profile} />;
      case "onboarding": return <OnboardingSection {...sections.onboarding} onNavigate={navigate} />;
      case "tables": return <TablesSection {...sections.tables} />;
      case "staff": return <StaffSection {...sections.staff} />;
      case "catalog": return <CatalogSection {...sections.catalog} />;
      case "printers": return <PrintersSectionConnected {...sections.printers} />;
      case "delivery": return <DeliverySection {...sections.delivery} />;
      case "payments": return <PaymentsSection {...sections.payments} />;
      case "security": return <SecuritySection {...sections.security} />;
      case "cash": return <CashSection {...sections.cash} />;
      case "audit": return <AuditSection {...sections.audit} />;
      case "reports": return <ReportsSection {...sections.reports} />;
      case "network": return <NetworkSection {...sections.network} />;
      case "backups": return <BackupsSection {...sections.backups} />;
    }
  }

  return (
    <div
      className="h-dvh overflow-hidden bg-[var(--paper)] text-[var(--ink)]"
      onKeyDown={event => {
        if (event.key === "Escape" && mobileOpen) setMobileOpen(false);
      }}
    >
      <a href="#settings-content" className="fixed left-4 top-3 z-[100] -translate-y-20 rounded-md bg-white px-4 py-2 text-sm font-medium text-[var(--pine)] shadow-lg transition-transform focus:translate-y-0">Saltar al contenido</a>
      <div className="grid h-full lg:grid-cols-[288px_minmax(0,1fr)]">
        <aside className="sticky top-0 hidden h-dvh flex-col bg-[var(--pine)] lg:flex">
          <NavigationBrand />
          <ScrollArea className="min-h-0 flex-1"><SettingsNavigation selected={selectedSection} onSelect={navigate} /></ScrollArea>
          <div className="border-t border-white/10 p-5"><div className="flex items-center gap-2 text-xs text-white/70"><ShieldCheck className="size-4 text-emerald-300" aria-hidden="true" /> Acceso exclusivo de administrador</div></div>
        </aside>
        <div ref={scrollRef} id="settings-content" tabIndex={-1} className="h-dvh overflow-y-auto outline-none">
          <header className="sticky top-0 z-20 flex min-h-[72px] items-center justify-between gap-4 border-b border-[var(--line)] bg-[var(--paper)]/95 px-4 py-3 backdrop-blur sm:px-6 lg:px-8">
            <div className="flex min-w-0 items-center gap-3">
              <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
                <SheetTrigger asChild><Button type="button" variant="outline" size="icon" className="border-[var(--line)] bg-white lg:hidden" aria-label="Abrir navegación de configuración"><Menu /></Button></SheetTrigger>
                <SheetContent side="left" className="w-[300px] gap-0 border-0 bg-[var(--pine)] p-0 text-white">
                  <SheetHeader className="sr-only"><SheetTitle>Configuración</SheetTitle><SheetDescription>Navegación de las quince secciones administrativas</SheetDescription></SheetHeader>
                  <NavigationBrand />
                  <ScrollArea className="min-h-0 flex-1"><SettingsNavigation selected={selectedSection} onSelect={navigate} /></ScrollArea>
                </SheetContent>
              </Sheet>
              <div className="min-w-0"><p className="text-[10px] font-bold uppercase tracking-[0.14em] text-[var(--accent-dark)]">Administración</p><h1 className="truncate text-lg font-semibold tracking-tight">{activeItem?.label ?? "Configuración"}</h1></div>
            </div>
            <div className="flex items-center gap-3"><span className="hidden text-xs text-[var(--muted)] sm:inline">{sessionLabel}</span>{onExit ? <Button type="button" variant="ghost" size="sm" onClick={onExit}><ArrowLeft /> Volver al POS</Button> : null}</div>
          </header>
          <main aria-label="Contenido de configuración" className="mx-auto max-w-[1440px] p-4 sm:p-6 lg:p-8">{renderSection()}</main>
        </div>
      </div>
    </div>
  );
}
