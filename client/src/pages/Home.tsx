import {
  BarChart3,
  Boxes,
  ChefHat,
  MapPinned,
  PackagePlus,
  Settings2,
  ShoppingBag,
  Truck,
  UsersRound,
  WalletCards,
} from "lucide-react";
import { useEffect, useState } from "react";
import LoginScreen from "@/components/pos/LoginScreen";
import PosShellLayout, { type ShellNavItem } from "@/components/pos/PosShellLayout";
import { usePosSession, type PosSession } from "@/hooks/usePosSession";
import { usePosToast } from "@/hooks/usePosToast";
import {
  VIEW_LABELS,
  allowedViewsForRole,
  defaultViewForRole,
  type PosViewKey,
} from "@/lib/posNavigation";
import { snapshotSettings } from "@/lib/posSnapshot";
import CatalogView from "./Catalog";
import CashView from "./Cash";
import DeliveryView from "./Delivery";
import InventoryView from "./Inventory";
import KdsView from "./Kds";
import PosView from "./Pos";
import ReportsView from "./Reports";
import SettingsRoute from "./Settings/SettingsRoute";
import StaffView from "./Staff";
import TablesView from "./Tables";

const NAV_ICONS: Record<PosViewKey, ShellNavItem["icon"]> = {
  pos: <ShoppingBag />,
  tables: <MapPinned />,
  kds: <ChefHat />,
  delivery: <Truck />,
  cash: <WalletCards />,
  catalog: <PackagePlus />,
  inventory: <Boxes />,
  staff: <UsersRound />,
  reports: <BarChart3 />,
  settings: <Settings2 />,
};

export default function Home() {
  const { session, snapshot, connected, sessionMessage, kdsFallbackNotice, login, logout, refreshSnapshot } =
    usePosSession();
  const { toast, notify } = usePosToast();

  useEffect(() => {
    if (kdsFallbackNotice) notify(kdsFallbackNotice.message);
  }, [kdsFallbackNotice, notify]);
  const [view, setView] = useState<PosViewKey>("pos");
  const [menuOpen, setMenuOpen] = useState(false);
  const [posTableId, setPosTableId] = useState<string | null>(null);

  if (!session) {
    return <LoginScreen connected={connected} message={sessionMessage} onSubmit={login} />;
  }

  const activeSession: PosSession = session;
  const role = activeSession.employee.role;
  const settings = snapshotSettings(snapshot);
  const allowedViews = allowedViewsForRole(role, settings);
  const activeView = allowedViews.includes(view)
    ? view
    : allowedViews[0] ?? defaultViewForRole(role);
  const navItems: ShellNavItem[] = allowedViews.map(key => ({
    key,
    label: VIEW_LABELS[key],
    icon: NAV_ICONS[key],
  }));

  function go(next: PosViewKey) {
    setView(next);
    setMenuOpen(false);
  }

  async function handleLogout() {
    setMenuOpen(false);
    setPosTableId(null);
    setView("pos");
    await logout();
  }

  function renderView() {
    switch (activeView) {
      case "pos":
        return (
          <PosView
            snapshot={snapshot}
            notify={notify}
            initialTableId={posTableId}
            onTableChange={setPosTableId}
          />
        );
      case "tables":
        return (
          <TablesView
            role={role}
            notify={notify}
            onOpenTable={tableId => {
              setPosTableId(tableId);
              go("pos");
            }}
          />
        );
      case "kds":
        return <KdsView snapshot={snapshot} notify={notify} />;
      case "delivery":
        return (
          <DeliveryView
            session={activeSession}
            snapshot={snapshot}
            notify={notify}
            refreshSnapshot={refreshSnapshot}
          />
        );
      case "cash":
        return <CashView notify={notify} />;
      case "catalog":
        return (
          <CatalogView
            snapshot={snapshot}
            notify={notify}
            refreshSnapshot={refreshSnapshot}
            onOpenInventory={() => go("inventory")}
          />
        );
      case "inventory":
        return (
          <InventoryView notify={notify} />
        );
      case "staff":
        return <StaffView notify={notify} />;
      case "reports":
        return <ReportsView role={role} />;
      case "settings":
        // Solo admin puede tener esta vista (ver early return antes del shell).
        return null;
    }
  }

  // Configuración es una pantalla completa con su propia navegación lateral:
  // se renderiza fuera del shell del POS para no duplicar sidebars ni headers.
  if (activeView === "settings" && role === "admin") {
    return (
      <SettingsRoute
        sessionLabel={`${activeSession.employee.name} · Administrador`}
        onExit={() => go("pos")}
      />
    );
  }

  return (
    <PosShellLayout
      navItems={navItems}
      activeView={activeView}
      title={VIEW_LABELS[activeView]}
      role={role}
      employeeName={activeSession.employee.name}
      connected={connected}
      menuOpen={menuOpen}
      toast={toast}
      onToggleMenu={() => setMenuOpen(open => !open)}
      onNavigate={go}
      onLogout={() => void handleLogout()}
    >
      {renderView()}
    </PosShellLayout>
  );
}
