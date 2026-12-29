import { useEffect, useRef, useState } from 'react';
import { api, Brand, day, download, Empty, Field, Loading, Modal, money, Notice, Page, paisa, time, useTask } from './ui';
import { DishPicker, DraftList, ItemDialog, useDraft } from './operations';

function useData(path) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const request = useRef(0);

  async function refresh() {
    const id = ++request.current;
    try {
      const result = await api(path);
      if (request.current === id) {
        setData(result);
        setError('');
      }
      return result;
    } catch (failure) {
      if (request.current === id) setError(failure.message);
      return null;
    }
  }

  useEffect(() => {
    setData(null);
    setError('');
    refresh();
    return () => { request.current++; };
  }, [path]);

  return { data, error, refresh };
}

function Form({ title, submit, children }) {
  const task = useTask();
  return <form className="stack" onSubmit={(event) => {
    event.preventDefault();
    task.run(() => submit(Object.fromEntries(new FormData(event.currentTarget))));
  }}>
    {children}
    {task.error && <Notice>{task.error}</Notice>}
    <button className="btn primary" disabled={task.pending}>{title}</button>
  </form>;
}

function DataStatus({ data, error }) {
  if (error) return <Notice>{error}</Notice>;
  if (!data) return <Loading/>;
  return null;
}

export function Forecast() {
  const [date, setDate] = useState(day);
  const [days, setDays] = useState('7');
  const resource = useData('/planning/forecast?' + new URLSearchParams({ start: date, days }));
  return <Page title="Demand forecast">
    <section className="panel padded stack">
      <div className="form-cols">
        <Field label="Forecast from"><input type="date" value={date} min={day()} onChange={(event) => event.target.value && setDate(event.target.value)}/></Field>
        <Field label="Forecast days"><select value={days} onChange={(event) => setDays(event.target.value)}>
          <option value="1">1 day</option><option value="7">7 days</option><option value="14">14 days</option>
        </select></Field>
      </div>
      <DataStatus {...resource}/>
      {resource.data?.map((entry, index) => <details key={entry.date} open={index === 0}>
        <summary><strong>{entry.date}</strong> · {entry.reservedCovers} reserved covers · {entry.historyDays} comparable sales days</summary>
        <p>{entry.source === 'weekday' ? 'Same weekday' : entry.source} · Staff ratios are planning estimates.</p>
        <div className="form-cols">
          <section className="stack compact"><h3>Ingredient demand</h3>
            {!entry.ingredients.length && <Empty title="No demand history or purchase plan"/>}
            {entry.ingredients.map((item) => <div key={item.id} className="data-row">
              <div className="grow"><strong>{item.name}</strong><small>{item.source}</small></div>
              <div><strong>{item.expected} {item.unit}</strong><small className={item.projectedStock < 0 ? 'negative' : ''}>
                {item.projectedStock} {item.unit} projected stock
              </small></div>
            </div>)}
          </section>
          {entry.staff && <section className="stack compact"><h3>Staff recommendation</h3>
            {!entry.staff.length && <Empty title="No shifts suggested from available data"/>}
            {entry.staff.map((hour) => <div className="data-row" key={hour.hour}>
              <div className="grow"><strong>{String(hour.hour).padStart(2, '0')}:00</strong><small>{hour.orders} orders · {hour.covers} covers</small></div>
              <small>{hour.waiters} service · {hour.kitchen} kitchen · {hour.cashiers} cashier</small>
            </div>)}
          </section>}
        </div>
      </details>)}
    </section>
  </Page>;
}

export function MenuEngineering() {
  const [range, setRange] = useState('');
  const resource = useData('/planning/menu' + range);
  return <Page title="Menu engineering">
    <section className="panel padded stack">
      <Form title="Apply dates" submit={(input) => setRange('?' + new URLSearchParams(Object.entries(input).filter(([, value]) => value)))}>
        <div className="form-cols"><Field label="From"><input name="start" type="date"/></Field>
          <Field label="To"><input name="end" type="date" defaultValue={day()}/></Field></div>
      </Form>
      <p>Contribution uses net food sales and the ingredient cost saved with each sale. It excludes overhead, partner fees and later refunds.</p>
      <DataStatus {...resource}/>
      {resource.data?.length === 0 && <Empty title="No completed sales for this period"/>}
      {resource.data?.map((row) => <div key={row.menuId} className="data-row">
        <div className="grow"><strong>{row.name}</strong><small>{row.category} · {row.classification}</small></div>
        <div><strong>{row.sold} sold</strong><small>{money(row.netSales)} net sales</small></div>
        <div><strong>{row.contributionPerPortion === null ? 'Cost unknown' : money(row.contributionPerPortion)}</strong>
          <small>{row.uncosted ? row.uncosted + ' portions missing cost' : 'Contribution per portion'}</small></div>
      </div>)}
    </section>
  </Page>;
}

export function TableQR({ tableId, close, act }) {
  const [link, setLink] = useState(null);
  const task = useTask();
  return <Modal title={'Table ' + tableId + ' QR ordering'} close={close}>
    <div className="stack">
      <p>The QR link works for the current seating and closes when the bill is opened. Give it to guests at this table.</p>
      <button className="btn primary" disabled={task.pending} onClick={() => task.run(async () => {
        const result = await act('/tables/' + tableId + '/qr', {}, 'Table QR created');
        if (result) setLink(result);
      })}>{link ? 'Replace QR link' : 'Generate QR link'}</button>
      {link && <>
        <img className="table-qr" alt={'Scan to order at table ' + tableId} src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(link.svg)}/>
        <small>Expires by {time(link.expiresAt)}</small>
        <div className="button-row">
          <a className="btn" href={link.path} target="_blank" rel="noreferrer">Open table link</a>
          <button className="btn" onClick={() => download('table-' + tableId + '.svg', link.svg, 'image/svg+xml')}>Download QR</button>
        </div>
      </>}
      <button className="btn" onClick={async () => {
        if (await act('/tables/' + tableId + '/qr/close', {}, 'Table QR closed')) setLink(null);
      }}>Close table link</button>
    </div>
  </Modal>;
}

function PublicPage({ children }) {
  return <div className="public-shell"><header className="public-header"><div><a href="/network"><Brand/></a><a className="btn small" href="/guest">Guest account</a></div></header>
    <main className="public-main">{children}</main></div>;
}

export function TableOrdering({ outlet, token }) {
  const path = '/public/outlets/' + outlet + '/table-links/' + token;
  const resource = useData(path);
  const cart = useDraft('dinely-table-cart-' + token);
  const [picked, setPicked] = useState(null);
  const [alert, setAlert] = useState('');
  const [review, setReview] = useState(null);
  const [sent, setSent] = useState(null);
  const task = useTask();
  const retry = useRef(null);
  const body = { items: cart.items, alert };
  const signature = JSON.stringify(body);
  const validReview = review?.signature === signature ? review : null;
  return <PublicPage>
    <DataStatus {...resource}/>
    {resource.data && <>
      <h1>{resource.data.outlet.name} · Table {resource.data.table}</h1>
      <div className="split-layout">
        <section className="panel padded stack"><h2>Menu</h2><DishPicker menu={resource.data.menu} onPick={setPicked}/></section>
        <aside className="panel padded stack"><h2>Your table order</h2>
          {sent && <Notice>Sent as KOT-{sent.kot}. Estimated ready at {time(sent.readyAt)}.</Notice>}
          <DraftList {...cart} menu={resource.data.menu} modifiers={resource.data.modifiers}/>
          <Field label="Allergy note for kitchen"><textarea value={alert} maxLength={240} onChange={(event) => setAlert(event.target.value)}/></Field>
          {task.error && <Notice>{task.error}</Notice>}
          <button className="btn" disabled={!cart.items.length || task.pending} onClick={() => task.run(async () => {
            setReview(null);
            const result = await api(path + '/quote', body);
            setReview({ ...result, signature });
          })}>Review table order</button>
          {validReview && <>
            <div className="total"><span>Added to the table bill</span><strong>{money(validReview.totals.total)}</strong></div>
            <button className="btn primary" disabled={task.pending} onClick={() => task.run(async () => {
              const input = {...body, review: validReview.review};
              const fingerprint = JSON.stringify(input);
              if (retry.current?.fingerprint !== fingerprint) retry.current = {fingerprint, key: crypto.randomUUID()};
              const result = await api(path + '/orders', input, retry.current.key);
              retry.current = null;
              setSent(result);
              setReview(null);
              cart.setItems([]);
              setAlert('');
            })}>Send to kitchen</button>
          </>}
        </aside>
      </div>
    </>}
    {picked && <ItemDialog dish={picked} modifiers={resource.data.modifiers} close={() => setPicked(null)} add={cart.add}/>}
  </PublicPage>;
}

export function AssistantPermissions() {
  const permissions = useData('/public/guest/assistant-access');
  const outlets = useData('/public/network');
  const [issued, setIssued] = useState(null);
  const task = useTask();
  return <section className="stack">
    <h3>Outside assistant access</h3>
    <p>Choose one outlet, a price limit and an expiry. Share the token only with the assistant you authorize.</p>
    <DataStatus {...permissions}/>
    <DataStatus {...outlets}/>
    {outlets.data?.length > 0 && <Form title="Create assistant access" submit={async (fields) => {
      setIssued(await api('/public/guest/assistant-access', {
        name: fields.name, outlets: [fields.outlet], maxPaise: paisa(fields.cap),
        expiresAt: new Date(fields.expiry).getTime()
      }));
      await permissions.refresh();
    }}>
      <div className="form-cols">
        <Field label="Assistant name"><input name="name" required maxLength={80}/></Field>
        <Field label="Allowed outlet"><select name="outlet">{outlets.data.map((row) => <option key={row.id} value={row.id}>{row.name} · {row.area}</option>)}</select></Field>
        <Field label="Per-order limit (₹)"><input name="cap" type="number" min="1" step="0.01" defaultValue="800" required/></Field>
        <Field label="Access expires"><input name="expiry" type="datetime-local" required/></Field>
      </div>
    </Form>}
    {issued && <>
      <Field label="Assistant token shown once"><input value={issued.token} readOnly onFocus={(event) => event.target.select()}/></Field>
      <a href="/api/docs#/default" target="_blank" rel="noreferrer">Assistant API reference</a>
    </>}
    {task.error && <Notice>{task.error}</Notice>}
    {permissions.data?.map((grant) => <div className="data-row" key={grant.id}>
      <div className="grow"><strong>{grant.name}</strong><small>{money(grant.maxPaise)} per order · {new Date(grant.expiresAt).toLocaleString()}</small></div>
      {grant.revoked ? <small>Revoked</small> : grant.expiresAt <= Date.now() ? <small>Expired</small>
        : <button className="btn small" disabled={task.pending} onClick={() => task.run(async () => {
          await api('/public/guest/assistant-access/' + grant.id + '/revoke', {});
          if (issued?.id === grant.id) setIssued(null);
          await permissions.refresh();
        })}>Revoke access</button>}
    </div>)}
  </section>;
}

export function AssistantApproval({ outlet, id }) {
  const guest = sessionStorage.getItem('dinely-guest');
  const endpoint = '/public/outlets/' + outlet;
  return <PublicPage>{guest ? <ApprovalCheckout endpoint={endpoint} id={id} guest={guest}/>
    : <section className="panel padded stack"><h1>Review assistant cart</h1><p>Verify the guest account that created the access grant.</p>
      <a className="btn primary" href={'/guest?return=' + encodeURIComponent(location.pathname)}>Verify guest account</a></section>}</PublicPage>;
}

function ApprovalCheckout({ endpoint, id, guest }) {
  const resource = useData(endpoint + '/approvals/' + id);
  const retry = useRef(null);
  const entry = resource.data;
  return <section className="panel padded stack receipt">
    <h1>Review assistant cart</h1>
    <DataStatus {...resource}/>
    {resource.error && <a className="btn" href={'/guest?return=' + encodeURIComponent(location.pathname)}>Open guest account</a>}
    {entry && <>
      <p>{entry.assistant} prepared this {entry.cart.fulfilment} cart at {entry.outlet.name}.</p>
      {entry.cart.items.map((line, index) => <div className="line" key={index}>
        <strong>{line.quantity} × {entry.items.find((item) => item.id === line.menuId)?.name ?? line.menuId}</strong>
        <span>{line.options.join(', ')}</span>
      </div>)}
      <div className="amount-list">{[['Food', entry.terms.subtotal], ['CGST', entry.terms.cgst], ['SGST', entry.terms.sgst],
        ['Delivery', entry.terms.delivery], ['Dinely fee', entry.terms.dinerFee], ['Total', entry.terms.total]].map(([name, amount]) =>
        <div key={name} className={name === 'Total' ? 'total' : ''}><span>{name}</span><strong>{money(amount)}</strong></div>)}</div>
      <Form title={'Approve and pay ' + money(entry.terms.total)} submit={async (fields) => {
        const input = { ...entry.cart, ...fields, total: entry.terms.total, approvalId: id, approvalToken: guest };
        const signature = JSON.stringify(input);
        if (retry.current?.signature !== signature) retry.current = {signature, key: crypto.randomUUID()};
        const result = await api(endpoint + '/orders', input, retry.current.key);
        location.assign('/order/' + result.tracking);
      }}>
        <Field label="Name"><input name="name" required maxLength={80}/></Field>
        <Field label="Contact phone"><input name="phone" type="tel" required maxLength={19}/></Field>
        {entry.cart.fulfilment === 'delivery' && <Field label="Delivery address"><textarea name="address" minLength={5} maxLength={240} required/></Field>}
        <p>Payment uses the local simulation.</p>
      </Form>
    </>}
  </section>;
}

export function SharedDelivery() {
  const resource = useData('/delivery-pools');
  const task = useTask();
  const data = resource.data;
  const save = async (path, body) => {
    await api('/delivery-pools' + path, body);
    await resource.refresh();
  };
  return <Page title="Shared delivery" actions={<button className="btn" onClick={resource.refresh}>Refresh routes</button>}>
    <DataStatus {...resource}/>
    {data && <div className="split-layout">
      <section className="panel padded stack"><h2>Nearby orders</h2>
        {task.error && <Notice>{task.error}</Notice>}
        {!data.suggestions.length && <Empty title="No matching orders"/>}
        {data.suggestions.map((route) => <article key={route.stops.map((stop) => stop.orderId).join()} className="stack compact">
          <strong>PIN {route.zone} · {route.pickupKm} km between kitchens</strong>
          {route.stops.map((stop) => <small key={stop.orderId}>{stop.restaurant} · DD-{stop.number} · ready about {time(stop.readyAt)}</small>)}
          <button className="btn primary" disabled={task.pending} onClick={() => task.run(() => save('', {
            orders: route.stops.map((stop) => stop.orderId)
          }))}>Assign shared rider</button>
        </article>)}
        <h2>Assigned routes</h2>
        {data.pools.map((route) => <article className="stack compact" key={route.id}>
          <strong>PIN {route.zone} · {route.status}</strong>
          {route.stops.map((stop) => <div className="data-row" key={stop.orderId}>
            <span className="grow">{stop.restaurant} · DD-{stop.number}</span>
            {route.status === 'in-transit' && !route.delivered.includes(stop.orderId) && <button className="btn small"
              disabled={task.pending} onClick={() => task.run(() => save('/' + route.id, {action: 'deliver', orderId: stop.orderId}))}>Mark delivered</button>}
          </div>)}
          {route.status === 'planned' && <div className="button-row">
            <button className="btn primary" disabled={task.pending} onClick={() => task.run(() => save('/' + route.id, {action: 'pickup'}))}>Simulate shared pickup</button>
            <button className="btn" disabled={task.pending} onClick={() => task.run(() => save('/' + route.id, {action: 'cancel'}))}>Cancel route</button>
          </div>}
        </article>)}
      </section>
      <aside className="panel padded stack"><h2>Current outlet settings</h2>
        <p>Enable matching for this outlet and the nearby kitchen. Diners can opt in at checkout.</p>
        <Form title="Save routing settings" submit={(fields) => save('/settings', {
          enabled: Boolean(fields.enabled), lat: Number(fields.lat), lon: Number(fields.lon),
          zones: fields.zones.split(',').map((zone) => zone.trim()).filter(Boolean)
        })}>
          <label className="check"><input name="enabled" type="checkbox" defaultChecked={data.settings?.enabled}/> Enable shared delivery</label>
          <Field label="Pickup latitude"><input name="lat" type="number" min="-90" max="90" step="any" defaultValue={data.settings?.lat} required/></Field>
          <Field label="Pickup longitude"><input name="lon" type="number" min="-180" max="180" step="any" defaultValue={data.settings?.lon} required/></Field>
          <Field label="Eligible delivery PIN codes"><input name="zones" defaultValue={data.settings?.zones.join(', ')}/></Field>
        </Form>
      </aside>
    </div>}
  </Page>;
}
