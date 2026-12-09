import { ReactNode } from 'react';
import LayersOutlined from '@material-ui/icons/LayersOutlined';
import DashboardOutlined from '@material-ui/icons/DashboardOutlined';
import StorageOutlined from '@material-ui/icons/StorageOutlined';
import DeviceHubOutlined from '@material-ui/icons/DeviceHubOutlined';
import DnsOutlined from '@material-ui/icons/DnsOutlined';
import PeopleOutline from '@material-ui/icons/PeopleOutline';
import TimelineOutlined from '@material-ui/icons/TimelineOutlined';
import SettingsOutlined from '@material-ui/icons/SettingsOutlined';
import HistoryOutlined from '@material-ui/icons/HistoryOutlined';
import Add from '@material-ui/icons/Add';
import ArrowForward from '@material-ui/icons/ArrowForward';
import ArrowBack from '@material-ui/icons/ArrowBack';
import Refresh from '@material-ui/icons/Refresh';
import Search from '@material-ui/icons/Search';
import Close from '@material-ui/icons/Close';
import MoreHoriz from '@material-ui/icons/MoreHoriz';
import MemoryOutlined from '@material-ui/icons/MemoryOutlined';
import CloudOutlined from '@material-ui/icons/CloudOutlined';
import Brightness4Outlined from '@material-ui/icons/Brightness4Outlined';
import OpenInNew from '@material-ui/icons/OpenInNew';
import GetApp from '@material-ui/icons/GetApp';
import DeleteOutline from '@material-ui/icons/DeleteOutline';
import CheckCircleOutline from '@material-ui/icons/CheckCircleOutline';
import ErrorOutline from '@material-ui/icons/ErrorOutline';
import Shield from '@material-ui/icons/SecurityOutlined';
import { format, percentage } from './model';
const icons = {
  layers: LayersOutlined,
  overview: DashboardOutlined,
  storage: StorageOutlined,
  map: DeviceHubOutlined,
  nodes: DnsOutlined,
  people: PeopleOutline,
  usage: TimelineOutlined,
  settings: SettingsOutlined,
  activity: HistoryOutlined,
  plus: Add,
  arrow: ArrowForward,
  back: ArrowBack,
  refresh: Refresh,
  search: Search,
  close: Close,
  more: MoreHoriz,
  memory: MemoryOutlined,
  cloud: CloudOutlined,
  theme: Brightness4Outlined,
  external: OpenInNew,
  download: GetApp,
  delete: DeleteOutline,
  check: CheckCircleOutline,
  error: ErrorOutline,
  shield: Shield,
};
// Keep these service meanings distinct, including where several services share
// the same underlying Kubernetes resource kind.
const semanticIcons = {
  application: 'm12 3 9 5v9l-9 5-9-5V8l9-5z M3 8l9 5 9-5 M12 13v9 M7 5.8l9 5',
  registry: 'M3 4h18v6H3z M3 14h18v6H3z M6 7h.01 M6 17h.01 M10 7h7 M10 17h7',
  artifacts: 'M3 3h18v5H3z M5 8v13h14V8 M9 12h6',
  runners:
    'M5 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M5 17a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M19 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M5 7v10 M7 5h5a5 5 0 0 1 5 5 M7 19h5a5 5 0 0 0 5-5',
  machines: 'M3 4h18v16H3z M7 8l4 4-4 4 M13 16h4',
  projects:
    'M6 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M6 17a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M18 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M6 7v10 M18 7c0 6-12 2-12 10',
  logs: 'M4 3h16v18H4z M8 8h8 M8 12h5 M8 16h8',
  networking: 'M12 3 3 7v5c0 5 9 10 9 10s9-5 9-10V7l-9-4z M8 12h8 M12 8v8',
  database:
    'M3 6c0-5 18-5 18 0s-18 5-18 0z M3 6v12c0 5 18 5 18 0V6 M3 12c0 5 18 5 18 0',
  cache: 'm13 2-9 12h7l-1 8 10-13h-7l1-7z',
  queue: 'M3 5h14 M3 12h14 M3 19h10 M20 16v6 M17 19h6',
  billing:
    'M17 6c0 4-14 4-14 0s14-4 14 0z M3 6v5c0 3 9 4 14 1 M3 11v5c0 4 14 4 14 0V6 M21 10v9c0 2-5 3-9 2',
  notifications: 'M5 17h14l-2-4V9a5 5 0 0 0-10 0v4l-2 4z M10 21h4',
  menu: 'M3 6h18 M3 12h18 M3 18h18',
  apps: 'M3 3h6v6H3z M15 3h6v6h-6z M3 15h6v6H3z M15 15h6v6h-6z',
  bucket: 'M3 5c0-4 18-4 18 0s-18 4-18 0z M3 5l2 15c4 2 10 2 14 0l2-15',
  guide:
    'M12 6C8 3 4 4 2 5v15c4-2 7-1 10 1 M12 6c4-3 8-2 10-1v15c-4-2-7-1-10 1 M12 6v15',
  services: 'M4 3h4v18H4z M11 3h4v18h-4z M18 4l3 16',
  maintenance: 'M14 4a6 6 0 0 0-7 7l-5 6 5 5 6-6a6 6 0 0 0 7-7l-4 4-5-5 3-4z',
};
export type IconName = keyof typeof icons | keyof typeof semanticIcons;
export function Icon({ name }: { name: IconName }) {
  if (name in semanticIcons) {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <path d={semanticIcons[name as keyof typeof semanticIcons]} />
      </svg>
    );
  }
  const Component = icons[name as keyof typeof icons];
  return <Component aria-hidden="true" focusable="false" />;
}
export function Button({
  children,
  icon,
  primary,
  danger,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: IconName;
  primary?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      {...props}
      className={`hc-button ${primary ? 'hc-primary' : ''} ${
        danger ? 'hc-danger' : ''
      } ${props.className ?? ''}`}
    >
      {icon && <Icon name={icon} />}
      {children}
    </button>
  );
}
export function Badge({
  value,
  live = false,
}: {
  value: string;
  live?: boolean;
}) {
  const good = (
    live
      ? ['Healthy', 'Reachable']
      : ['Ready', 'Succeeded', 'Completed', 'Bound']
  ).includes(value);
  const bad =
    ['Error', 'Failed', 'Unhealthy', 'Not Ready', 'Degraded'].includes(value) ||
    value.startsWith('Not ready');
  return (
    <span
      className={`hc-badge ${good ? 'hc-good' : bad ? 'hc-bad' : 'hc-neutral'}`}
    >
      <span />
      {value}
    </span>
  );
}
export function Panel({
  title,
  subtitle,
  action,
  children,
  className = '',
}: {
  title?: string;
  subtitle?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`hc-panel ${className}`}>
      {title && (
        <div className="hc-panelhead">
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}
export function Empty({
  title,
  children,
  action,
}: {
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="hc-empty">
      <span className="hc-empty-icon">
        <Icon name="cloud" />
      </span>
      <h3>{title}</h3>
      <p>{children}</p>
      {action}
    </div>
  );
}
export function Notice({
  children,
  error = false,
}: {
  children: ReactNode;
  error?: boolean;
}) {
  return (
    <div
      className={`hc-notice ${error ? 'hc-notice-error' : ''}`}
      role={error ? 'alert' : undefined}
    >
      <Icon name={error ? 'error' : 'shield'} />
      <div>{children}</div>
    </div>
  );
}
export function Stat({
  title,
  value,
  unit,
  detail,
  icon = 'usage',
}: {
  title: string;
  value: ReactNode;
  unit?: string;
  detail: string;
  icon?: IconName;
}) {
  return (
    <section className="hc-stat">
      <div className="hc-stat-top">
        {title}
        <span>
          <Icon name={icon} />
        </span>
      </div>
      <div className="hc-stat-value">
        {value} <small>{unit}</small>
      </div>
      <p>{detail}</p>
    </section>
  );
}
export function Meter({
  label,
  value,
  limit,
  unit,
  stale,
}: {
  label: string;
  value: number | null;
  limit: number | null;
  unit: string;
  stale?: boolean;
}) {
  const ratio = percentage(value, limit);
  return (
    <div className="hc-meter">
      <div>
        <span>{label}</span>
        <strong>
          {format(value)}
          {value !== null ? ` ${unit}` : ''}
          {limit !== null ? ` / ${format(limit)} ${unit}` : ''}
        </strong>
      </div>
      {ratio !== null && (
        <div
          className="hc-meter-track"
          role="progressbar"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.min(100, ratio)}
          aria-valuetext={`${format(ratio)} percent${
            stale ? ', stale measurement' : ''
          }`}
        >
          <span style={{ width: `${Math.max(0, Math.min(100, ratio))}%` }} />
        </div>
      )}
    </div>
  );
}
