import { BellRing, LogOut, Menu, Soup } from "lucide-react";
import type { ReactNode } from "react";
import type { Role } from "@shared/types";
import { ROLE_LABELS } from "@/lib/posFormat";
import type { PosViewKey } from "@/lib/posNavigation";

export type ShellNavItem = {
  key: PosViewKey;
  label: string;
  icon: ReactNode;
};

export default function PosShellLayout({
  navItems,
  activeView,
  title,
  role,
  employeeName,
  connected,
  menuOpen,
  toast,
  onToggleMenu,
  onNavigate,
  onLogout,
  children,
}: {
  navItems: ShellNavItem[];
  activeView: PosViewKey;
  title: string;
  role: Role;
  employeeName: string;
  connected: boolean;
  menuOpen: boolean;
  toast: string;
  onToggleMenu: () => void;
  onNavigate: (view: PosViewKey) => void;
  onLogout: () => void;
  children: ReactNode;
}) {
  return (
    <div className="pos-shell">
      <aside className={`side-nav ${menuOpen ? "open" : ""}`}>
        <div className="brand-block">
          <div className="brand-mark">
            <Soup size={22} />
          </div>
          <div>
            <strong>Uastasi</strong>
            <small>POS LOCAL</small>
          </div>
        </div>
        <div className="side-section-label">Operación</div>
        <nav>
          {navItems.map(item => (
            <button
              key={item.key}
              className={`nav-item ${activeView === item.key ? "active" : ""}`}
              onClick={() => onNavigate(item.key)}
              aria-label={item.label}
              title={item.label}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
        <div className="server-status">
          <span className={connected ? "signal on" : "signal"} />
          <div>
            <b>{connected ? "Servidor local" : "Sin conexión"}</b>
            <small>{connected ? "Sincronización activa" : "Revisa el servidor o la red"}</small>
          </div>
        </div>
        <button className="logout-button" onClick={onLogout}>
          <LogOut size={17} /> Cerrar sesión
        </button>
      </aside>
      <div className="content-area">
        <header className="top-header">
          <button className="mobile-menu" onClick={onToggleMenu} aria-label="Abrir navegación">
            <Menu size={22} />
          </button>
          <div>
            <p className="eyebrow">{ROLE_LABELS[role]} · Estación local</p>
            <h1>{title}</h1>
          </div>
          <div className="operator-block">
            <div className="operator-avatar">{employeeName.charAt(0)}</div>
            <div>
              <b>{employeeName}</b>
              <small>{ROLE_LABELS[role]}</small>
            </div>
            <span
              className={connected ? "live-dot" : "live-dot offline"}
              title={connected ? "Sincronizado" : "Desconectado"}
            />
          </div>
        </header>
        <main className="page-content">{children}</main>
      </div>
      {toast && (
        <div className="toast-message">
          <BellRing size={17} />
          {toast}
        </div>
      )}
    </div>
  );
}
