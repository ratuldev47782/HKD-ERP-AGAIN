'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Boxes, ClipboardCheck, ClipboardList, FileText, FlaskConical, LayoutDashboard, Loader2, LogOut, Menu, PackageCheck, PanelLeftClose, PanelLeftOpen, Route, Ruler, Shirt, ShoppingBag, ShoppingCart, Truck, Users, X } from 'lucide-react';

export const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

// Must match ADMIN_ROLES in backend/controllers/userControllers/userController.js
export const ADMIN_ROLES = ['Admin'];
export const isAdminRole = (role = '') => ADMIN_ROLES.some((admin) => admin.toLowerCase() === String(role).toLowerCase());
export const isAdminUser = (user) => isAdminRole(user?.work?.role);

/* ---------- navigation ---------- */
const GROUPS = [
  { id: 'main', links: [{ href: '/', label: 'Dashboard', icon: LayoutDashboard }] },
  {
    id: 'dev',
    title: 'Development Pages',
    links: [
      { href: '/rd-style-list', label: 'R&D Style List', icon: FlaskConical },
      { href: '/bom-registration', label: 'Development BOM', icon: ClipboardList },
      { href: '/purchase-order', label: 'Material POs', icon: ShoppingCart },
      { href: '/material-receiving-store', label: 'Material Receiving Store', icon: PackageCheck },
      { href: '/stock-management', label: 'Stock Management', icon: Boxes },
      { href: '/development-order-tracking', label: 'Order Tracking', icon: Route },
    ],
  },
  {
    id: 'sales',
    title: 'Sales Pages',
    links: [
      { href: '/sales-style-list', label: 'Style List', icon: Shirt },
      { href: '/booking-bom', label: 'Booking / BOM', icon: ClipboardCheck },
    ],
  },
  {
    id: 'mc',
    title: 'MC Pages',
    links: [
      { href: '/mc-purchase-order', label: 'MC Purchase Orders', icon: ShoppingBag },
      { href: '/mc-material-receiving-store', label: 'MC Material Receiving Store', icon: PackageCheck },
      { href: '/mc-stock-management', label: 'MC Stock Management', icon: Boxes },
      { href: '/mc-order-tracking', label: 'MC Order Tracking', icon: Truck },
    ],
  },
  {
    id: 'cutting',
    title: 'Cutting Department',
    links: [{ href: '/cutting-requisition', label: 'Cutting Requisition', icon: ClipboardList }],
  },
  {
    id: 'cad-sample',
    title: 'CAD Sample Development',
    links: [
      { href: '/cad-tackpack', label: 'Sample Progress', icon: FileText },
      { href: '/cad-material-requisition', label: 'Material Requisition', icon: ClipboardList },
    ],
  },
  {
    id: 'cad-bulk',
    title: 'CAD Bulk Production',
    links: [{ href: '/cad-bom', label: 'CAD BOM', icon: Ruler }],
  },
];
const ADMIN_LINKS = [{ href: '/users', label: 'Manage users', icon: Users }];

const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700/40';
const COLLAPSE_KEY = 'erp_sidebar_collapsed';
const initials = (username = '') => username.slice(0, 2).toUpperCase();

/* ---------- CAD notifications ---------- */
// Unread new Techpack versions + unread "materials in-house", checked every 2 minutes.
function useCadNotices(user) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!user?.id) return undefined;
    let alive = true;
    const check = async () => {
      try {
        const res = await fetch(`${API_URL}/api/cad/status`, { headers: { 'x-user-id': user.id } });
        if (!res.ok) return;
        const { records = [] } = await res.json();
        const total = records.reduce((n, { status: s }) => {
          const latest = Math.max(0, ...s.versions.map((v) => v.version));
          return n + (latest > s.seenVersion ? 1 : 0) + (s.materialReadyAt && !s.materialSeen ? 1 : 0);
        }, 0);
        if (alive) setCount(total);
      } catch {
        /* server unreachable: keep the last count */
      }
    };
    check();
    const timer = setInterval(check, 120000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [user]);
  return count;
}

/* ---------- sidebar ---------- */
function Sidebar({ user, isAdmin, onSignOut, signingOut, collapsed, onToggle, open, setOpen }) {
  const pathname = usePathname();
  const cadCount = useCadNotices(user);
  const hideWhenCollapsed = collapsed ? 'md:hidden' : '';

  const renderLink = ({ href, label, icon: LinkIcon }) => {
    const active = href === '/' ? pathname === '/' : pathname.startsWith(href);
    const badge = href === '/cad-tackpack' ? cadCount : 0;
    const name = badge ? `${label}, ${badge} new notification${badge === 1 ? '' : 's'}` : label;
    return (
      <Link
        key={href}
        href={href}
        onClick={() => setOpen(false)}
        aria-current={active ? 'page' : undefined}
        aria-label={name}
        title={collapsed ? name : undefined}
        className={`relative flex items-center gap-2.5 rounded-md border-l-2 px-3 py-2 text-sm font-medium ${focus} ${collapsed ? 'md:justify-center md:px-2' : ''} ${
          active ? 'border-teal-800 bg-zinc-50 text-teal-900' : 'border-transparent text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900'
        }`}
      >
        <LinkIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className={`truncate ${hideWhenCollapsed}`}>{label}</span>
        {badge ? (
          <span className={`ml-auto rounded-full bg-amber-700 px-1.5 text-[11px] font-semibold leading-4 text-white ${collapsed ? 'md:absolute md:right-0 md:top-0' : ''}`}>
            {badge > 99 ? '99+' : badge}
          </span>
        ) : null}
      </Link>
    );
  };

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label="Open menu" className={`fixed left-3 top-3 z-30 rounded-md border border-zinc-300 bg-white p-2 text-zinc-700 hover:bg-zinc-50 md:hidden ${focus}`}>
        <Menu className="h-4 w-4" aria-hidden="true" />
      </button>
      {open ? <div className="fixed inset-0 z-30 bg-zinc-900/40 md:hidden" onClick={() => setOpen(false)} aria-hidden="true" /> : null}

      <aside className={`fixed inset-y-0 left-0 z-40 flex w-60 flex-col border-r border-zinc-300 bg-white transition-[width,transform] duration-200 md:static md:translate-x-0 motion-reduce:transition-none ${collapsed ? 'md:w-16' : 'md:w-60'} ${open ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className={`flex items-center justify-between gap-3 border-b border-zinc-200 px-4 py-3 ${collapsed ? 'md:flex-col md:justify-center md:gap-2 md:px-2' : ''}`}>
          <div className="flex min-w-0 items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/HKD_LOGO.png" alt="HKD logo" className="h-9 w-9 shrink-0 object-contain" />
            <div className={`min-w-0 ${hideWhenCollapsed}`}>
              <p className="truncate text-sm font-semibold text-zinc-900">HKD Outdoor</p>
              <p className="text-xs text-zinc-500">HKD ERP Suite</p>
            </div>
          </div>
          <button type="button" onClick={onToggle} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!collapsed} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} className={`hidden rounded-md p-1.5 text-zinc-500 hover:bg-zinc-50 hover:text-zinc-900 md:block ${focus}`}>
            {collapsed ? <PanelLeftOpen className="h-4 w-4" aria-hidden="true" /> : <PanelLeftClose className="h-4 w-4" aria-hidden="true" />}
          </button>
          <button type="button" onClick={() => setOpen(false)} aria-label="Close menu" className={`rounded-md p-1.5 text-zinc-500 hover:bg-zinc-50 md:hidden ${focus}`}>
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto overflow-x-hidden p-3">
          {GROUPS.map((group) => (
            <nav key={group.id} aria-label={group.title || 'Main'} className={group.title ? 'mt-4 space-y-1 border-t border-zinc-200 pt-3' : 'space-y-1'}>
              {group.title ? <p className={`px-3 pb-1 text-xs font-medium text-zinc-500 ${hideWhenCollapsed}`}>{group.title}</p> : null}
              {group.links.map(renderLink)}
            </nav>
          ))}
        </div>

        {isAdmin ? (
          <nav className="space-y-1 border-t border-zinc-200 p-3" aria-label="Administration">
            {ADMIN_LINKS.map(renderLink)}
          </nav>
        ) : null}

        <div className="border-t border-zinc-200 p-3">
          <div className={`flex items-center gap-3 px-1 pb-3 ${collapsed ? 'md:justify-center md:px-0' : ''}`}>
            <div title={collapsed ? user?.username : undefined} className="flex h-9 w-9 flex-none items-center justify-center rounded-md border border-zinc-300 bg-zinc-100 text-xs font-semibold text-zinc-500">
              {initials(user?.username)}
            </div>
            <div className={`min-w-0 ${hideWhenCollapsed}`}>
              <p className="truncate text-sm font-semibold text-zinc-900">{user?.username}</p>
              <p className="truncate text-xs text-zinc-500">{user?.work?.role || '—'}</p>
            </div>
          </div>
          <button type="button" onClick={onSignOut} disabled={signingOut} aria-label="Sign out" title={collapsed ? 'Sign out' : undefined} className={`flex w-full items-center justify-center gap-2 rounded-md border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-60 ${focus} ${collapsed ? 'md:px-0' : ''}`}>
            {signingOut ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <LogOut className="h-4 w-4" aria-hidden="true" />}
            <span className={hideWhenCollapsed}>{signingOut ? 'Signing out…' : 'Sign out'}</span>
          </button>
        </div>
      </aside>
    </>
  );
}

/* ---------- shell ---------- */
/** Usage: <AppShell>{({ user, isAdmin }) => <YourPage />}</AppShell> */
export default function AppShell({ children }) {
  const router = useRouter();
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(true);
  const [signingOut, setSigningOut] = useState(false);
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    const stored = window.localStorage.getItem('erp_user');
    if (!stored) {
      router.replace('/login');
      return;
    }
    try {
      setUser(JSON.parse(stored));
      setChecking(false);
    } catch {
      window.localStorage.removeItem('erp_user');
      router.replace('/login');
    }
  }, [router]);

  // Restored after mount: reading it during render would break hydration.
  useEffect(() => {
    try {
      setCollapsed(window.localStorage.getItem(COLLAPSE_KEY) === '1');
    } catch {
      /* storage unavailable: stay expanded */
    }
  }, []);

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(COLLAPSE_KEY, next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const signOut = () => {
    setSigningOut(true);
    window.localStorage.removeItem('erp_user');
    router.replace('/login');
  };

  return (
    <div className="flex h-screen bg-zinc-100 text-zinc-900">
      <Sidebar user={user} isAdmin={isAdminUser(user)} onSignOut={signOut} signingOut={signingOut} collapsed={collapsed} onToggle={toggleCollapsed} open={open} setOpen={setOpen} />
      <div className="flex min-w-0 flex-1 flex-col">
        <main className="flex-1 overflow-auto p-4 pt-16 md:p-5 md:pt-5">
          {checking ? (
            <div className="flex items-center gap-2 px-1 text-sm text-zinc-500">
              <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              Checking your login…
            </div>
          ) : null}
          {!checking && user ? children({ user, isAdmin: isAdminUser(user) }) : null}
        </main>
      </div>
    </div>
  );
}