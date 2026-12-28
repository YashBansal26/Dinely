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

const nav = [
  ['Service', [
    ['floor', 'Floor plan', LayoutGrid, ['owner', 'manager', 'waiter', 'cashier']],
    ['orders', 'Orders', ShoppingBag, ['owner', 'manager', 'waiter', 'cashier']],
    ['kitchen', 'Kitchen display', ChefHat, ['owner', 'manager', 'kitchen']],
    ['billing', 'Billing', ReceiptText, ['owner', 'manager', 'cashier']],
  ]],
  ['Management', [
    ['menu', 'Menu manager', Layers3, ['owner', 'manager']],
    ['inventory', 'Inventory', Package, ['owner', 'manager', 'store']],
    ['settlements', 'Settlements', Wallet, ['owner', 'accountant']],
    ['refunds', 'Refunds', Wallet, ['manager', 'cashier']],
    ['reports', 'Day report', ChartNoAxesCombined, ['owner', 'accountant']],
    ['settings', 'Settings', Settings2, ['owner', 'manager']],
  ]],
];

function SignIn({ demo, onSignIn }) {
  const [pin, setPin] = useState(false);
  const task = useTask();
  return <main className="login-page"><div className="panel padded stack login-panel"><Brand/><div><h1>Staff sign-in</h1><p>Open the Masala Junction workspace.</p></div>
    <form className="stack" onSubmit={async (event) => {
      event.preventDefault(); const input = Object.fromEntries(new FormData(event.currentTarget));
      const result = await task.run(() => api('/auth/' + (pin ? 'pin' : 'login'), input)); if (result) onSignIn(result);
    }}><Field label="Email"><input name="email" type="email" autoComplete="username" required placeholder="name@example.com"/></Field>
    <Field label={pin ? 'Staff PIN' : 'Password'}><input key={String(pin)} type="password" autoComplete="current-password" name={pin ? 'pin' : 'password'} inputMode={pin ? 'numeric' : undefined} pattern={pin ? '[0-9]{4,6}' : undefined} required/></Field>
    {task.error && <Notice>{task.error}</Notice>}<button className="btn primary" disabled={task.pending}>Sign in</button></form>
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
      if (version !== authRequest.current || poll !== currentPoll.current) return;
      lastUpdate.current = Date.now();
      setSession((session) => session?.user?.id === data.user.id ? session : { ...session, user: data.user });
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
    reconnect();
    const timer = setInterval(sync, 2000);
    window.addEventListener('online', reconnect);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', reconnect);
      currentPoll.current++;
    };
  }, [user?.id]);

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
    settlements: Finance, refunds: Finance, reports: Reports, settings: Settings };
  const Screen = pages[page];
  return <div className="workspace">
    {mobile && <button className="mobile-overlay" aria-label="Close navigation" onClick={() => setMobile(false)}/>}
    <aside className={'sidebar ' + (mobile ? 'mobile-open' : '')}>
      <a href={'#' + links[0]?.[0]} className="brand-link"><Brand/></a>
      <div className="outlet"><div className="outlet-icon"><Store size={18}/></div><div><strong>{state?.outlet.name || 'Masala Junction'}</strong><small>{state?.outlet.area || 'Koramangala'}, Bengaluru</small></div></div>
      <nav aria-label="Workspace navigation">{matching.map(([group, items]) => items.length > 0 && <div className="nav-group" key={group}><div className="nav-label">{group}</div>{items.map(([path, label, Icon]) => <a className={active?.[0] === path ? 'active' : ''} key={path} href={'#' + path} aria-current={active?.[0] === path ? 'page' : undefined} onClick={() => setMobile(false)}><Icon size={19}/><span>{label}</span>{active?.[0] === path && <i/>}</a>)}</div>)}</nav>
      <div className="sidebar-bottom"><a href="/shop" className="store-link"><Store size={18}/> <span>Public ordering page</span><ArrowUpRight size={15}/></a><button className="profile" onClick={() => setProfile(true)}><span className="avatar">{initials}</span><span><strong>{user.name}</strong><small>{roleLabel[role]}</small></span><ChevronDown size={16}/></button></div>
    </aside>
    <div className="workspace-main">
      <header className="topbar"><div className="breadcrumbs"><button className="icon-btn mobile-menu" aria-label="Open navigation" onClick={() => setMobile(true)}><MenuIcon size={23}/></button><span>Workspace</span><ChevronRight size={14}/><strong>{active?.[1]}</strong></div>
        <div className="topbar-right"><span className={'live-indicator ' + (connection ? 'offline' : '')}><i/>{connection ? 'Reconnecting' : page === 'floor' ? 'Live service' : 'Connected'}</span><button className="icon-btn help-btn" aria-label="Workspace help" onClick={() => setHelp(true)}><CircleHelp size={20}/></button></div>
      </header>
      <main className="workspace-content">{connection && <Notice>{connection}{state && ' · Showing last saved view'}</Notice>}
        {state && Screen ? <Screen {...common} key={user.id + ':' + (hash || page)} mode={page} outletOnly={route[1] === 'outlet'}/> : <Loading text="Loading workspace…"/>}
      </main>
    </div>
    {profile && <Modal title={user.name} subtitle={roleLabel[role] + ' · ' + (state?.outlet.area || 'Koramangala')} close={() => setProfile(false)}>
      <div className="stack">{session.demo && <div className="stack compact"><h3>Switch demo role</h3><div className="button-row">{Object.entries(roleLabel).map(([key, label]) => <button className="btn small" disabled={role === key} key={key} onClick={async () => {
        try { signIn(await api('/auth/demo', { role: key })); } catch (failure) { setToast({ message: failure.message, error: true }); }
      }}>{label}</button>)}</div></div>}
        <button className="btn" onClick={signOut}><LogOut size={16}/> Sign out</button>
      </div>
    </Modal>}
    {help && <Modal title="Workspace help" close={() => setHelp(false)}><div className="stack"><p><strong>Dine-in</strong> Seat a table, send dishes to the kitchen, mark them ready and record payment.</p><p><strong>Direct orders</strong> Place an order from the public page, then accept it from the kitchen display.</p><p><strong>Settlements</strong> Load the sample CSV to find the duplicate refund.</p></div></Modal>}
    {toast && <Toast {...toast} close={() => setToast(null)}/>}
  </div>;
}

const isPublic = ['/shop', '/restaurant', '/order'].includes(location.pathname.split('/').slice(0, 2).join('/'));
createRoot(document.getElementById('root')).render(isPublic ? <Storefront/> : <Workspace/>);

