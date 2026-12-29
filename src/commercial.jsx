import { useEffect, useRef, useState } from 'react';
import { api, day, download, Empty, Field, Loading, money, Notice, Page, time, useTask } from './ui';
import { LanguagePicker, t } from './locale';
import { AssistantPermissions } from './advanced';

function useResource(path) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const current = useRef(0);
  async function reload() {
    const request = ++current.current;
    try {
      const value = await api(path);
      if (request !== current.current) return;
      setData(value);
      setError('');
    } catch (failure) {
      if (request === current.current) setError(failure.message);
    }
  }
  useEffect(() => {
    setData(null);
    setError('');
    reload();
    return () => { current.current++; };
  }, [path]);
  return { data, error, reload };
}

function SubmitForm({ submit, children, label }) {
  const task = useTask();
  return <form className="stack" onSubmit={(event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = Object.fromEntries(new FormData(form));
    task.run(() => submit(fields, form));
  }}>
    {children}
    {task.error && <Notice>{task.error}</Notice>}
    <button className="btn primary" disabled={task.pending}>{t(label)}</button>
  </form>;
}

function Pending({ resource }) {
  return resource.error ? <Notice>{resource.error}</Notice> : <Loading/>;
}

export function Reservations({ state, act, online = false }) {
  const [search, setSearch] = useState(null);
  const [result, setResult] = useState(null);
  const [booked, setBooked] = useState(null);
  const [name, setName] = useState('');
  const task = useTask();
  const endpoint = online ? '/public/reservations' : '/reservations/book';
  const outlet = new URLSearchParams(location.search).get('outlet');
  const guest = sessionStorage.getItem('dinely-guest');
  const find = async ({ date, time: start, party }) => {
    setBooked(null);
    setSearch({ date, time: start, party: Number(party) });
    const query = new URLSearchParams({date, time: start, guests: party});
    setResult(await api((online ? '/public/reservations/availability' : '/tables/availability') + '?' + query));
  };
  const book = (row) => task.run(async () => {
    try {
      const date = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Kolkata'}).format(row.startAt);
      const start = new Intl.DateTimeFormat('en-GB', {timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit'}).format(row.startAt);
      setBooked(await api(endpoint, {...search, date, time: start, name, tableIds: row.tableIds, guestToken: guest || ''},
        crypto.randomUUID()));
      setResult(null);
    } catch (failure) {
      if (failure.data?.alternatives) setResult({available: [], alternatives: failure.data.alternatives});
      throw failure;
    }
  });
  return <Page title="Reservations" actions={state && <button className="btn" onClick={() => {
    const lines = state.reservations.filter((row) => ['held', 'confirmed'].includes(row.status));
    download('reservations.csv', 'arrival,party,tables,status\n' + lines.map((row) =>
      [row.startAt ? new Date(row.startAt).toISOString() : row.time, row.party, (row.tableIds || [row.tableId]).join('+'), row.status].join(',')).join('\n'));
  }}>{t('Export reservations')}</button>}>
    <div className="split-layout"><section className="panel padded stack">
      <SubmitForm submit={find} label="Find a table">
        <div className="form-cols"><Field label="Date"><input name="date" type="date" min={day()} defaultValue={day()} required/></Field>
          <Field label="Arrival time"><input name="time" type="time" step="900" defaultValue="19:45" required/></Field></div>
        <Field label="Party size"><input name="party" type="number" min="1" max="20" defaultValue="4" required/></Field>
      </SubmitForm>
      {booked && <Notice>Reservation confirmed for {booked.name}, {booked.party} guests at {booked.time}. Reference {booked.id.slice(0, 8)}.</Notice>}
      {task.error && <Notice>{task.error}</Notice>}
      {result && <>
        <Field label="Guest name"><input value={name} onChange={(event) => setName(event.target.value)} maxLength={80}/></Field>
        {online && !guest && <a className="btn" href={'/guest?return=' + encodeURIComponent('/reserve' + (outlet ? '?outlet=' + outlet : ''))}>Verify phone to reserve</a>}
        {['available', 'alternatives'].map((group) => <div className="stack compact" key={group}>
          <h3>{group === 'available' ? 'Available tables' : 'Other times'}</h3>
          {!result[group].length && <small>No times available</small>}
          {result[group].slice(0, 8).map((row) => <div className="data-row" key={row.tableIds.join('-') + row.startAt}>
            <span className="grow">Table {row.tableIds.join(' + ')} · {row.seats} seats · {time(row.startAt)}</span>
            <button className="btn small" disabled={!name.trim() || task.pending || online && !guest} onClick={() => book(row)}>Reserve</button>
          </div>)}
        </div>)}
      </>}
    </section>
    {state && <section className="panel padded stack"><h2>{t('Reservation timeline')}</h2>
      {state.reservations.length === 0 && <Empty title="No reservations"/>}
      {state.reservations.slice().sort((a, b) => (a.startAt || 0) - (b.startAt || 0)).map((row) =>
        <div className="data-row" key={row.id}><div className="grow"><strong>{row.name}</strong>
          <small>{row.time} · Table {(row.tableIds || [row.tableId]).join(' + ')} · {row.party} guests</small></div>
          <span>{row.status === 'held' && row.startAt && Date.now() > row.startAt + 900000 ? 'Late arrival' : row.status}</span>
          {['confirmed', 'held'].includes(row.status) && row.startAt && <button className="btn small"
            onClick={() => act('/reservations/' + row.id + '/review', {action: Date.now() >= row.startAt + 900000 ? 'no-show' : 'cancel'}, 'Reservation updated')}>
            {Date.now() >= row.startAt + 900000 ? 'Mark no-show' : 'Cancel reservation'}
          </button>}
        </div>)}
    </section>}
    </div>
  </Page>;
}

export function Purchases({ state }) {
  const resource = useResource('/purchases');
  const manager = ['owner', 'manager'].includes(state.user.role);
  const {data, reload} = resource;
  if (!data) return <Page title="Purchases"><Pending resource={resource}/></Page>;
  const suppliers = Object.values(data.suppliers);
  const save = async (path, body, form) => {
    await api(path, body, crypto.randomUUID());
    form?.reset();
    await reload();
    return true;
  };
  return <Page title="Purchases"><div className="split-layout">
    <section className="panel padded stack"><h2>{t('Purchase proposals')}</h2>
      {resource.error && <Notice>{resource.error}</Notice>}
      {!data.proposals.length && <Empty title="Set up a purchase plan to see proposals"/>}
      {data.proposals.map((row) => <div className="stack compact" key={row.ingredient}>
        <div><strong>{row.name}</strong><small className="muted"> {row.usable} {row.unit} usable · {row.incoming} incoming · reorder below {row.reorderAt}</small></div>
        {row.quantity > 0 && <SubmitForm label="Request purchase" submit={(fields) => save('/purchases', {ingredient: row.ingredient, quantity: Number(fields.quantity)})}>
          <Field label={'Quantity (' + row.unit + ')'}><input name="quantity" type="number" min="0.001" step="any" defaultValue={row.quantity} required/></Field>
        </SubmitForm>}
      </div>)}
      <h2>{t('Purchase orders')}</h2>
      {data.orders.length === 0 && <Empty title="No purchase orders"/>}
      {data.orders.map((order) => <article className="stack compact" key={order.id}><h3>{state.stock.find((row) => row.id === order.ingredient)?.name} · {order.status}</h3>
        <p>{order.received} of {order.quantity} received · {data.suppliers[order.supplier]?.name}</p>
        {['ordered', 'received'].includes(order.status) && <button className="btn small" onClick={() => {
          download('purchase-' + order.id.slice(0, 8) + '.csv', 'purchase_id,ingredient,quantity,received\n' +
            [order.id, order.ingredient, order.quantity, order.received].join(','));
        }}>{t('Export purchase order')}</button>}
        {order.status === 'requested' && manager && <SubmitForm label="Review purchase" submit={(fields) =>
          save('/purchases/' + order.id, {action: fields.action, quantity: Number(fields.quantity)})}>
          <Field label="Review decision"><select name="action"><option value="approve">Approve</option><option value="cancel">Cancel</option></select></Field>
          <Field label="Approved quantity"><input name="quantity" type="number" step="any" min="0.001" required defaultValue={order.quantity}/></Field>
        </SubmitForm>}
        {order.status === 'ordered' && <SubmitForm label="Record delivery" submit={(fields, form) => save('/purchases/' + order.id,
          {action: 'receive', quantity: Number(fields.quantity), expiry: fields.expiry || null}, form)}>
          <Field label="Quantity received"><input name="quantity" type="number" step="any" min="0.001" max={order.quantity - order.received} required/></Field>
          <Field label="Batch expiry"><input name="expiry" type="date"/></Field>
        </SubmitForm>}
      </article>)}
    </section>
    <aside className="panel padded stack"><h2>Suppliers and stock plans</h2>
      {manager && <SubmitForm label="Add supplier" submit={(fields, form) => save('/suppliers', fields, form)}>
        <Field label="Supplier name"><input name="name" required maxLength={80}/></Field>
        <Field label="Supplier email"><input name="email" type="email" required/></Field>
      </SubmitForm>}
      {suppliers.length > 0 && <SubmitForm label="Save purchase plan" submit={({ingredient, supplier, ...fields}) =>
        save('/purchase-plans/' + ingredient, {supplier, ...Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, Number(value)]))})}>
        <Field label="Ingredient"><select name="ingredient">{state.stock.map((row) => <option key={row.id} value={row.id}>{row.name} ({row.unit})</option>)}</select></Field>
        <Field label="Supplier"><select name="supplier">{suppliers.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
        <div className="form-cols">{[['daily', 'Use per day', 1], ['leadDays', 'Lead time (days)', 2], ['coverDays', 'Stock target (days)', 4],
          ['reserve', 'Reserve quantity', 0], ['pack', 'Order in multiples of', 1]].map(([name, label, value]) =>
          <Field label={label} key={name}><input name={name} type="number" step={name.endsWith('Days') ? 1 : 'any'}
            min={name.endsWith('Days') ? 1 : name === 'reserve' ? 0 : 0.001} defaultValue={value} required/></Field>)}</div>
      </SubmitForm>}
    </aside>
  </div></Page>;
}

export function Outlets({ state }) {
  const resource = useResource('/settings/outlets');
  const [feedback, setFeedback] = useState('');
  const save = async (path, fields, form) => {
    await api(path, fields);
    setFeedback('Saved');
    form?.reset();
    await resource.reload();
    return true;
  };
  const data = resource.data;
  if (!data) return <Page title="Outlets"><Pending resource={resource}/></Page>;
  return <Page title="Outlets">
    {feedback && <Notice>{feedback}</Notice>}
    <div className="split-layout"><section className="panel padded stack"><h2>{t('Restaurant outlets')}</h2>
      {data.map((row) => <div className="data-row" key={row.id}><div className="grow"><strong>{row.name}</strong><small>{row.area}, {row.city} · {row.postalCode}</small></div>
        <button className="btn small" disabled={row.id === state.outlet.id} onClick={() => {
          sessionStorage.setItem('dinely-outlet', row.id);
          location.reload();
        }}>Switch</button></div>)}
      <h2>Reservation policy</h2>
      <SubmitForm label="Save reservation policy" submit={({opens, closes, walkInPercent, pairs}) => {
        if (pairs && !/^\d+-\d+(,\s*\d+-\d+)*$/.test(pairs)) throw Error('Enter pairs like 7-8, 9-10.');
        return save('/settings/reservation-policy', {opens: Number(opens), closes: Number(closes), walkInPercent: Number(walkInPercent),
          joinableTables: pairs ? pairs.split(',').map((pair) => pair.split('-').map(Number)) : []});
      }}>
        <div className="form-cols"><Field label="Opens (hour)"><input name="opens" type="number" min="0" max="22" defaultValue={state.outlet.reservationHours?.[0] ?? 12}/></Field>
          <Field label="Closes (hour)"><input name="closes" type="number" min="1" max="23" defaultValue={state.outlet.reservationHours?.[1] ?? 23}/></Field></div>
        <Field label="Walk-in seats to reserve (%)"><input name="walkInPercent" type="number" min="0" max="100" defaultValue={state.outlet.walkInPercent ?? 20}/></Field>
        <Field label="Joinable table pairs"><input name="pairs" placeholder="7-8, 9-10" defaultValue={(state.outlet.joinableTables || []).map((pair) => pair.join('-')).join(', ')}/></Field>
      </SubmitForm>
    </section>
    {state.user.role === 'owner' && <aside className="panel padded stack"><h2>{t('Add an outlet')}</h2>
      <SubmitForm label="Create outlet" submit={(fields, form) => save('/settings/outlets', fields, form)}>
        <Field label="Outlet ID"><input name="id" placeholder="indiranagar" pattern="[a-z0-9-]+" required/></Field>
        <Field label="Restaurant name"><input name="name" required/></Field>
        <div className="form-cols"><Field label="Area"><input name="area" required/></Field><Field label="City"><input name="city" required/></Field></div>
        <Field label="PIN code"><input name="postalCode" pattern="[1-9][0-9]{5}" inputMode="numeric" required/></Field>
        <Field label="Restaurant phone"><input name="phone" type="tel" required/></Field>
        <div className="form-cols"><Field label="Food licence"><input name="licence" pattern="[0-9]{14}" required/></Field><Field label="Licence expiry"><input name="licenceExpiry" type="date" required/></Field></div>
      </SubmitForm>
      <h2>{t('Assign staff to an outlet')}</h2>
      <SubmitForm label="Save staff assignment" submit={({days, end, ...fields}) => save('/settings/assignments',
        {...fields, days: days.split(',').map(Number), endsAt: end ? new Date(end + ':00+05:30').getTime() : null})}>
        <Field label="Staff member"><select name="staff">{state.staff.filter((row) => row.role !== 'owner').map((row) => <option value={row.id} key={row.id}>{row.name}</option>)}</select></Field>
        <Field label="Outlet"><select name="outlet">{data.map((row) => <option value={row.id} key={row.id}>{row.area}</option>)}</select></Field>
        <Field label="Branch role"><select name="role">{['manager', 'waiter', 'cashier', 'kitchen', 'store', 'accountant'].map((role) => <option key={role}>{role}</option>)}</select></Field>
        <Field label="Days (0 = Monday, 6 = Sunday)"><input name="days" defaultValue="0,1,2,3,4,5,6" pattern="[0-6](,[0-6]){0,6}" required/></Field>
        <Field label="Access ends (IST, optional)"><input name="end" type="datetime-local"/></Field>
      </SubmitForm>
    </aside>}
    </div>
  </Page>;
}

export function Campaigns() {
  const resource = useResource('/campaigns');
  if (!resource.data) return <Page title="Guest campaigns"><Pending resource={resource}/></Page>;
  const save = async (path, body, form) => {
    await api(path, body);
    form?.reset();
    await resource.reload();
    return true;
  };
  return <Page title="Guest campaigns"><div className="split-layout">
    <section className="panel padded stack">
      <h2>{t('Campaign history')}</h2>
      {resource.data.length === 0 && <Empty title="No campaigns yet"/>}
      {resource.data.map((row) => <article className="stack compact" key={row.id}>
        <p>{row.text}</p>
        {row.status === 'sent' ? <strong>{row.delivered} delivered to guest inboxes</strong>
          : <><small>{row.eligible} eligible guests</small><SubmitForm label="Approve and send" submit={() => save('/campaigns/' + row.id + '/send', {})}/></>}
      </article>)}
    </section>
    <section className="panel padded stack"><h2>{t('Draft a message')}</h2>
      <SubmitForm label="Save draft" submit={({text, minVisits, inactiveDays}, form) => save('/campaigns',
        {text, minVisits: Number(minVisits), inactiveDays: Number(inactiveDays)}, form)}>
        <Field label="Message"><textarea name="text" required maxLength={160}/></Field>
        <Field label="Minimum completed visits"><input name="minVisits" type="number" min="0" max="100" defaultValue="0"/></Field>
        <Field label="Days since last visit"><input name="inactiveDays" type="number" min="0" max="365" defaultValue="0"/></Field>
      </SubmitForm>
    </section>
  </div></Page>;
}

export function GuestAccount() {
  const [guest, setGuest] = useState(null);
  const [code, setCode] = useState('');
  const [phone, setPhone] = useState('');
  const [removing, setRemoving] = useState(false);
  const [checking, setChecking] = useState(Boolean(sessionStorage.getItem('dinely-guest')));
  const from = new URLSearchParams(location.search).get('return');
  const returnPath = from && /^(?:\/reserve(?:\?outlet=[a-z0-9-]+)?|\/approve\/[a-z0-9-]+\/[a-z0-9-]+)$/.test(from) ? from : '';
  useEffect(() => {
    if (checking) api('/public/guest').then(setGuest).catch(() => sessionStorage.removeItem('dinely-guest')).finally(() => setChecking(false));
  }, []);
  const checkboxes = (choices = {}) => ['points', 'news', 'calls'].map((name) =>
    <label className="check" key={name}><input name={name} type="checkbox" defaultChecked={choices[name]}/>
      {{points: 'Earn and redeem points', news: 'Receive restaurant news at most twice per month', calls: 'Allow restaurant calls'}[name]}</label>);
  const purposes = (fields) => Object.fromEntries(['points', 'news', 'calls'].map((name) => [name, Boolean(fields[name])]));
  return <Page title="My guest account"><section className="panel padded stack">
    {checking ? <Loading/> : guest ? <>
      <h2>{guest.name} · {guest.balance} points</h2>
      {guest.expiring?.map((row, index) => <Notice key={index}>{row.points} points expire on {new Date(row.expiry).toLocaleDateString()}.</Notice>)}
      {returnPath && <a className="btn primary" href={returnPath}>{returnPath.startsWith('/approve') ? 'Review assistant cart' : 'Continue reservation'}</a>}
      {guest.consents.points && <Field label="Guest ID for the cashier"><input readOnly value={guest.id}/></Field>}
      {guest.reservations?.map((row) => <Notice key={row.id}>Reservation for {row.party} on {new Date(row.time).toLocaleDateString()} at {time(row.time)}. Reference {row.id.slice(0, 8)}.</Notice>)}
      <SubmitForm label="Save consent choices" submit={async (fields) => setGuest(await api('/public/guest/consent', {choices: purposes(fields)}))}>
        {checkboxes(guest.consents)}
      </SubmitForm>
      <h3>{t('Points activity')}</h3>
      {guest.ledger.length === 0 && <small>No points activity yet.</small>}
      {guest.ledger.map((row) => <div key={row.orderId + row.kind} className="data-row"><span className="grow">{row.kind} · {new Date(row.at).toLocaleDateString()}</span>{row.points}</div>)}
      <h3>{t('Inbox')}</h3>
      {guest.inbox.length === 0 && <small>No messages.</small>}
      {guest.inbox.map((row) => <div key={row.campaignId} className="data-row"><span className="grow">{row.text}</span>
        <a href={row.unsubscribe}>Manage consent</a></div>)}
      <AssistantPermissions/>
      <button className="btn" onClick={() => {
        const url = URL.createObjectURL(new Blob([JSON.stringify(guest, null, 2)], {type: 'application/json'}));
        const link = document.createElement('a');
        link.href = url; link.download = 'guest-data.json'; link.click(); URL.revokeObjectURL(url);
      }}>Download my data</button>
      <button className="btn" onClick={() => {
        sessionStorage.removeItem('dinely-guest'); setGuest(null); setCode('');
      }}>Sign out</button>
      <button className="btn" onClick={() => setRemoving(!removing)}>Delete guest data</button>
      {removing && <SubmitForm label="Confirm deletion" submit={async () => {
        await api('/public/guest/delete', {});
        sessionStorage.removeItem('dinely-guest');
        setGuest(null); setCode(''); setRemoving(false);
      }}><p>This removes your name, points and consent history.</p></SubmitForm>}
    </> : code ? <SubmitForm label="Verify phone" submit={async (fields) => {
      const result = await api('/public/guest/verify', {phone, code: fields.code, name: fields.name,
        consents: Object.fromEntries(Object.entries(purposes(fields)).filter(([, value]) => value))});
      sessionStorage.setItem('dinely-guest', result.token);
      setGuest(result.guest);
    }}>
      <Notice>Local demo code {code}</Notice>
      <Field label="Verification code"><input name="code" pattern="[0-9]{6}" inputMode="numeric" required/></Field>
      <Field label="First name for a new profile"><input name="name" maxLength={80}/></Field>
      {checkboxes()}
    </SubmitForm> : <SubmitForm label="Get verification code" submit={async (fields) => {
      const result = await api('/public/guest/challenge', fields);
      setPhone(fields.phone); setCode(result.demoCode);
    }}><Field label="India mobile number"><input name="phone" type="tel" pattern="(?:[+]91)?[6-9][0-9]{9}" required/></Field></SubmitForm>}
  </section></Page>;
}

export function Network() {
  const [query, setQuery] = useState('');
  const resource = useResource('/public/network' + query);
  return <Page title="Find a restaurant"><section className="panel padded stack">
    <SubmitForm label="Search" submit={({q, postal}) => {
      setQuery('?' + new URLSearchParams({q, postal}));
      return true;
    }}>
      <div className="form-cols"><Field label="Restaurant or dish"><input name="q" maxLength={60}/></Field>
        <Field label="Delivery PIN code"><input name="postal" pattern="[1-9][0-9]{5}" inputMode="numeric"/></Field></div>
    </SubmitForm>
    {resource.error && <Notice>{resource.error}</Notice>}
    {resource.data ? resource.data.length ? resource.data.map((row) => <div className="data-row" key={row.id}>
      <div className="grow"><strong>{row.name}</strong><small>{row.area}, {row.city} · {row.open ? 'Accepting orders' : 'Orders paused'}</small>
        {!!row.dishes.length && <small>{row.dishes.join(', ')}</small>}</div>
      <a className="btn small" href={'/shop?outlet=' + row.id}>View menu</a>
    </div>) : <Empty title="No restaurants match"/> : <Loading/>}
  </section></Page>;
}

export function FeeInvoices() {
  const [month, setMonth] = useState(day().slice(0, 7));
  const resource = useResource('/finance/fees/' + month);
  const {data} = resource;
  return <Page title="Flat-fee invoices"><section className="panel padded stack receipt">
    <Field label="Billing month"><input type="month" max={day().slice(0, 7)} value={month} onChange={(event) => {
      if (event.target.value) setMonth(event.target.value);
    }}/></Field>
    {resource.error && <Notice>{resource.error}</Notice>}
    {data && data.month === month ? <>
      <h2>{data.outlet.name} · {data.outlet.area}</h2><p>{data.month} · {data.number ?? 'Statement preview'}</p>
      {data.lines.length === 0 && <Empty title="No completed direct orders"/>}
      {data.lines.map((row) => <div key={row.order} className="data-row"><span className="grow">DD-{row.order} · {row.date} · rate {row.version}</span>{money(row.fee)}</div>)}
      <div className="total"><span>Restaurant flat fees</span><strong>{money(data.total)}</strong></div>
      <div className="button-row print-hide"><button className="btn" onClick={() => window.print()}>{t('Print statement')}</button>
        <button className="btn" onClick={() => download('flat-fees-' + month + '.csv',
          'order,date,rate_version,fee_inr\n' + data.lines.map((row) => [row.order, row.date, row.version, (row.fee / 100).toFixed(2)].join(',')).join('\n'))}>
          {t('Export statement')}</button>
      </div>
      {month < day().slice(0, 7) && data.status === 'preview' && <div className="print-hide">
        <SubmitForm label="Issue invoice" submit={async () => {
          await api('/finance/fees/' + month, {});
          await resource.reload();
        }}/>
      </div>}
    </> : <Loading/>}
  </section></Page>;
}

export function Deliveries({ state, act }) {
  const rows = [...(state.deliveries || [])].sort((a, b) => a.readyAt - b.readyAt);
  return <Page title="Deliveries"><section className="panel padded stack">
    {rows.length === 0 && <Empty title="No scheduled deliveries"/>}
    {rows.map((row) => <article className="stack compact" key={row.number}>
      <h3>DD-{row.number} · {row.status}</h3>
      <p>Ready at {time(row.readyAt)} · Request rider at {time(row.requestAt)}</p>
      {row.attempts.map((attempt) => <small key={attempt.reference}>{attempt.partner} requested at {time(attempt.at)} · {money(attempt.price)}</small>)}
      {state.demo && ['requested', 'accepted', 'arrived'].includes(row.status) && <div className="button-row">
        {row.status !== 'arrived' && <button className="btn small" onClick={() => act('/deliveries/' + row.id + '/simulate',
          {status: row.status === 'requested' ? 'accepted' : 'arrived'}, 'Rider status updated')}>{row.status === 'requested' ? 'Simulate rider acceptance' : 'Simulate rider arrival'}</button>}
        <button className="btn small" onClick={() => act('/deliveries/' + row.id + '/simulate', {status: 'rider-cancelled'}, 'Rider cancelled')}>Simulate rider cancellation</button>
      </div>}
      {row.status === 'needs-rider' && <Notice>Arrange a restaurant rider and update the diner.</Notice>}
    </article>)}
  </section></Page>;
}

export function CommercialPublic({ path }) {
  const Component = {network: Network, guest: GuestAccount, reserve: Reservations}[path];
  return <div className="public-shell">
    <header className="public-header"><div><a href="/network"><strong>Dinely</strong></a><div className="button-row">
      <a className="btn small" href="/network">{t('Restaurants')}</a><a className="btn small" href="/guest">{t('Guest account')}</a><LanguagePicker/>
    </div></div></header>
    <main className="public-main"><Component online/></main>
  </div>;
}

export function OutletPicker({ selected }) {
  const resource = useResource('/settings/outlets');
  if (!resource.data || resource.data.length < 2) return null;
  return <Field label="Outlet"><select value={selected} onChange={(event) => {
    sessionStorage.setItem('dinely-outlet', event.target.value);
    location.reload();
  }}>
    {resource.data.map((row) => <option value={row.id} key={row.id}>{row.name} · {row.area}</option>)}
  </select></Field>;
}
