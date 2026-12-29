import { useEffect, useState } from 'react';
import { Archive, ChefHat, CircleDollarSign, ClipboardList, Download, FileSpreadsheet, Package, Plus, ReceiptText, Settings2, Upload } from 'lucide-react';
import { api, Chip, day, download, Empty, Field, Loading, Modal, money, Notice, Page, paisa, Search, Segments, time } from './ui';

const values = (event) => Object.fromEntries(new FormData(event.currentTarget));
const proofCsv = (state) => ['type,id,amount', ...state.records.map((row) => [row.type, '"' + row.id.replaceAll('"', '""') + '"', (row.amount / 100).toFixed(2)].join(','))].join('\n');
const amountField = (label, name, amount) => <Field label={label}><input type="number" name={name} min="0" step=".01" defaultValue={(amount / 100).toFixed(2)} required/></Field>;

export function MenuManager({ state, act }) {
  const [query, setQuery] = useState('');
  const [dish, setDish] = useState(null);
  const list = state.menu.filter((entry) => (entry.name + ' ' + entry.category).toLowerCase().includes(query.toLowerCase()));
  const close = () => setDish(null);
  return <Page title="Menu manager" description={state.menu.length + ' dishes · Changes apply to new orders.'} actions={<button className="btn primary" onClick={() => setDish({ options: [], recipe: {} })}><Plus size={17}/> Add dish</button>}>
    <section className="panel padded stack"><Search value={query} onChange={setQuery} placeholder="Search menu"/>
      {list.length ? <div className="data-list">{list.map((entry) => <div className="data-row" key={entry.id}><span className={'food-dot ' + (entry.veg ? 'veg' : 'nonveg')}/><div className="grow"><strong>{entry.name}</strong><small>{entry.category} · {entry.station} · {entry.minutes} min · Version {entry.version}</small>
        <small>{entry.unitCost == null ? 'Recipe incomplete' : 'Food cost ' + money(entry.unitCost) + ' · ' + (100 * entry.unitCost / entry.price).toFixed(1) + '%'}</small></div><strong>{money(entry.price)}</strong><button className="btn small" onClick={() => act('/menu/' + entry.id + '/availability', { soldOut: !entry.soldOut }, entry.soldOut ? 'Dish available' : 'Dish sold out')}>{entry.soldOut ? 'Restore availability' : 'Mark sold out'}</button><button className="btn small" onClick={() => setDish(entry)}>Edit</button></div>)}</div> : <Empty title="No matching dishes"/>}
    </section>
    {dish && <Modal title={dish.id ? 'Edit ' + dish.name : 'Add dish'} close={close}><form className="stack" onSubmit={async (event) => {
      event.preventDefault(); const data = new FormData(event.currentTarget);
      const input = Object.fromEntries(data);
      const recipe = Object.fromEntries(state.ingredientOptions.filter(({ id }) => Number(data.get('recipe-' + id)) > 0).map(({ id }) => [id, Number(data.get('recipe-' + id))]));
      if (await act('/menu/publish', { id: dish.id, version: dish.version, spiceRequired: data.has('spiceRequired'), name: input.name, category: input.category, price: paisa(input.price), station: input.station, minutes: Number(input.minutes), veg: data.has('veg'), options: data.getAll('option'), allergen: input.allergen, recipe, publishTo: data.getAll('publishTo') }, 'Menu published')) close();
    }}>
      <div className="form-cols"><Field label="Dish name"><input name="name" defaultValue={dish.name} required/></Field><Field label="Category"><input name="category" defaultValue={dish.category} list="dish-categories" required/><datalist id="dish-categories">{[...new Set(state.menu.map((entry) => entry.category))].map((name) => <option key={name} value={name}/>)}</datalist></Field></div>
      <div className="form-cols">{amountField('Price (₹)', 'price', dish.price ?? 0)}<Field label="Prep time (minutes)"><input name="minutes" type="number" min="1" max="90" defaultValue={dish.minutes ?? 8} required/></Field></div>
      <div className="form-cols"><Field label="Station"><select name="station" defaultValue={dish.station}>{['Tandoor', 'Curry', 'Drinks'].map((entry) => <option key={entry}>{entry}</option>)}</select></Field><Field label="Allergens"><input name="allergen" maxLength="240" defaultValue={dish.allergen}/></Field></div>
      <label className="check"><input type="checkbox" name="veg" defaultChecked={dish.veg}/> Vegetarian</label>
      <label className="check"><input type="checkbox" name="spiceRequired" defaultChecked={dish.spiceRequired}/> Require a spice level</label>
      <fieldset><legend>Available modifiers</legend>{Object.values(state.modifiers).map((option) => <label className="check" key={option.id}><input type="checkbox" name="option" value={option.id} defaultChecked={dish.options.includes(option.id)}/>{option.name}</label>)}</fieldset>
      <details open={Object.keys(dish.recipe).length > 0}><summary>Recipe per portion</summary><div className="form-cols recipe">{state.ingredientOptions.map((entry) => <Field key={entry.id} label={entry.name + ' (' + entry.unit + ')'}><input type="number" name={'recipe-' + entry.id} min="0" max="100000" defaultValue={dish.recipe[entry.id] ?? ''}/></Field>)}</div></details>
      {!!state.menuTargets?.length && <fieldset><legend>Also publish to these outlets</legend>{state.menuTargets.map((outlet) => <label className="check" key={outlet.id}><input type="checkbox" name="publishTo" value={outlet.id}/>{outlet.name} · {outlet.area}</label>)}</fieldset>}
      <button className="btn primary">Publish dish</button>
    </form></Modal>}
  </Page>;
}

export function Inventory({ state, act }) {
  const [operation, setOperation] = useState(null);
  const [selected, setSelected] = useState(null);
  const [filter, setFilter] = useState('all');
  const edit = (entry, action) => setOperation({ entry, action });
  const formatQty = (quantity, unit) => quantity === null || quantity === undefined ? '—' : (quantity / 1000).toLocaleString('en-IN', { maximumFractionDigits: 3 }) + (unit === 'ml' ? ' L' : ' kg');
  const canCorrect = ['owner', 'manager'].includes(state.user.role);
  const list = state.stock.filter((entry) => filter === 'all' || entry.usable < entry.threshold)
    .sort((a, b) => Math.abs(b.value ?? 0) - Math.abs(a.value ?? 0));
  return <Page title="Inventory" description="Expected stock, physical counts and recipe movements." actions={<button className="btn" onClick={() => download('inventory.csv', 'ingredient,unit,expected,counted\n' + state.stock.map((entry) => [entry.name, entry.unit, entry.expected, entry.counted ?? ''].join(',')).join('\n'))}><Download size={16}/> Export stock</button>}>
    <section className="panel padded stack"><Segments values={[[ 'all', 'All ingredients' ], ['low', 'Low stock']]} value={filter} onChange={setFilter}/>
      {list.length ? <div className="data-list">{list.map((entry) => <div className="data-row inventory-row" key={entry.id}><span className="row-icon"><Package size={18}/></span><div className="grow"><strong>{entry.name}</strong><small>{entry.usable < entry.threshold ? 'Low stock' : 'In stock'} · {entry.movements.length} movements</small>
        {entry.expired > 0 && <small className="negative">{formatQty(entry.expired, entry.unit)} expired · {formatQty(entry.usable, entry.unit)} usable</small>}</div>
        <div><small>Expected</small><strong>{formatQty(entry.expected, entry.unit)}</strong></div><div><small>Counted</small><strong>{formatQty(entry.counted, entry.unit)}</strong></div>
        <div><small>Variance</small><strong className={entry.difference < 0 ? 'negative' : ''}>{formatQty(entry.difference, entry.unit)}{entry.value != null && ' · ' + money(entry.value)}</strong></div>
        <button className="btn small" onClick={() => setSelected(entry.id)}>Manage</button>
      </div>)}</div> : <Empty title="No ingredients match"/>}
    </section>
    {selected && !operation && (() => {
      const entry = state.stock.find((item) => item.id === selected);
      return <Modal title={entry.name} close={() => setSelected(null)}><div className="stack"><div className="button-row">{['Count', 'Receive', 'Waste', ...(canCorrect && entry.difference ? ['Correct'] : [])].map((action) => <button className="btn" key={action} onClick={() => edit(entry, action.toLowerCase())}>{action}</button>)}</div><h3>Recent movements</h3><div className="scroll-list">{[...entry.movements].reverse().map((movement, index) => <div className="data-row" key={index}><span className="grow">{movement.reason}</span><strong>{movement.qty > 0 ? '+' : ''}{movement.qty} {entry.unit}</strong></div>)}</div></div></Modal>;
    })()}
    {operation && <Modal title={operation.action[0].toUpperCase() + operation.action.slice(1) + ' · ' + operation.entry.name} close={() => setOperation(null)}><form className="stack" onSubmit={async (event) => {
      event.preventDefault(); const form = values(event);
      if (await act('/inventory/' + operation.entry.id, { action: operation.action, qty: Number(form.qty ?? 0), expiry: form.expiry || undefined, reason: form.reason }, 'Stock updated')) setOperation(null);
    }}>{operation.action !== 'correct' && <Field label={'Quantity (' + operation.entry.unit + ')'}><input name="qty" type="number" min={operation.action === 'count' ? 0 : 1} step="1" required/></Field>}
      {operation.action === 'receive' && <Field label="Expiry date (optional)"><input type="date" min={day()} name="expiry"/></Field>}
      <Field label="Reason"><input name="reason" required maxLength="160" placeholder="e.g. Physical count"/></Field><button className="btn primary">Save movement</button></form></Modal>}
  </Page>;
}

export function Finance({ state, act, mode, navigate }) {
  const [selected, setSelected] = useState(null);
  const [modal, setModal] = useState(null);
  const [file, setFile] = useState(null);
  const entry = state.settlements?.find((settlement) => settlement.id === selected) ?? state.settlements?.[0];
  const isRefunds = mode === 'refunds';
  const [refundOrder, setRefundOrder] = useState('');
  const [refundLine, setRefundLine] = useState('');
  const [retryKey, setRetryKey] = useState('');
  const selectedOrder = state.refundable?.find((order) => order.id === refundOrder);
  const selectedItem = selectedOrder?.items.find((item) => item.itemId === refundLine);
  function beginRefund(order) {
    setRefundOrder(order?.id ?? '');
    setRefundLine(order?.issue?.item ?? '');
    setRetryKey(crypto.randomUUID());
    setModal('refund');
  }
  const tabs = !!state.settlements;
  async function loadSample() {
    const result = await act('/settlements/import', { sample: true }, 'Sample settlement imported');
    if (result) setSelected(result.id);
  }
  return <Page title={isRefunds ? 'Refunds' : 'Settlements'} description={isRefunds ? 'Review diner issues and track refunds to the original payment.' : 'Match partner payouts against payments, fees and refunds.'} actions={isRefunds ? <button className="btn primary" disabled={state.user.role === 'accountant' || !state.refundable?.length} onClick={() => beginRefund()}><Plus size={17}/> New refund</button> : <><button className="btn" onClick={loadSample}><FileSpreadsheet size={17}/> Load sample</button><button className="btn primary" onClick={() => setModal('import')}><Upload size={17}/> Import CSV</button></>}>
    {tabs && <div className="tab-bar"><Segments values={[[ 'settlements', 'Settlements' ], ['refunds', 'Refunds']]} value={mode} onChange={navigate}/></div>}
    {isRefunds ? <div className="stack">
      <section className="panel padded stack"><h2>Diner issues</h2>{state.refundable?.filter((item) => item.issue).length ? state.refundable.filter((item) => item.issue).map((item) => <div className="data-row" key={item.id}><div className="grow"><strong>DD-{item.number}</strong><small>{item.issue.message}</small></div><button className="btn small" disabled={state.user.role === 'accountant'} onClick={() => beginRefund(item)}>Review refund</button></div>) : <Empty title="No diner issues"/>}</section>
      <section className="panel padded stack"><h2>Refund history</h2>{state.refunds?.length ? state.refunds.map((refund) => <div className="data-row" key={refund.ref}><div className="grow"><strong>{refund.ref} · {money(refund.amount)}</strong><small>{refund.reason}</small></div><Chip status={refund.status}/>{refund.status === 'started' && state.demo && state.user.role !== 'accountant' && <button className="btn small" onClick={() => act('/refunds/' + refund.ref + '/complete', {}, 'Mock partner confirmed refund')}>Simulate completion</button>}</div>) : <Empty title="No refunds yet"/>}</section>
    </div> : entry ? <div className="split-layout"><section className="panel padded stack">
      <div className="panel-head"><div><h2>Partner payout</h2><p>Imported at {time(entry.created)}</p></div><Chip status={entry.status}/></div>
      <Field label="Imported file"><select value={entry.id} onChange={(event) => setSelected(event.target.value)}>{state.settlements.map((item) => <option key={item.id} value={item.id}>{new Date(item.created).toLocaleString()} · {money(item.received)}</option>)}</select></Field>
      <div className="amount-list">{[['Order payments', entry.sales], ['Partner fees', entry.fees], ['Refunds', entry.refunds], ['Expected payout', entry.expected], ['Received in bank', entry.received], ['Difference', entry.difference]].map(([name, value]) => <div key={name} className={name === 'Difference' ? 'total' : ''}><span>{name}</span><strong className={name === 'Difference' && value < 0 ? 'negative' : ''}>{money(value)}</strong></div>)}</div>
      <button className="btn" onClick={() => download('settlement-proof.csv', proofCsv(entry))}><Download size={16}/> Export file and proof</button>
    </section><aside className="panel padded stack aside-start"><h2>Exception details</h2>{entry.proof.length > 0 ? entry.proof.map((item, index) => <div key={index} className="stack compact"><Notice>{item.reason}{item.amount && ' · ' + money(item.amount)}</Notice>{entry.records.filter((row) => item.lines.includes(row.line)).map((row) => <div className="data-row" key={row.line}><span className="grow">Line {row.line} · {row.id}</span><strong>{money(row.amount)}</strong></div>)}</div>) : <Empty title="No discrepancies"/>}
      {['open', 'sent'].includes(entry.status) && <div className="button-row"><button className="btn" onClick={() => setModal('sent')}>Mark as sent</button><button className="btn" onClick={() => setModal('accepted')}>Accept difference</button>{entry.difference < 0 && <button className="btn primary" onClick={() => setModal('corrected')}>Record correction</button>}</div>}
      <h3>History</h3>{entry.events.map((event, index) => <div className="data-row" key={index}><div className="grow"><strong>{event.note}</strong><small>{event.by} · {time(event.at)}</small></div></div>)}
    </aside></div> : <section className="panel"><Empty icon={FileSpreadsheet} title="No settlement files yet" detail="Import a partner CSV or run the sample reconciliation."/></section>}
    {modal === 'import' && <Modal title="Import settlement" close={() => setModal(null)}><form className="stack" onSubmit={async (event) => {
      event.preventDefault();
      if (!file) return;
      const result = await act('/settlements/import', { csv: await file.text() }, 'Settlement imported');
      if (result) { setSelected(result.id); setModal(null); setFile(null); }
    }}><p>The file needs three columns: type, id and amount.</p><Field label="Settlement CSV"><input type="file" accept=".csv,text/csv" required onChange={(event) => setFile(event.target.files[0])}/></Field><button className="btn primary">Run reconciliation</button></form></Modal>}
    {modal === 'refund' && <Modal title="Start a refund" close={() => setModal(null)}><form className="stack" onSubmit={async (event) => {
      event.preventDefault(); const form = values(event);
      const body = { orderId: refundOrder, itemId: refundLine || undefined, amount: selectedItem?.amount ?? paisa(form.amount), reason: form.reason };
      if (await act('/refunds', body, 'Refund started', retryKey)) setModal(null);
    }}>
      <Field label="Completed direct order">
        <select name="orderId" value={refundOrder} onChange={(event) => { setRefundOrder(event.target.value); setRefundLine(''); }} required>
          <option value="">Select order</option>
          {state.refundable.map((item) => <option key={item.id} value={item.id}>DD-{item.number} · {money(item.remaining)} remaining</option>)}
        </select>
      </Field>
      {selectedOrder && <Field label="Dish including GST">
        <select value={refundLine} onChange={(event) => setRefundLine(event.target.value)}>
          <option value="">Custom amount</option>
          {selectedOrder.items.map((item) => <option key={item.itemId} value={item.itemId}>{item.quantity} × {item.name} · {money(item.amount)}</option>)}
        </select>
      </Field>}
      {!selectedItem && amountField('Refund amount (₹)', 'amount', 0)}
      <Field label="Reason"><input key={refundOrder} name="reason" defaultValue={selectedOrder?.issue?.message} required maxLength="160"/></Field>
      <button className="btn primary">Start refund {selectedItem && money(selectedItem.amount)}</button>
    </form></Modal>}
    {['sent', 'accepted', 'corrected'].includes(modal) && <Modal title={({ sent: 'Mark proof as sent', accepted: 'Accept difference', corrected: 'Record payout correction' })[modal]} close={() => setModal(null)}><form className="stack" onSubmit={async (event) => {
      event.preventDefault(); const form = values(event);
      if (await act('/settlements/' + entry.id + '/action', { action: modal, note: form.note, amount: form.amount == null ? undefined : paisa(form.amount) }, 'Settlement updated')) setModal(null);
    }}>{modal === 'corrected' && amountField('Correction received (₹)', 'amount', -entry.difference)}<Field label="Note"><input name="note" required maxLength="160"/></Field><button className="btn primary">Save update</button></form></Modal>}
  </Page>;
}

export function Reports({ state, act }) {
  const [date, setDate] = useState(day);
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');
  const [close, setClose] = useState(false);
  const today = date === state.report.day;
  useEffect(() => {
    if (today) return;
    let ignore = false;
    api('/reports?day=' + date).then((data) => { if (!ignore) { setReport(data); setError(''); } }).catch((failure) => { if (!ignore) setError(failure.message); });
    return () => { ignore = true; };
  }, [date, today, state.revision]);
  const data = today ? state.report : report?.day === date ? report : null;
  const metric = data ? [['Net food sales', money(data.sales), CircleDollarSign], ['Paid orders', data.count, ReceiptText], ['Cash recorded', money(data.cash), Archive], ['Refunds completed', money(data.refunds), ClipboardList]] : [];
  return <Page title="Day report" description="Sales and contribution by order channel." actions={<><input type="date" aria-label="Reporting date" value={date} onChange={(e) => { if (e.target.value) setDate(e.target.value); }}/><button className="btn" disabled={!data} onClick={() => download('dinely-' + date + '.csv', 'channel,orders,sales,tax,fees,food_cost\n' + data.channels.map((item) => [item.channel,item.orders, ...[item.sales,item.tax,item.fees,item.foodCost].map((value) => (value / 100).toFixed(2))].join(',')).join('\n'))}><Download size={17}/> Export</button>{state.user.role === 'owner' && <button className="btn primary" disabled={!data || !!data.close} onClick={() => setClose(true)}>Close day</button>}</>}>
    {error && !today && <Notice>{error}</Notice>}{!data && !error && <Loading text="Loading report…"/>}
    {data && <><div className="metrics">{metric.map(([label, value, Icon]) => <article className="panel metric" key={label}><div><span>{label}</span><strong>{value}</strong></div><span className="metric-icon tone-neutral"><Icon size={21}/></span></article>)}</div>
      {data.close && <Notice>Day closed by {data.close.by} · Cash difference {money(data.close.difference)}</Notice>}
      <div className="split-layout"><section className="panel padded stack"><h2>Channels</h2>
        <div className="data-list">{data.channels.map((entry) => <div className="data-row" key={entry.channel}><div className="grow"><strong className="capitalize">{entry.channel}</strong><small>{entry.orders} orders · {money(entry.fees)} flat fees{entry.missingRecipe ? ' · Missing recipes' : ''}</small></div><div><small>Sales</small><strong>{money(entry.sales)}</strong></div><div><small>After ingredients and fees</small><strong>{entry.missingRecipe ? 'Incomplete' : money(entry.sales - entry.foodCost - entry.fees)}</strong></div></div>)}</div>
        {!data.count && <Empty title="No sales on this date"/>}
      </section><aside className="panel padded stack aside-start"><h2>Top dishes</h2>{data.dishes.length ? data.dishes.slice(0, 8).map((dish) => <div className="data-row" key={dish.name}><span className="grow">{dish.name}</span><strong>{dish.quantity} sold</strong></div>) : <Empty title="No items sold" icon={ChefHat}/>}</aside></div>
    </>}
    {close && <Modal title="Close day" close={() => setClose(false)}><form className="stack" onSubmit={async (event) => {
      event.preventDefault(); const form = values(event);
      if (await act('/reports/close', { day: date, counted: paisa(form.counted), note: form.note }, 'Day closed')) { if (!today) setReport(await api('/reports?day=' + date)); setClose(false); }
    }}>{amountField('Counted cash (₹)', 'counted', data.cash)}<Field label="Cash difference note"><input name="note" maxLength="240"/></Field><button className="btn primary">Record day close</button></form></Modal>}
  </Page>;
}

export function Settings({ state, act, outletOnly }) {
  const [tab, setTab] = useState(outletOnly ? 'Outlet' : 'Staff');
  const [dialog, setDialog] = useState('');
  const owner = state.user.role === 'owner';
  const outlet = state.outlet;
  return <Page title="Settings" description="Manage your outlet, staff roles and registered devices.">
    <div className="tab-bar"><Segments values={['Staff', 'Outlet', 'Devices', 'Audit history']} value={tab} onChange={setTab}/></div>
    {tab === 'Staff' && <section className="panel padded stack"><div className="panel-head"><h2>Staff members</h2><button className="btn primary" onClick={() => setDialog('staff')}><Plus size={17}/> Add staff member</button></div>
      {state.staff.map((member) => <div key={member.id} className="data-row"><span className="avatar">{member.name.split(' ').slice(0, 2).map((word) => word[0]).join('')}</span><div className="grow"><strong>{member.name}</strong><small>{member.email} · {member.role}</small></div><Chip status={member.active ? 'free' : 'cancelled'}>{member.active ? 'Active' : 'Ended'}</Chip>
        {(owner || !['owner', 'manager'].includes(member.role)) && member.id !== state.user.id && <><button className="btn small" onClick={() => act('/settings/staff/' + member.id + '/action', { action: 'sign-out' }, 'Sessions ended')}>Sign out</button><button className="btn small" onClick={() => act('/settings/staff/' + member.id + '/action', { action: member.active ? 'end' : 'restore' }, 'Access updated')}>{member.active ? 'End access' : 'Restore access'}</button></>}
      </div>)}
    </section>}
    {tab === 'Outlet' && <section className="panel padded stack narrow"><div className="panel-title"><Settings2 size={18}/><h2>{outlet.name} · {outlet.area}</h2></div>
      <form className="stack" onSubmit={(event) => {
        event.preventDefault(); const form = values(event);
        act('/settings/outlet', { direct: form.direct === 'on', licence: form.licence, licenceExpiry: form.licenceExpiry || null, radius: Number(form.radius), minimum: paisa(form.minimum), dinerFee: paisa(form.dinerFee), restaurantFee: paisa(form.restaurantFee), taxBps: Math.round(Number(form.tax) * 100) }, 'Outlet settings saved');
      }}><fieldset className="stack fieldset-reset" disabled={!owner}>
        <label className="check"><input type="checkbox" name="direct" defaultChecked={outlet.direct}/> Accept direct orders</label>
        <div className="form-cols"><Field label="Food licence number"><input name="licence" pattern="[0-9]{14}" required defaultValue={outlet.licence}/></Field><Field label="Delivery radius (km)"><input name="radius" type="number" min="1" max="30" step=".1" required defaultValue={outlet.radius}/></Field></div>
        <Field label="Licence expiry (optional)"><input type="date" name="licenceExpiry" defaultValue={outlet.licenceExpiry ?? ''}/></Field>
        {outlet.licenceExpiry && outlet.licenceExpiry < day() && <Notice>Licence expired. Direct ordering is paused.</Notice>}
        <div className="form-cols">{amountField('Minimum food order (₹)', 'minimum', outlet.minimum)}{amountField('Diner flat fee (₹)', 'dinerFee', outlet.dinerFee)}</div>
        <div className="form-cols">{amountField('Restaurant flat fee (₹)', 'restaurantFee', outlet.restaurantFee)}<Field label="Each GST component (%)"><input name="tax" type="number" min="0" max="50" step=".01" required defaultValue={outlet.taxBps / 100}/></Field></div>
        {owner && <button className="btn primary">Save settings</button>}
      </fieldset></form>
    </section>}
    {tab === 'Devices' && <section className="panel padded stack"><div className="panel-head"><h2>Registered devices</h2><button className="btn primary" onClick={() => setDialog('device')}><Plus size={17}/> Register this browser</button></div>
      {state.devices.length ? state.devices.map((device) => <div key={device.id} className="data-row"><div className="grow"><strong>{device.name}</strong><small>{device.current ? 'This browser' : 'Registered tablet'} · {time(device.at)}</small></div><Chip status={device.active ? 'free' : 'cancelled'}>{device.active ? 'Active' : 'Blocked'}</Chip>{device.active && <button className="btn small" onClick={() => act('/settings/device/' + device.id + '/block', {}, 'Device blocked')}>Block device</button>}</div>) : <Empty title="No registered devices" detail="Register this browser to allow quick PIN sign-in."/>}
    </section>}
    {tab === 'Audit history' && <section className="panel padded stack"><h2>Audit history</h2>{state.audit.map((item) => <div className="data-row" key={item.id}><div className="grow"><strong>{item.action}</strong><small>{item.detail}</small></div><span>{item.by}</span><small>{time(item.at)}</small></div>)}</section>}
    {dialog === 'device' && <Modal title="Register this browser" close={() => setDialog('')}><form className="stack" onSubmit={async (event) => {
      event.preventDefault(); if (await act('/settings/device', values(event), 'Browser registered')) setDialog('');
    }}><Field label="Device name"><input name="name" required placeholder="e.g. Kitchen tablet"/></Field><button className="btn primary">Register device</button></form></Modal>}
    {dialog === 'staff' && <Modal title="Add staff member" close={() => setDialog('')}><form className="stack" onSubmit={async (event) => {
      event.preventDefault(); if (await act('/settings/staff', values(event), 'Staff access created')) setDialog('');
    }}><Field label="Full name"><input name="name" required/></Field><Field label="Email"><input name="email" type="email" required/></Field><div className="form-cols"><Field label="Role"><select name="role">{(owner ? ['owner', 'manager', 'waiter', 'cashier', 'kitchen', 'store', 'accountant'] : ['waiter', 'cashier', 'kitchen', 'store', 'accountant']).map((role) => <option key={role} value={role}>{role}</option>)}</select></Field><Field label="PIN"><input name="pin" inputMode="numeric" pattern="[0-9]{4,6}" required/></Field></div><Field label="Password"><input name="password" type="password" minLength="10" required/></Field><button className="btn primary">Create staff access</button></form></Modal>}
  </Page>;
}

