import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowUpRight, ChartNoAxesCombined, ChefHat, ChevronDown, ChevronRight, CircleHelp, Layers3, LayoutGrid, LogOut, Menu as MenuIcon, Package, ReceiptText, Settings2, ShoppingBag, Store, Wallet } from 'lucide-react';
import '@fontsource-variable/plus-jakarta-sans';
import './styles.css';
import { api, Brand, Field, Loading, Modal, Notice, roleLabel, Toast, useTask, time } from './ui';
import { Floor } from './floor';
import { Billing, Kitchen, Orders } from './operations';
import { Finance, Inventory, MenuManager, Reports, Settings } from './admin';
import { Storefront } from './storefront';
import { Campaigns, CommercialPublic, Deliveries, FeeInvoices, OutletPicker, Outlets, Purchases, Reservations } from './commercial';
import { AssistantApproval, Forecast, MenuEngineering, SharedDelivery, TableOrdering } from './advanced';
import { LanguagePicker, t } from './locale';

const nav = [
  ['Service', [
    ['floor', 'Floor plan', LayoutGrid, ['owner', 'manager', 'waiter', 'cashier']],
    ['reservations', 'Reservations', LayoutGrid, ['owner', 'manager', 'waiter', 'cashier']],
    ['orders', 'Orders', ShoppingBag, ['owner', 'manager', 'waiter', 'cashier']],
    ['kitchen', 'Kitchen display', ChefHat, ['owner', 'manager', 'kitchen']],
    ['billing', 'Billing', ReceiptText, ['owner', 'manager', 'cashier']],
    ['deliveries', 'Deliveries', ShoppingBag, ['owner', 'manager', 'cashier']],
    ['shared-delivery', 'Shared delivery', ShoppingBag, ['owner']],
  ]],
  ['Management', [
    ['menu', 'Menu manager', Layers3, ['owner', 'manager']],
    ['inventory', 'Inventory', Package, ['owner', 'manager', 'store']],
    ['purchases', 'Purchases', Package, ['owner', 'manager', 'store']],
    ['settlements', 'Settlements', Wallet, ['owner', 'accountant']],
    ['refunds', 'Refunds', Wallet, ['manager', 'cashier']],
    ['reports', 'Day report', ChartNoAxesCombined, ['owner', 'accountant']],
    ['forecast', 'Demand forecast', ChartNoAxesCombined, ['owner', 'manager', 'store']],
    ['menu-engineering', 'Menu engineering', ChartNoAxesCombined, ['owner', 'manager', 'accountant']],
    ['settings', 'Settings', Settings2, ['owner', 'manager']],
    ['outlets', 'Outlets', Store, ['owner', 'manager']],
    ['campaigns', 'Guest campaigns', ShoppingBag, ['owner']],
    ['fees', 'Flat-fee invoices', Wallet, ['owner', 'accountant']],
  ]],
];

function SignIn({ demo, onSignIn }) {
  const [pin, setPin] = useState(false);
  const task = useTask();
  return <main className="login-page"><div className="panel padded stack login-panel"><Brand/><div><h1>{t('Staff sign-in')}</h1></div>
    <form className="stack" onSubmit={async (event) => {
      event.preventDefault(); const input = Object.fromEntries(new FormData(event.currentTarget));
      if (input.outlet) sessionStorage.setItem('dinely-outlet', input.outlet.trim());
      else sessionStorage.removeItem('dinely-outlet');
      delete input.outlet;
      const result = await task.run(() => api('/auth/' + (pin ? 'pin' : 'login'), input)); if (result) onSignIn(result);
    }}><Field label="Email"><input name="email" type="email" autoComplete="username" required placeholder="name@example.com"/></Field>
    <Field label={pin ? 'Staff PIN' : 'Password'}><input key={String(pin)} type="password" autoComplete="current-password" name={pin ? 'pin' : 'password'} inputMode={pin ? 'numeric' : undefined} pattern={pin ? '[0-9]{4,6}' : undefined} required/></Field>
    <Field label="Outlet ID (optional)"><input name="outlet" pattern="[a-z0-9-]+" defaultValue={sessionStorage.getItem('dinely-outlet') || ''}/></Field>
    {task.error && <Notice>{task.error}</Notice>}<button className="btn primary" disabled={task.pending}>{t('Sign in')}</button></form>
    <LanguagePicker/>
    <button className="text-link" onClick={() => { setPin(!pin); task.setError(''); }}>{pin ? 'Use email and password' : 'Use registered device PIN'}</button>
    {demo && <div className="stack compact"><small>Local demo accounts</small><div className="button-row">{Object.entries(roleLabel).map(([role, label]) => <button className="btn small" key={role} disabled={task.pending} onClick={async () => { const result = await task.run(() => api('/auth/demo', { role })); if (result) onSignIn(result); }}>{label}</button>)}</div></div>}
    <a href="/shop" className="text-link">Open restaurant page <ArrowUpRight size={15}/></a>
  </div></main>;
}

function Workspace() {
  const [session, setSession] = useState(null);
  const [state, setState] = useState(null);
  const [connection, setConnection] = useState('');
  const [toast, setToast] = useState(null);
  const [mobile, setMobile] = useState(false);
  const [profile, setProfile] = useState(false);
  const [help, setHelp] = useState(false);
  const [hash, setHash] = useState(window.location.hash.slice(1));
  const authRequest = useRef(0);
  const currentPoll = useRef(0);
  const appliedSnapshot = useRef(null);
  const lastUpdate = useRef(null);
  const backgroundRequest = useRef(false);
  const route = hash.split('/').filter(Boolean);
  const user = session?.user;
  const role = user?.role;
  const matching = nav.map(([group, items]) => [group, items.filter(([, , , allowed]) => allowed.includes(role))]);
  const links = matching.flatMap(([, items]) => items);
  const requested = route[0] === 'refunds' && ['owner', 'accountant'].includes(role) ? 'settlements' : route[0];
  const active = links.find(([name]) => name === requested) ?? links[0];
  const page = requested === active?.[0] && route[0] === 'refunds' ? 'refunds' : active?.[0];

  useEffect(() => {
    const listener = () => { setHash(window.location.hash.slice(1)); setMobile(false); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', listener);
    return () => window.removeEventListener('hashchange', listener);
  }, []);
  useEffect(() => {
    let ignore = false;
    async function begin() {
      try {
        let data = await api('/session');
        if (data.demo && !data.user && !sessionStorage.getItem('dd-signed-out')) data = await api('/auth/demo', { role: 'owner' });
        if (!ignore) { setSession(data); setConnection(''); }
      } catch (failure) { if (!ignore) setConnection(failure.message); }
    }
    begin();
    return () => { ignore = true; };
  }, []);

  async function refresh(version = authRequest.current) {
    const poll = ++currentPoll.current;
    try {
      const data = await api('/state');
      if (version !== authRequest.current) return;
      const previous = appliedSnapshot.current;
      if (previous?.version === version && previous.outlet === data.user.outletId
          && (data.revision < previous.revision || data.revision === previous.revision && poll < previous.poll)) return;
      appliedSnapshot.current = { version, poll, revision: data.revision, outlet: data.user.outletId };
      lastUpdate.current = Date.now();
      setSession((session) => session?.user?.id === data.user.id && session.user.role === data.user.role
        && session.user.outletId === data.user.outletId ? session : { ...session, user: data.user });
      setState(data);
      setConnection('');
    } catch (failure) {
      if (version !== authRequest.current || poll !== currentPoll.current) return;
      if (failure.status === 401) {
        setSession((current) => ({ ...current, user: null }));
        setState(null);
      } else setConnection(lastUpdate.current ? 'Connection lost. Last synchronized at ' + time(lastUpdate.current) : failure.message);
    }
  }
  useEffect(() => {
    if (!user) return;
    const version = authRequest.current;
    // Replace the whole snapshot after a disconnect, including every open ticket.
    const sync = async () => {
      if (backgroundRequest.current) return;
      backgroundRequest.current = true;
      try { await refresh(version); }
      finally { backgroundRequest.current = false; }
    };
    const reconnect = () => refresh(version);
    const offline = () => setConnection('Connection lost. Reconnecting…');
    const livePage = ['kitchen', 'floor'].includes(page) && user.outletId;
    const stream = livePage ? new EventSource('/api/v1/outlets/' + encodeURIComponent(user.outletId) + '/live-stream') : null;
    let lastRevision = null;
    if (stream) {
      stream.onmessage = (event) => {
        if (event.data !== lastRevision) {
          lastRevision = event.data;
          reconnect();
        }
      };
      stream.onerror = () => {
        lastRevision = null;
        offline();
      };
      stream.addEventListener('session-ended', reconnect);
    }
    reconnect();
    const timer = setInterval(sync, livePage ? 4000 : 2000);
    window.addEventListener('online', reconnect);
    window.addEventListener('offline', offline);
    return () => {
      clearInterval(timer);
      stream?.close();
      window.removeEventListener('online', reconnect);
      window.removeEventListener('offline', offline);
      currentPoll.current++;
    };
  }, [user?.id, user?.outletId, page]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toast.error ? 9000 : 4500);
    return () => clearTimeout(timer);
  }, [toast]);

  function navigate(path) { window.location.hash = path; setHash(path); setMobile(false); }
  function signIn(data) {
    authRequest.current++;
    sessionStorage.removeItem('dd-signed-out');
    setConnection('');
    setState(null);
    setSession(data);
    setProfile(false);
    navigate(nav.flatMap(([, group]) => group).find(([, , , allow]) => allow.includes(data.user.role))?.[0] || 'floor');
    if (user?.id === data.user.id) refresh(authRequest.current);
  }
  async function signOut() {
    try {
      await api('/auth/logout', {});
      authRequest.current++;
      sessionStorage.setItem('dd-signed-out', '1');
      setSession((current) => ({ ...current, user: null }));
      setState(null);
      setProfile(false);
    } catch (failure) { setToast({ message: failure.message, error: true }); }
  }
  async function act(path, body, message, key) {
    const version = authRequest.current;
    try {
      const result = await api(path, body, key);
      await refresh(version);
      if (message) setToast({ message: typeof message === 'function' ? message(result) : message });
      return result;
    } catch (failure) {
      setToast({ message: failure.message, error: true });
      return null;
    }
  }

  if (!session) return <main className="login-page">{connection ? <div className="panel padded stack"><Notice>{connection}</Notice><button className="btn primary" onClick={() => window.location.reload()}>Reconnect</button></div> : <Loading text="Opening Dinely…"/>}</main>;
  if (!user) return <SignIn onSignIn={signIn} demo={session.demo}/>;
  const initials = user.name.split(' ').slice(0, 2).map((word) => word[0]).join('');
  const canPay = ['owner', 'manager', 'cashier'].includes(role);
  const common = { state, act, navigate, route: route[0] === page ? route : [page], canPay };
  const pages = { floor: Floor, orders: Orders, kitchen: Kitchen, billing: Billing, menu: MenuManager, inventory: Inventory,
    settlements: Finance, refunds: Finance, reports: Reports, settings: Settings, reservations: Reservations,
    purchases: Purchases, outlets: Outlets, campaigns: Campaigns, fees: FeeInvoices, deliveries: Deliveries,
    forecast: Forecast, 'menu-engineering': MenuEngineering, 'shared-delivery': SharedDelivery };
  const Screen = pages[page];
  return <div className="workspace">
    {mobile && <button className="mobile-overlay" aria-label="Close navigation" onClick={() => setMobile(false)}/>}
    <aside className={'sidebar ' + (mobile ? 'mobile-open' : '')}>
      <a href={'#' + links[0]?.[0]} className="brand-link"><Brand/></a>
      <div className="outlet"><div className="outlet-icon"><Store size={18}/></div><div><strong>{state?.outlet.name || 'Masala Junction'}</strong><small>{state?.outlet.area || 'Koramangala'}, {state?.outlet.city || 'Bengaluru'}</small></div></div>
      <nav aria-label="Workspace navigation">{matching.map(([group, items]) => items.length > 0 && <div className="nav-group" key={group}><div className="nav-label">{t(group)}</div>{items.map(([path, label, Icon]) => <a className={active?.[0] === path ? 'active' : ''} key={path} href={'#' + path} aria-current={active?.[0] === path ? 'page' : undefined} onClick={() => setMobile(false)}><Icon size={19}/><span>{t(label)}</span>{active?.[0] === path && <i/>}</a>)}</div>)}</nav>
      <div className="sidebar-bottom"><a href={'/shop' + (state ? '?outlet=' + state.outlet.id : '')} className="store-link"><Store size={18}/> <span>{t('Public ordering page')}</span><ArrowUpRight size={15}/></a><button className="profile" onClick={() => setProfile(true)}><span className="avatar">{initials}</span><span><strong>{user.name}</strong><small>{t(roleLabel[role])}</small></span><ChevronDown size={16}/></button></div>
    </aside>
    <div className="workspace-main">
      <header className="topbar"><div className="breadcrumbs"><button className="icon-btn mobile-menu" aria-label="Open navigation" onClick={() => setMobile(true)}><MenuIcon size={23}/></button><span>{t('Workspace')}</span><ChevronRight size={14}/><strong>{t(active?.[1])}</strong></div>
        <div className="topbar-right"><span className={'live-indicator ' + (connection ? 'offline' : '')}><i/>{t(connection ? 'Reconnecting' : page === 'floor' ? 'Live service' : 'Connected')}</span><button className="icon-btn help-btn" aria-label="Workspace help" onClick={() => setHelp(true)}><CircleHelp size={20}/></button></div>
      </header>
      <main className="workspace-content">{connection && <Notice>{connection}{state && ' · Showing last saved view'}</Notice>}
        {state && Screen ? <Screen {...common} key={user.id + ':' + (hash || page)} mode={page} outletOnly={route[1] === 'outlet'}/> : <Loading text="Loading workspace…"/>}
      </main>
    </div>
    {profile && <Modal title={user.name} subtitle={roleLabel[role] + ' · ' + (state?.outlet.area || 'Koramangala')} close={() => setProfile(false)}>
      <div className="stack"><LanguagePicker/><OutletPicker selected={user.outletId}/>{session.demo && <div className="stack compact"><h3>Switch demo role</h3><div className="button-row">{Object.entries(roleLabel).map(([key, label]) => <button className="btn small" disabled={role === key} key={key} onClick={async () => {
        try { signIn(await api('/auth/demo', { role: key })); } catch (failure) { setToast({ message: failure.message, error: true }); }
      }}>{label}</button>)}</div></div>}
        <button className="btn" onClick={signOut}><LogOut size={16}/> {t('Sign out')}</button>
      </div>
    </Modal>}
    {help && <Modal title="Workspace help" close={() => setHelp(false)}><div className="stack"><p><strong>Dine-in</strong> Seat a table, send dishes to the kitchen, mark them ready and record payment.</p><p><strong>Direct orders</strong> Place an order from the public page, then accept it from the kitchen display.</p><p><strong>Settlements</strong> Load the sample CSV to find the duplicate refund.</p></div></Modal>}
    {toast && <Toast {...toast} close={() => setToast(null)}/>}
  </div>;
}

const isPublic = ['/shop', '/restaurant', '/order'].includes(location.pathname.split('/').slice(0, 2).join('/'));
const [, path, outlet, token] = location.pathname.split('/');
const commercialPublic = ['network', 'guest', 'reserve'].includes(path);
let screen = <Workspace/>;
if (commercialPublic) screen = <CommercialPublic path={path}/>;
else if (isPublic) screen = <Storefront/>;
else if (path === 'table') screen = <TableOrdering outlet={outlet} token={token}/>;
else if (path === 'approve') screen = <AssistantApproval outlet={outlet} id={token}/>;
createRoot(document.getElementById('root')).render(screen);

