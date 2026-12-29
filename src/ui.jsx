import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, CircleAlert, Inbox, LoaderCircle, Utensils, X } from 'lucide-react';
import { t } from './locale';

export const money = (paisa, digits = 2) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: digits, maximumFractionDigits: digits }).format((paisa ?? 0) / 100);
export const paisa = (value) => Math.round(Number(value) * 100);
export const tableName = (id) => 'Table ' + String(id).padStart(2, '0');
export const orderName = (order) => order.tableId ? tableName(order.tableId) : 'DD-' + order.number;
export const lineTotal = (line) => line.quantity * (line.price + (line.modifiers ?? []).reduce((sum, option) => sum + option.price, 0));
export const time = (stamp) => new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }).format(stamp);
export const day = () => new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date());
export const dateLabel = new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' });
export const elapsed = (stamp) => Math.max(0, Math.floor((Date.now() - stamp) / 60000)) + ' min';
export const statusLabel = {
  free: 'Available', seated: 'Occupied', held: 'Reserved', billing: 'Billing', ready: 'Ready', cleaning: 'Cleaning',
  awaiting: 'Awaiting acceptance', queued: 'Queued', cooking: 'Cooking', served: 'Served', paid: 'Paid',
  'picked-up': 'Out for delivery', delivered: 'Delivered', collected: 'Collected', cancelled: 'Cancelled', blocked: 'Cannot make',
  matched: 'Matched', open: 'Open', sent: 'Sent to partner', closed: 'Closed', started: 'Refund started', completed: 'Refund completed',
};
export const roleLabel = { owner: 'Owner', manager: 'Branch manager', waiter: 'Waiter', cashier: 'Cashier', kitchen: 'Kitchen staff', store: 'Store keeper', accountant: 'Accountant' };

export async function api(path, body, key) {
  const outlet = path.startsWith('/public/') ? new URLSearchParams(location.search).get('outlet')
    : sessionStorage.getItem('dinely-outlet');
  const headers = {
    ...(outlet && !path.startsWith('/public/orders/') ? { 'X-Dinely-Outlet': outlet } : {}),
    ...(path.startsWith('/public/guest') || path.includes('/approvals/') ? { 'X-Guest-Token': sessionStorage.getItem('dinely-guest') || '' } : {}),
    ...(key ? { 'Idempotency-Key': key } : {}),
  };
  const timeout = path === '/public/assistant' ? 3000 : 9000;
  const response = await fetch('/api/v1' + path, body === undefined ? { headers, signal: AbortSignal.timeout(timeout) } : {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || 'Request failed'), { status: response.status, data });
  return data;
}

export const Brand = () => <div className="brand"><span className="brand-icon"><Utensils size={21} strokeWidth={2.2}/></span><strong>Dine<span>ly</span></strong></div>;
export const Chip = ({ status, children }) => <span className={'chip tone-' + status}><i/>{t(children || statusLabel[status] || status)}</span>;
export const Empty = ({ title, detail, icon: Icon = Inbox }) => <div className="empty"><Icon size={24}/><strong>{title}</strong>{detail && <span>{detail}</span>}</div>;
export const Loading = ({ text = 'Loading…' }) => <div className="empty"><LoaderCircle className="spin" size={24}/><strong>{text}</strong></div>;
export const Notice = ({ children }) => <div className="notice" role="status"><CircleAlert size={17}/><span>{children}</span></div>;
export function Page({ title, description, actions, children }) {
  return <><header className="page-heading"><div><h1>{t(title)}</h1>{description && <p>{t(description)}</p>}</div>{actions && <div className="heading-actions">{actions}</div>}</header>{children}</>;
}
export function Search({ value, onChange, placeholder = 'Search…' }) {
  return <input className="search" aria-label={placeholder} type="search" placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)}/>;
}
export function Segments({ values, value, onChange }) {
  return <div className="segments">{values.map((entry) => {
    const [key, label] = Array.isArray(entry) ? entry : [entry, entry];
    return <button type="button" key={key} className={key === value ? 'on' : ''} aria-pressed={key === value} onClick={() => onChange(key)}>{label}</button>;
  })}</div>;
}
export function Modal({ title, children, close, subtitle }) {
  const ref = useRef(null);
  useEffect(() => { ref.current.showModal(); }, []);
  return <dialog ref={ref} className="dialog" onCancel={(e) => { e.preventDefault(); close(); }} onClick={(e) => { if (e.target === ref.current) close(); }}>
    <div className="dialog-inner"><div className="panel-head"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div><button type="button" className="icon-btn" aria-label="Close" onClick={close}><X size={20}/></button></div>{children}</div>
  </dialog>;
}
export const Field = ({ label, children }) => <label className="field"><span>{t(label)}</span>{children}</label>;

export function printTicket(event) {
  const ticket = event.currentTarget.closest('article');
  ticket.classList.add('print-ticket');
  document.body.classList.add('print-ticket-mode');
  try {
    window.print();
  } finally {
    ticket.classList.remove('print-ticket');
    document.body.classList.remove('print-ticket-mode');
  }
}
export function Toast({ message, error, close }) {
  const content = <div className={'toast ' + (error ? 'toast-error' : '')} role={error ? 'alert' : 'status'}>
    {error ? <CircleAlert size={19}/> : <Check size={19}/>}<span>{message}</span>
    <button className="icon-btn" aria-label="Dismiss notification" onClick={close}><X size={16}/></button>
  </div>;
  const dialog = document.querySelector('dialog[open]');
  return dialog && error ? createPortal(content, dialog) : content;
}
export function download(name, text, mime = 'text/csv') {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function useTask() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(false);
  async function run(request) {
    if (active.current) return null;
    active.current = true;
    setPending(true);
    setError('');
    try { return await request(); }
    catch (failure) { setError(failure.message); return null; }
    finally { active.current = false; setPending(false); }
  }
  return { pending, error, run, setError };
}

