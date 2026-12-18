import type { LucideIcon } from "lucide-react";
import {
  BarChart3,
  Bike,
  Blocks,
  BookOpen,
  Building2,
  ClipboardCheck,
  CreditCard,
  DatabaseBackup,
  LayoutGrid,
  Network,
  Printer,
  ScrollText,
  ShieldCheck,
  Users,
  WalletCards,
} from "lucide-react";

export type SettingsSectionId =
  | "business"
  | "profile"
  | "onboarding"
  | "tables"
  | "staff"
  | "catalog"
  | "printers"
  | "delivery"
  | "payments"
  | "security"
  | "cash"
  | "audit"
  | "reports"
  | "network"
  | "backups";

export interface SettingsNavigationItem {
  id: SettingsSectionId;
  number: number;
  label: string;
  icon: LucideIcon;
}

export interface SettingsNavigationGroup {
  id: string;
  label: string;
  items: SettingsNavigationItem[];
}

export const settingsNavigation: SettingsNavigationGroup[] = [
  {
    id: "A",
    label: "Negocio e identidad",
    items: [
      { id: "business", number: 1, label: "Negocio", icon: Building2 },
      { id: "profile", number: 2, label: "Perfil y módulos activos", icon: Blocks },
      { id: "onboarding", number: 3, label: "Activación inicial", icon: ClipboardCheck },
    ],
  },
  {
    id: "B",
    label: "Operación",
    items: [
      { id: "tables", number: 4, label: "Mesas y zonas", icon: LayoutGrid },
      { id: "staff", number: 5, label: "Personal", icon: Users },
      { id: "catalog", number: 6, label: "Catálogo", icon: BookOpen },
      { id: "printers", number: 7, label: "Impresoras y ruteo", icon: Printer },
      { id: "delivery", number: 8, label: "Delivery", icon: Bike },
      { id: "payments", number: 9, label: "Pagos", icon: CreditCard },
    ],
  },
  {
    id: "C",
    label: "Control",
    items: [
      { id: "security", number: 10, label: "Sesiones y seguridad", icon: ShieldCheck },
      { id: "cash", number: 11, label: "Caja y turnos", icon: WalletCards },
      { id: "audit", number: 12, label: "Auditoría", icon: ScrollText },
      { id: "reports", number: 13, label: "Reportes", icon: BarChart3 },
    ],
  },
  {
    id: "D",
    label: "Infraestructura",
    items: [
      { id: "network", number: 14, label: "Red y servidor", icon: Network },
      { id: "backups", number: 15, label: "Respaldos", icon: DatabaseBackup },
    ],
  },
];
