import React, { useState, useEffect, useRef } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  AlarmClock,
  AlertTriangle,
  Archive,
  BadgeCheck,
  BarChart3,
  Bell,
  Bot,
  Boxes,
  Radio,
  Brain,
  Bug,
  Calendar,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Siren,
  Radar,
  FileSearch,
  ClipboardList,
  Clock,
  CreditCard,
  DollarSign,
  Download,
  FileSpreadsheet,
  FileText,
  GitBranch,
  Grid3x3,
  Handshake,
  HelpCircle,
  Hourglass,
  Network,
  Key,
  Landmark,
  LayoutDashboard,
  ListChecks,
  Loader2,
  Locate,
  LogOut,
  Mail,
  MailCheck,
  Map as MapIcon,
  MapPin,
  Menu,
  Moon,
  Palette,
  Receipt,
  Route,
  Container,
  Search,
  Settings as SettingsIcon,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  StickyNote,
  Sun,
  SunMoon,
  Tags,
  Timer,
  TrendingUp,
  Truck,
  Undo2,
  Upload,
  Users,
  Webhook,
  Wrench,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';

import { ErrorBoundary } from '../components/ErrorBoundary';
import { useCurrentUser } from '../hooks/useCurrentUser';
import { logout } from '../authFetch';
import { API_URL } from '../api';
import { Logo } from '@/components/brand/Logo';
import { OneShipMark } from '@/components/brand/OneShipMark';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

/* ── Theme mode ─────────────────────────────────────── */
function useThemeMode() {
  const [mode, setMode] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('theme-mode');
    return saved === 'light' ? 'light' : 'dark';
  });

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', mode);
    localStorage.setItem('theme-mode', mode);
  }, [mode]);

  const cycle = () => setMode(prev => (prev === 'dark' ? 'light' : 'dark'));

  const Icon = mode === 'light' ? Sun : Moon;
  const label = mode === 'light' ? 'Light' : 'Dark';

  return { cycle, Icon, label };
}

/* ── App definitions ─────────────────────────────────── */
interface NavItem {
  to: string;
  icon: LucideIcon;
  label: string;
  end?: boolean;
  badge?: string;
}

interface AppDef {
  key: string;
  icon: LucideIcon;
  label: string;
  basePath: string;
  sections: { title: string; items: NavItem[] }[];
  // If set, the app is only shown/accessible when the user holds ANY of these
  // permissions. Omitted = visible to every authenticated user (reads are open).
  requiredAnyPermission?: string[];
}

const APPS: AppDef[] = [
  {
    key: 'operations', icon: Truck, label: 'Operations', basePath: '/',
    sections: [
      { title: 'Workspace', items: [
        { to: '/', icon: LayoutDashboard, label: 'Overview', end: true },
        { to: '/shipments', icon: Truck, label: 'Shipments' },
        { to: '/orders', icon: FileText, label: 'Orders' },
        { to: '/triage/board', icon: ListChecks, label: 'Tasks & Issues' },
        { to: '/documents', icon: FileSpreadsheet, label: 'Documents' },
        { to: '/carriers', icon: Handshake, label: 'Partners & Carriers' },
      ]},
      { title: 'Intelligence', items: [
        { to: '/sla', icon: Timer, label: 'SLA & Readiness' },
        { to: '/map', icon: MapIcon, label: 'Corridor Map' },
        { to: '/agent-decisions', icon: Bot, label: 'AI Decisions' },
        { to: '/reports', icon: BarChart3, label: 'Analytics' },
      ]},
      { title: 'Governance', items: [
        { to: '/oneship/security', icon: ShieldCheck, label: 'Security & Audit' },
        { to: '/oneship/integrations', icon: Webhook, label: 'Integrations' },
        { to: '/automation-rules', icon: Zap, label: 'Automation Rules' },
      ]},
      { title: 'Network', items: [
        { to: '/customers', icon: Users, label: 'Customers' },
        { to: '/locations', icon: MapPin, label: 'Locations' },
        { to: '/lanes', icon: Route, label: 'Lanes' },
        { to: '/consolidations', icon: Container, label: 'Consolidations' },
      ]},
    ],
  },
  {
    key: 'triage', icon: Siren, label: 'Triage', basePath: '/triage',
    sections: [
      { title: 'Triage Centre', items: [
        { to: '/triage', icon: Radar, label: 'Signal Dashboard', end: true },
        { to: '/triage/board', icon: Bug, label: 'All Issues' },
        { to: '/triage/search', icon: Search, label: 'Search' },
        { to: '/triage/spot-check', icon: FileSearch, label: 'Spot Check' },
        { to: '/triage/reports', icon: BarChart3, label: 'Reports' },
      ]},
    ],
  },
  {
    key: 'reports', icon: BarChart3, label: 'Reports', basePath: '/reports',
    sections: [
      { title: 'Overview', items: [
        { to: '/reports', icon: LayoutDashboard, label: 'Dashboard', end: true },
      ]},
      { title: 'Operational', items: [
        { to: '/reports/daily', icon: Calendar, label: 'Daily Report' },
        { to: '/reports/locations', icon: MapPin, label: 'Location Activity' },
        { to: '/sla', icon: Timer, label: 'SLA Compliance' },
      ]},
      { title: 'Financial', items: [
        { to: '/finance/margin-reports', icon: TrendingUp, label: 'Margin Reports' },
        { to: '/finance/aging', icon: Hourglass, label: 'AR Aging' },
        { to: '/finance/exports', icon: Download, label: 'Export to CSV' },
      ]},
      { title: 'Documents', items: [
        { to: '/documents', icon: FileText, label: 'Documents' },
      ]},
    ],
  },
  {
    key: 'finance', icon: Landmark, label: 'Finance', basePath: '/finance',
    sections: [
      { title: 'Finance', items: [
        { to: '/finance', icon: LayoutDashboard, label: 'Dashboard', end: true },
        { to: '/finance/quotes', icon: FileSpreadsheet, label: 'Quotes' },
        { to: '/finance/invoices', icon: Receipt, label: 'Invoices' },
        { to: '/finance/carrier-invoices', icon: Truck, label: 'Carrier Invoices' },
        { to: '/finance/payments', icon: CreditCard, label: 'Record Payments' },
      ]},
      { title: 'Brokerage', items: [
        { to: '/finance/commissions', icon: DollarSign, label: 'Commissions' },
        { to: '/finance/margin-reports', icon: TrendingUp, label: 'Margin Reports' },
      ]},
      { title: 'Disputes', items: [
        { to: '/finance/queries', icon: HelpCircle, label: 'Queries & Disputes' },
        { to: '/finance/credit-notes', icon: StickyNote, label: 'Credit Notes' },
      ]},
      { title: 'Reports', items: [
        { to: '/finance/aging', icon: BarChart3, label: 'AR Aging' },
        { to: '/finance/exports', icon: Download, label: 'Export to CSV' },
      ]},
    ],
  },
  {
    key: 'quality', icon: BadgeCheck, label: 'Quality', basePath: '/quality',
    sections: [
      { title: 'Quality Centre', items: [
        { to: '/quality', icon: LayoutDashboard, label: 'Dashboard', end: true },
        { to: '/quality/summaries', icon: BarChart3, label: 'Issue Analysis' },
        { to: '/quality/capa', icon: AlertTriangle, label: 'CAPA Management' },
        { to: '/quality/sop-checklists', icon: ListChecks, label: 'SOP Checklists' },
        { to: '/quality/sop-audits', icon: ClipboardCheck, label: 'GDP Audits' },
      ]},
      { title: 'Reports', items: [
        { to: '/quality/carrier-scorecard', icon: Truck, label: 'Carrier Scorecard' },
        { to: '/quality/lane-analysis', icon: Route, label: 'Lane Analysis' },
        { to: '/quality/capa-effectiveness', icon: TrendingUp, label: 'CAPA Effectiveness' },
      ]},
    ],
  },
  {
    key: 'integrations', icon: Network, label: 'Integrations', basePath: '/integrations',
    requiredAnyPermission: ['integrations:write', 'edi:write'],
    sections: [
      { title: 'Integrations', items: [
        { to: '/integrations', icon: LayoutDashboard, label: 'Overview', end: true },
        { to: '/integrations/api-keys', icon: Key, label: 'API Keys' },
        { to: '/integrations/webhook-logs', icon: Webhook, label: 'Webhook Logs' },
        { to: '/integrations/edi', icon: Network, label: 'EDI Dashboard' },
        { to: '/integrations/edi/partners', icon: Handshake, label: 'Trading Partners' },
        { to: '/integrations/edi/logs', icon: ClipboardList, label: 'Transaction Log' },
        { to: '/integrations/edi/import', icon: Upload, label: 'EDI Import' },
        { to: '/integrations/carrier-tracking', icon: Locate, label: 'Carrier Tracking' },
        { to: '/oneship/integrations', icon: Webhook, label: 'OneShip Integrations' },
        { to: '/oneship/security', icon: ShieldCheck, label: 'Security & Audit' },
      ]},
    ],
  },
  {
    key: 'admin', icon: Shield, label: 'Admin', basePath: '/settings',
    requiredAnyPermission: ['settings:write', 'users:write', 'roles:write'],
    sections: [
      { title: 'Settings', items: [
        { to: '/settings', icon: SettingsIcon, label: 'General', end: true },
        { to: '/settings/theme', icon: Palette, label: 'Theme & Branding' },
        { to: '/settings/email', icon: Mail, label: 'Email' },
        { to: '/settings/email-templates', icon: MailCheck, label: 'Email Templates' },
        { to: '/settings/document-templates', icon: FileText, label: 'Doc Templates' },
        { to: '/settings/custom-fields', icon: SlidersHorizontal, label: 'Custom Fields' },
        { to: '/settings/shipment-types', icon: Tags, label: 'Shipment Types' },
        { to: '/settings/archives', icon: Archive, label: 'Archives' },
        { to: '/settings/maps', icon: MapIcon, label: 'Maps & Geocoding' },
        { to: '/settings/sla', icon: Timer, label: 'SLA Policies' },
        { to: '/settings/llm', icon: Bot, label: 'AI / LLM' },
        { to: '/settings/iot-vendors', icon: Radio, label: 'IoT Vendors' },
        { to: '/settings/agents', icon: Brain, label: 'Agent Config' },
        { to: '/settings/skills', icon: Wrench, label: 'Skills' },
        { to: '/settings/skill-chains', icon: GitBranch, label: 'Skill Chains' },
        { to: '/settings/roles', icon: Shield, label: 'Roles & Permissions' },
        { to: '/settings/users', icon: Users, label: 'Users' },
        { to: '/settings/portal-users', icon: Key, label: 'Portal Users' },
      ]},
      { title: 'Development', items: [
        { to: '/style-guide', icon: Palette, label: 'Style Guide' },
      ]},
    ],
  },
];

/* ── Global search ──────────────────────────────────── */
interface SearchResults {
  shipments: { id: string; reference: string; status: string; customerName: string }[];
  orders: { id: string; orderNumber: string; poNumber: string | null; status: string; customerName: string }[];
  carriers: { id: string; name: string; mcNumber: string | null; archived: boolean }[];
  customers: { id: string; name: string; contactEmail: string | null; archived: boolean }[];
}

const EMPTY_RESULTS: SearchResults = { shipments: [], orders: [], carriers: [], customers: [] };

function resultCount(r: SearchResults) {
  return r.shipments.length + r.orders.length + r.carriers.length + r.customers.length;
}

function GlobalSearch() {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResults>(EMPTY_RESULTS);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const term = query.trim();
    if (term.length < 2) {
      setResults(EMPTY_RESULTS);
      setLoading(false);
      return;
    }
    setLoading(true);
    debounceRef.current = setTimeout(async () => {
      try {
        const res = await fetch(`${API_URL}/api/v1/search?q=${encodeURIComponent(term)}`);
        const json = await res.json();
        setResults(json?.data || EMPTY_RESULTS);
      } catch {
        setResults(EMPTY_RESULTS);
      } finally {
        setLoading(false);
      }
    }, 250);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query]);

  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const go = (path: string) => {
    setOpen(false);
    setQuery('');
    navigate(path);
  };

  const showDropdown = open && query.trim().length >= 2;
  const count = resultCount(results);

  return (
    <div ref={containerRef} className="relative w-full max-w-sm">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input
        ref={inputRef}
        type="search"
        placeholder="Search shipments, orders, refs..."
        className="h-8 border-border/80 bg-card/80 pl-8 pr-14 text-[13px] placeholder:text-muted-foreground/70 focus-visible:bg-card"
        value={query}
        onChange={e => setQuery(e.target.value)}
        onFocus={() => setOpen(true)}
        onKeyDown={e => {
          if (e.key === 'Escape') {
            setOpen(false);
            inputRef.current?.blur();
          }
        }}
      />
      {!query && (
        <kbd className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 items-center gap-0.5 rounded border border-border bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:inline-flex">
          ⌘K
        </kbd>
      )}
      {loading ? (
        <Loader2 className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground" />
      ) : query ? (
        <button
          type="button"
          onClick={() => setQuery('')}
          className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
          aria-label="Clear search"
        >
          <X className="h-4 w-4" />
        </button>
      ) : null}

      {showDropdown && (
        <div className="absolute left-0 right-0 top-full z-50 mt-1 max-h-[70vh] overflow-y-auto rounded-md border border-border bg-popover shadow-md">
          {!loading && count === 0 && (
            <div className="px-4 py-6 text-center text-sm text-muted-foreground">
              No results for "{query.trim()}"
            </div>
          )}

          {results.shipments.length > 0 && (
            <SearchGroup icon={Truck} label="Shipments">
              {results.shipments.map(s => (
                <SearchResultRow
                  key={s.id}
                  onClick={() => go(`/shipments/${s.id}`)}
                  primary={s.reference}
                  secondary={s.customerName}
                  meta={s.status}
                />
              ))}
            </SearchGroup>
          )}

          {results.orders.length > 0 && (
            <SearchGroup icon={FileText} label="Orders">
              {results.orders.map(o => (
                <SearchResultRow
                  key={o.id}
                  onClick={() => go(`/orders/${o.id}`)}
                  primary={o.orderNumber}
                  secondary={o.customerName}
                  meta={o.status}
                />
              ))}
            </SearchGroup>
          )}

          {results.carriers.length > 0 && (
            <SearchGroup icon={Handshake} label="Carriers">
              {results.carriers.map(c => (
                <SearchResultRow
                  key={c.id}
                  onClick={() => go(`/carriers/${c.id}/edit`)}
                  primary={c.name}
                  secondary={c.mcNumber ? `MC ${c.mcNumber}` : undefined}
                  meta={c.archived ? 'archived' : undefined}
                />
              ))}
            </SearchGroup>
          )}

          {results.customers.length > 0 && (
            <SearchGroup icon={Users} label="Customers">
              {results.customers.map(c => (
                <SearchResultRow
                  key={c.id}
                  onClick={() => go(`/customers/${c.id}/edit`)}
                  primary={c.name}
                  secondary={c.contactEmail || undefined}
                  meta={c.archived ? 'archived' : undefined}
                />
              ))}
            </SearchGroup>
          )}
        </div>
      )}
    </div>
  );
}

function SearchGroup({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: React.ReactNode }) {
  return (
    <div className="border-b border-border py-1.5 last:border-b-0">
      <div className="flex items-center gap-1.5 px-3 py-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        <Icon className="h-3 w-3" />
        {label}
      </div>
      {children}
    </div>
  );
}

function SearchResultRow({
  onClick,
  primary,
  secondary,
  meta,
}: {
  onClick: () => void;
  primary: string;
  secondary?: string;
  meta?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-muted/40"
    >
      <span className="min-w-0 flex-1 truncate">
        <span className="font-medium">{primary}</span>
        {secondary && <span className="ml-2 text-muted-foreground">{secondary}</span>}
      </span>
      {meta && (
        <span className="shrink-0 text-xs capitalize text-muted-foreground">{meta}</span>
      )}
    </button>
  );
}

function detectApp(pathname: string): string {
  if (pathname.startsWith('/triage') || pathname.startsWith('/issues')) return 'triage';
  if (pathname.startsWith('/quality')) return 'quality';
  if (pathname.startsWith('/finance')) return 'finance';
  if (pathname.startsWith('/integrations')) return 'integrations';
  if (pathname.startsWith('/settings') || pathname === '/style-guide') return 'admin';
  if (pathname.startsWith('/documents') || pathname.startsWith('/reports')) return 'reports';
  return 'operations';
}

function buildBreadcrumbs(pathname: string): Array<{ label: string; to?: string }> {
  if (pathname === '/' || pathname === '') return [{ label: 'Overview' }];
  const map: Record<string, string> = {
    shipments: 'Shipments',
    orders: 'Orders',
    carriers: 'Partners & Carriers',
    customers: 'Customers',
    locations: 'Locations',
    lanes: 'Lanes',
    documents: 'Documents',
    sla: 'SLA & Readiness',
    map: 'Corridor Map',
    reports: 'Analytics',
    triage: 'Tasks & Triage',
    board: 'All Tasks',
    oneship: 'OneShip',
    security: 'Security & Audit',
    integrations: 'Integrations',
    settings: 'Settings',
    create: 'Create',
    edit: 'Edit',
  };
  const parts = pathname.split('/').filter(Boolean);
  const crumbs: Array<{ label: string; to?: string }> = [];
  let acc = '';
  parts.forEach((seg, idx) => {
    acc += `/${seg}`;
    if (seg === 'oneship') return; // Root breadcrumb already shows "OneShip"
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(seg);
    const label = isUuid ? `Record ${seg.slice(0, 8)}` : map[seg] || seg.replace(/-/g, ' ');
    crumbs.push({
      label,
      to: idx < parts.length - 1 ? acc : undefined,
    });
  });
  return crumbs;
}

/* ── Layout ─────────────────────────────────────────── */
export default function VNextLayout() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    return localStorage.getItem('oneship-sidebar-collapsed') === '1';
  });
  const [appGridOpen, setAppGridOpen] = useState(false);
  const theme = useThemeMode();
  const location = useLocation();
  const navigate = useNavigate();
  const { user, hasPermission } = useCurrentUser();

  const toggleCollapse = () => {
    setSidebarCollapsed(prev => {
      const next = !prev;
      localStorage.setItem('oneship-sidebar-collapsed', next ? '1' : '0');
      return next;
    });
  };

  const initials = user
    ? `${(user.firstName?.[0] || user.email[0] || '').toUpperCase()}${(user.lastName?.[0] || '').toUpperCase()}`
    : '';
  const primaryRole = user?.roles?.[0] ? String(user.roles[0]).replace(/_/g, ' ') : 'Member';
  const breadcrumbs = buildBreadcrumbs(location.pathname);

  const canAccessApp = (app: AppDef) =>
    !app.requiredAnyPermission || app.requiredAnyPermission.some(p => hasPermission(p));
  const visibleApps = APPS.filter(canAccessApp);

  const activeAppKey = detectApp(location.pathname);
  const activeApp = APPS.find(a => a.key === activeAppKey) || APPS[0];

  useEffect(() => {
    if (user && !canAccessApp(activeApp)) navigate('/');
  }, [user, activeApp, navigate]);

  const switchApp = (app: AppDef) => {
    setAppGridOpen(false);
    if (app.key !== activeAppKey) navigate(app.basePath);
  };

  const ThemeIcon = theme.Icon;

  return (
    <div className="flex min-h-screen bg-background text-foreground font-sans">
      {/* Sidebar */}
      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-40 flex shrink-0 flex-col border-r border-border bg-sidebar transition-all duration-200 lg:static lg:translate-x-0 print:hidden',
          sidebarCollapsed ? 'lg:w-[68px]' : 'w-60',
          sidebarOpen ? 'translate-x-0 w-60' : '-translate-x-full',
        )}
      >
        <div
          className={cn(
            'flex h-14 items-center border-b border-border/70',
            sidebarCollapsed ? 'justify-center px-2' : 'justify-between px-4',
          )}
        >
          <button
            type="button"
            onClick={() => navigate('/')}
            className="min-w-0 text-left focus-visible:outline-none"
          >
            <OneShipMark collapsed={sidebarCollapsed} />
          </button>
          {!sidebarCollapsed && (
            <button
              type="button"
              onClick={toggleCollapse}
              className="hidden h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-elevated hover:text-foreground lg:inline-flex"
              title="Collapse sidebar"
              aria-label="Collapse sidebar"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          )}
        </div>

        <nav className="flex-1 space-y-5 overflow-y-auto px-2.5 py-4">
          {activeApp.sections.map(section => (
            <div key={section.title}>
              {!sidebarCollapsed && (
                <div className="px-2.5 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/80">
                  {section.title}
                </div>
              )}
              <ul className="space-y-0.5">
                {section.items.map(item => {
                  const ItemIcon = item.icon;
                  return (
                    <li key={item.to}>
                      <NavLink
                        to={item.to}
                        end={item.end}
                        title={sidebarCollapsed ? item.label : undefined}
                        onClick={() => setSidebarOpen(false)}
                        className={({ isActive }) =>
                          cn(
                            'group flex items-center rounded-md text-[13px] font-medium transition-colors',
                            sidebarCollapsed ? 'justify-center px-2 py-2' : 'gap-2.5 px-2.5 py-1.5',
                            isActive
                              ? 'bg-primary/12 text-foreground shadow-[inset_2px_0_0_0_hsl(var(--shadcn-primary))]'
                              : 'text-muted-foreground hover:bg-elevated/70 hover:text-foreground',
                          )
                        }
                      >
                        {({ isActive }) => (
                          <>
                            <ItemIcon
                              className={cn(
                                'h-4 w-4 shrink-0 transition-colors',
                                isActive ? 'text-primary' : 'text-muted-foreground group-hover:text-foreground',
                              )}
                            />
                            {!sidebarCollapsed && <span className="flex-1 truncate">{item.label}</span>}
                            {!sidebarCollapsed && item.badge && (
                              <span className="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                                {item.badge}
                              </span>
                            )}
                          </>
                        )}
                      </NavLink>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        {/* Sidebar Footer: Collapse button (when collapsed) + User Profile */}
        <div className="border-t border-border/70 p-2.5">
          {sidebarCollapsed ? (
            <div className="flex flex-col items-center gap-2">
              <button
                type="button"
                onClick={toggleCollapse}
                className="hidden h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-elevated hover:text-foreground lg:inline-flex"
                title="Expand sidebar"
                aria-label="Expand sidebar"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
              <div
                className="flex h-8 w-8 items-center justify-center rounded-full border border-primary/30 bg-primary/15 text-[11px] font-semibold text-primary"
                title={user ? `${user.firstName} ${user.lastName} (${user.email})` : 'Account'}
              >
                {initials || '?'}
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-2.5 rounded-md border border-border/60 bg-card/70 px-2.5 py-2">
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-primary/30 bg-primary/15 text-[11px] font-semibold text-primary">
                {initials || '?'}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12px] font-medium text-foreground">
                  {user ? `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email : 'Workspace User'}
                </div>
                <div className="truncate text-[10px] capitalize text-muted-foreground">
                  {primaryRole}
                </div>
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* Mobile overlay */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/60 backdrop-blur-[1px] lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Main column */}
      <div className="flex min-h-screen min-w-0 flex-1 flex-col overflow-x-hidden">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-border/80 bg-background/85 px-4 backdrop-blur-md md:px-6 print:hidden">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen(o => !o)}
              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-elevated hover:text-foreground lg:hidden"
              aria-label="Toggle sidebar"
            >
              <Menu className="h-4 w-4" />
            </button>

            {/* Quiet Breadcrumb Navigation */}
            <nav aria-label="Breadcrumb" className="hidden items-center gap-1.5 text-[12px] md:flex">
              <button
                type="button"
                onClick={() => navigate('/')}
                className="font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                OneShip
              </button>
              {breadcrumbs.map((crumb, idx) => (
                <React.Fragment key={`${crumb.label}-${idx}`}>
                  <ChevronRight className="h-3.5 w-3.5 text-muted-foreground/50" />
                  {crumb.to ? (
                    <button
                      type="button"
                      onClick={() => navigate(crumb.to!)}
                      className="capitalize text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {crumb.label}
                    </button>
                  ) : (
                    <span className="font-medium capitalize text-foreground">{crumb.label}</span>
                  )}
                </React.Fragment>
              ))}
            </nav>
          </div>

          <div className="flex flex-1 items-center justify-end gap-2">
            <GlobalSearch />

            <div className="flex items-center gap-1 border-l border-border/70 pl-2">
              <button
                type="button"
                onClick={() => navigate('/triage/board')}
                className="relative inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-elevated hover:text-foreground"
                aria-label="Notifications & Exceptions"
                title="Exceptions & Notifications"
              >
                <Bell className="h-4 w-4" />
                <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-primary" />
              </button>

              <button
                type="button"
                onClick={() => setAppGridOpen(true)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-elevated hover:text-foreground"
                aria-label="Switch workspace module"
                title="Switch module"
              >
                <Grid3x3 className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={theme.cycle}
                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-elevated hover:text-foreground"
                title={`Theme: ${theme.label}`}
                aria-label={`Theme: ${theme.label}`}
              >
                <ThemeIcon className="h-4 w-4" />
              </button>

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="ml-1 flex h-8 w-8 items-center justify-center rounded-full border border-primary/30 bg-primary/15 text-[11px] font-semibold text-primary transition-colors hover:bg-primary/25"
                    title={user ? `${user.firstName} ${user.lastName}` : 'Account'}
                  >
                    {initials || '?'}
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  {user && (
                    <>
                      <DropdownMenuLabel className="font-normal">
                        <div className="text-[13px] font-semibold text-foreground">
                          {user.firstName} {user.lastName}
                        </div>
                        <div className="text-[11px] text-muted-foreground">{user.email}</div>
                      </DropdownMenuLabel>
                      <DropdownMenuSeparator />
                    </>
                  )}
                  <DropdownMenuItem onClick={() => navigate('/oneship/security')}>
                    <ShieldCheck className="h-4 w-4" />
                    Security &amp; Audit
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => navigate('/settings/users')}>
                    <Users className="h-4 w-4" />
                    Manage users
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={logout}>
                    <LogOut className="h-4 w-4" />
                    Sign out
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </header>

        <main className="min-w-0 flex-1 px-4 py-5 md:px-7 md:py-6 print:p-0">
          <div className="mx-auto max-w-[1440px] print:max-w-none">
            <ErrorBoundary>
              <Outlet />
            </ErrorBoundary>
          </div>
        </main>
      </div>

      {/* App switcher */}
      <Dialog open={appGridOpen} onOpenChange={setAppGridOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Switch app</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
            {visibleApps.map(app => {
              const AppIcon = app.icon;
              const isActive = app.key === activeAppKey;
              return (
                <button
                  key={app.key}
                  type="button"
                  onClick={() => switchApp(app)}
                  className={cn(
                    'flex flex-col items-center gap-3 rounded-lg border p-5 transition-colors',
                    isActive
                      ? 'border-primary bg-primary/10'
                      : 'border-border hover:border-primary/40 hover:bg-muted/40',
                  )}
                >
                  <span
                    className={cn(
                      'flex h-12 w-12 items-center justify-center rounded-lg',
                      isActive ? 'bg-primary text-primary-foreground' : 'bg-muted text-foreground',
                    )}
                  >
                    <AppIcon className="h-6 w-6" />
                  </span>
                  <span className="text-sm font-semibold">{app.label}</span>
                </button>
              );
            })}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
