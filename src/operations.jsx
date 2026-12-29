import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Banknote, ChefHat, CircleAlert, CreditCard, Minus, Plus, Printer, ReceiptText, Send, ShoppingBag, Smartphone, Trash2, Utensils } from 'lucide-react';
import { api, Chip, Empty, Field, lineTotal, Loading, Modal, money, Notice, orderName, Page, paisa, printTicket, Search, Segments, tableName, time, useTask } from './ui';
import { t } from './locale';

export function DishCard({ dish, onClick }) {
  return <button className="dish-card" disabled={dish.soldOut} onClick={() => onClick(dish)}>
    <span className={'food-dot ' + (dish.veg ? 'veg' : 'nonveg')} aria-label={dish.veg ? 'Vegetarian' : 'Non-vegetarian'}/>
    <strong>{dish.name}</strong><span>{money(dish.price, 0)}{dish.soldOut ? <small>Sold out</small> : <span className="dish-add"><Plus size={16}/></span>}</span>
  </button>;
}

export function DishPicker({ menu, onPick, initialSearch = '' }) {
  const [category, setCategory] = useState('All dishes');
  const [search, setSearch] = useState(initialSearch);
  const [veg, setVeg] = useState(false);
  const all = ['All dishes', ...new Set(menu.map((dish) => dish.category))];
  const shown = menu.filter((dish) => (category === 'All dishes' || dish.category === category) && (!veg || dish.veg) && dish.name.toLowerCase().includes(search.toLowerCase()));
  return <><div className="picker-toolbar"><Search value={search} onChange={setSearch} placeholder="Search dishes"/><label className="check"><input type="checkbox" checked={veg} onChange={(e) => setVeg(e.target.checked)}/> Vegetarian</label></div>
    <Segments values={all} value={category} onChange={setCategory}/>
    {shown.length ? <div className="dish-grid">{shown.map((dish) => <DishCard key={dish.id} dish={dish} onClick={onPick}/>)}</div> : <Empty title="No dishes match"/>}
  </>;
}

export function ItemDialog({ dish, modifiers, close, add }) {
  return <Modal title={dish.name} subtitle={money(dish.price) + ' · ' + dish.station} close={close}>
    <form className="stack" onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      add({ menuId: dish.id, version: dish.version, quantity: Number(form.get('quantity')), options: [...form.getAll('options'), ...form.getAll('spice')].filter(Boolean), note: form.get('note') });
      close();
    }}>
      <small>Allergens · {dish.allergen || 'Not checked. Please ask the restaurant.'}</small>
      <Field label="Quantity"><input name="quantity" type="number" min="1" max="50" defaultValue="1" required/></Field>
      {dish.options.some((id) => id !== 'extra-paneer') && <fieldset>
        <legend>Spice level {dish.spiceRequired ? '(required)' : ''}</legend>
        {!dish.spiceRequired && <label className="check"><input type="radio" name="spice" value="" defaultChecked/>Regular</label>}
        {dish.options.filter((id) => id !== 'extra-paneer').map((id) =>
          <label className="check" key={id}><input type="radio" name="spice" value={id} required={dish.spiceRequired}/>{modifiers[id].name}</label>)}
      </fieldset>}
      {dish.options.includes('extra-paneer') && <label className="check">
        <input type="checkbox" name="options" value="extra-paneer"/>Extra paneer +{money(modifiers['extra-paneer'].price)}
      </label>}
      <Field label="Kitchen note"><input name="note" maxLength="160" placeholder="Optional"/></Field>
      <button className="btn primary"><Plus size={17}/> Add to order</button>
    </form>
  </Modal>;
}

export function DraftList({ items, menu, modifiers, update }) {
  return <div className="lines">{items.map((line, index) => {
    const dish = menu.find((entry) => entry.id === line.menuId);
    if (!dish) return null;
    const options = line.options.map((option) => modifiers[option]).filter(Boolean);
    return <div className="line" key={index}><div><strong>{dish.name}</strong><small>{options.map((option) => option.name).join(', ')}{options.length > 0 && line.note ? ' · ' : ''}{line.note}</small></div>
      <div className="stepper"><button aria-label={'Remove one ' + dish.name} onClick={() => update(index, line.quantity - 1)}><Minus size={14}/></button><span>{line.quantity}</span><button disabled={line.quantity === 50} aria-label={'Add one ' + dish.name} onClick={() => update(index, line.quantity + 1)}><Plus size={14}/></button></div>
      <strong>{money(lineTotal({ ...line, price: dish.price, modifiers: options }))}</strong>
    </div>;
  })}</div>;
}

export function useDraft(key) {
  const [items, setItems] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem(key)) ?? []; } catch { return []; }
  });
  useEffect(() => { sessionStorage.setItem(key, JSON.stringify(items)); }, [key, items]);
  const add = (line) => setItems((current) => {
    const match = current.findIndex((entry) => entry.menuId === line.menuId && entry.version === line.version && entry.note === line.note && entry.options.join() === line.options.join());
    if (match < 0 || current[match].quantity + line.quantity > 50) return [...current, line];
    return current.map((entry, index) => index === match ? { ...entry, quantity: entry.quantity + line.quantity } : entry);
  });
  const update = (position, quantity) => setItems((current) => current.flatMap((entry, index) => index !== position ? [entry] : quantity ? [{ ...entry, quantity }] : []));
  return { items, setItems, add, update };
}

export function Orders({ state, route, navigate, act, canPay }) {
  const [, context, identifier] = route;
  const table = context === 'table' ? state.floor.find((entry) => entry.id === Number(identifier)) : null;
  const order = table ? state.orders.find((entry) => entry.id === table.orderId) : context === 'takeaway' ? state.orders.find((entry) => entry.id === identifier) : null;
  const [selected, setSelected] = useState(null);
  const [voiding, setVoiding] = useState(null);
  const draftKey = ['dd-order', state.user.id, ...route, table?.since].join('-');
  const [alert, setAlert] = useState(() => sessionStorage.getItem(draftKey + '-alert') ?? order?.alert ?? '');
  const draft = useDraft(draftKey);
  const [unsent, setUnsent] = useState(() => !!sessionStorage.getItem(draftKey + '-retry'));
  const [turn] = useState(table?.since);
  const menu = state.menu.map((dish) => {
    const locked = order?.lockedMenu?.find((entry) => entry.id === dish.id);
    return locked ? { ...locked, soldOut: dish.soldOut } : dish;
  });
  const [filter, setFilter] = useState('all');
  const [sending, setSending] = useState(false);
  const channels = [['all', 'All channels'], ['dine-in', 'Dine-in'], ['takeaway', 'Takeaway'], ['direct', 'Direct']];
  if (!context) {
    const orders = [...state.orders].reverse().filter((entry) => filter === 'all' || entry.channel === filter);
    return <Page title="Orders" description="Dine-in, takeaway and online orders in one place." actions={<button className="btn primary" onClick={() => navigate('orders/takeaway')}><Plus size={17}/> New takeaway</button>}>
      <section className="panel padded stack"><Segments values={channels} value={filter} onChange={setFilter}/>
        {orders.length ? <div className="data-list">{orders.map((entry) => <div className="data-row" key={entry.id}><span className="row-icon"><ShoppingBag size={18}/></span><div className="grow"><strong>{orderName(entry)}</strong><small>DD-{entry.number} · {entry.channel} · {time(entry.created)}</small></div><Chip status={entry.status}/>
          {entry.channel !== 'direct' && entry.status !== 'paid' && <button className="btn small" onClick={() => navigate(entry.tableId ? 'orders/table/' + entry.tableId : 'orders/takeaway/' + entry.id)}>Open <ArrowRight size={14}/></button>}
          {canPay && entry.billId && <button className="btn small" onClick={() => navigate('billing/' + entry.id)}>Receipt</button>}
        </div>)}</div> : <Empty title="No orders on this channel"/>}
      </section></Page>;
  }
  if (context === 'table' && !table) return <Empty title="Table not found"/>;
  if (table && turn !== table.since) return <Notice>The table has changed. Reopen it from the floor to review the current order.</Notice>;
  const blocked = !!order?.billing || table && !['seated', 'ready'].includes(table.status);
  const subtotal = draft.items.reduce((sum, item) => {
    const dish = menu.find((entry) => entry.id === item.menuId);
    return sum + (dish ? lineTotal({ ...item, price: dish.price, modifiers: item.options.map((id) => state.modifiers[id]).filter(Boolean) }) : 0);
  }, 0);
  async function send() {
    if (sending || !draft.items.length) return;
    setSending(true);
    const body = { channel: table ? 'dine-in' : 'takeaway', tableId: table?.id, tableSince: turn, orderId: order?.id, items: draft.items, alert };
    const retryKey = draftKey + '-retry';
    const previous = JSON.parse(sessionStorage.getItem(retryKey) || 'null');
    const sameDraft = previous && previous.body.alert === alert && JSON.stringify(previous.body.items) === JSON.stringify(draft.items);
    const request = sameDraft ? previous : { key: crypto.randomUUID(), body };
    sessionStorage.setItem(retryKey, JSON.stringify(request));
    const result = await act('/orders', request.body, (response) => 'KOT-' + response.kot + ' sent · planned ' + time(response.readyAt), request.key);
    setUnsent(!result);
    setSending(false);
    if (result) {
      draft.setItems([]);
      sessionStorage.removeItem(retryKey);
      sessionStorage.removeItem(draftKey + '-alert');
      if (!table && !identifier) navigate('orders/takeaway/' + result.orderId);
    }
  }
  return <Page title={table ? tableName(table.id) + ' order' : order ? orderName(order) + ' · Takeaway' : 'New takeaway'} description={table ? table.section + ' · ' + table.party + ' guests' : 'Send items directly to the kitchen.'} actions={<button className="btn" onClick={() => navigate(table ? 'floor' : 'orders')}><ArrowLeft size={16}/>{table ? 'Floor plan' : 'Orders'}</button>}>
    <div className="split-layout"><section className="panel padded stack"><div className="panel-title"><Utensils size={18}/><h2>Menu</h2></div>
      {blocked ? <Notice>{table?.status === 'billing' || order?.billing ? 'This order is locked for billing.' : 'Seat this table before taking an order.'}</Notice> : <DishPicker menu={menu} onPick={setSelected}/>}
    </section><aside className="panel padded stack aside-start"><div className="panel-title"><ShoppingBag size={19}/><h2>Current order</h2></div>
      {!!order?.items.length && <><h3 className="field-caption">Sent to kitchen</h3><div className="lines">{order.items.map((item) => <div className={'line ' + (item.status === 'void' ? 'void-line' : '')} key={item.itemId}><div><strong>{item.quantity} × {item.name}</strong><small>{item.modifiers.map((modifier) => modifier.name).join(', ') || (item.status === 'blocked' ? 'Kitchen cannot make this dish' : 'KOT-' + item.kot)}</small></div><span>{money(lineTotal(item))}</span>{!blocked && item.status !== 'void' && <button className="icon-btn" aria-label={'Void ' + item.name} onClick={() => setVoiding(item)}><Trash2 size={15}/></button>}</div>)}</div></>}
      {!!draft.items.length && <><h3 className="field-caption">Unsent items</h3><DraftList {...draft} menu={menu} modifiers={state.modifiers}/><div className="total"><span>Unsent subtotal</span><strong>{money(subtotal)}</strong></div></>}
      {!order?.items.length && !draft.items.length && <Empty title="Add a dish to get started" icon={Utensils}/>}
      {unsent && <Notice>Kitchen receipt unconfirmed. The draft is saved on this tab. Retry the same order to check it.</Notice>}
      {!blocked && <><Field label="Allergy note for kitchen"><input value={alert} onChange={(event) => { setAlert(event.target.value); sessionStorage.setItem(draftKey + '-alert', event.target.value); }} maxLength={240} placeholder="Optional · e.g. Allergy: nuts"/></Field><button className="btn primary" disabled={sending || !draft.items.length} onClick={send}><Send size={17}/>{sending ? 'Sending…' : unsent ? 'Retry kitchen order' : 'Send to kitchen'}</button></>}
      {order?.status === 'ready' && <button className="btn" onClick={() => act('/orders/' + order.id + '/serve', {}, 'Order served')}>Mark served</button>}
      {order && canPay && <button className="btn" onClick={() => navigate('billing/' + order.id)}><ReceiptText size={17}/> {order.billId ? 'View receipt' : 'Open bill'}</button>}
      {order && table && !canPay && table.status !== 'billing' && <button className="btn" onClick={() => act('/tables/' + table.id + '/action', { action: 'bill' }, 'Bill requested')}>Request bill</button>}
    </aside></div>
    {selected && <ItemDialog dish={selected} modifiers={state.modifiers} add={draft.add} close={() => setSelected(null)}/>}
    {voiding && <Modal title={'Void ' + voiding.name} close={() => setVoiding(null)}><form className="stack" onSubmit={async (event) => {
      event.preventDefault(); const values = Object.fromEntries(new FormData(event.currentTarget));
      if (await act('/orders/' + order.id + '/items/' + voiding.itemId + '/void', values, 'Dish voided')) setVoiding(null);
    }}><Field label="Reason"><input name="reason" required maxLength={160}/></Field><Field label="Manager PIN"><input name="pin" type="password" inputMode="numeric" pattern="[0-9]{4,6}" required/></Field><button className="btn primary">Confirm void</button></form></Modal>}
  </Page>;
}

const laneNames = [['awaiting', 'New online'], ['queued', 'To prepare'], ['cooking', 'In progress'], ['ready', 'At the pass']];

export function Kitchen({ state, act }) {
  const [station, setStation] = useState('All stations');
  const [availability, setAvailability] = useState(false);
  const [dishSearch, setDishSearch] = useState('');
  const [decline, setDecline] = useState(null);
  const orders = [...state.kitchen].sort((a, b) => a.created - b.created);

  function tickets(stage) {
    return orders.flatMap((order) => {
      if (stage === 'awaiting') return order.status === 'awaiting' ? [{ order, items: order.items, label: 'Direct order', key: order.id }] : [];
      if (order.status === 'awaiting') return [];
      if (stage === 'ready') {
        if (['ready', 'picked-up'].includes(order.status) && station === 'All stations') return [{ order, items: order.items.filter((item) => item.status !== 'void'), label: 'Pass', key: order.id }];
        if (station === 'All stations') return [];
      }
      const groups = new Map();
      for (const item of order.items) {
        const itemStage = ['blocked', 'void'].includes(item.status) ? 'queued' : item.status;
        if (itemStage !== stage || item.voidAck || station !== 'All stations' && item.station !== station) continue;
        const key = order.id + ':' + item.kot + ':' + item.station;
        if (!groups.has(key)) groups.set(key, { order, items: [], label: item.station + ' · KOT-' + item.kot, key });
        groups.get(key).items.push(item);
      }
      return [...groups.values()];
    });
  }

  function renderTicket({ order, items, label, key }, stage) {
    const actions = (action, rows = items, extra = {}) => act('/kitchen/' + order.id, { action, itemIds: rows.map((item) => item.itemId), ...extra }, 'Kitchen updated');
    const alert = items.some((item) => item.status !== 'void' && item.acknowledged === false);
    const active = items.filter((item) => item.status !== 'void');
    const voided = items.filter((item) => item.status === 'void');
    const overdue = stage === 'awaiting' && Date.now() - order.created >= 120000;
    return <article className="ticket" key={key}><div className="ticket-heading"><div><span>{label}</span><h3>{orderName(order)}</h3></div><Chip status={stage === 'ready' ? order.status : stage}/></div>
      {order.alert && alert && <div className="kitchen-alert"><CircleAlert size={18}/><strong>{order.alert}</strong></div>}
      <ul>{items.map((item) => {
        const late = stage !== 'ready' && item.readyAt && Date.now() > item.readyAt;
        const dueSoon = item.readyAt && Date.now() >= item.readyAt - (item.readyAt - item.sentAt) * 0.2;
        return <li className={item.status === 'void' ? 'void-line' : ''} key={item.itemId}>
          <strong>{item.quantity} × {item.name}</strong>
          <small>{[item.note, ...item.modifiers.map((option) => option.name), item.voidReason].filter(Boolean).join(' · ')}</small>
          {item.status === 'blocked' && <small>Cannot make</small>}
          {item.readyAt && stage !== 'ready' && <small className={late ? 'negative' : ''}>
            {late ? 'Late · ' : dueSoon ? 'Due soon · ' : ''}Start {time(item.startAt)} · Ready {time(item.readyAt)}
          </small>}
        </li>;
      })}</ul>
      {overdue && <div className="kitchen-alert">Waiting over two minutes. Accept or decline before automatic refund.</div>}
      {stage === 'awaiting' && <form className="ticket-actions" onSubmit={(event) => { event.preventDefault(); actions('accept', [], { minutes: Number(new FormData(event.currentTarget).get('minutes')) }); }}><input name="minutes" aria-label="Preparation minutes" type="number" min="5" max="120" defaultValue="20" required/><button className="btn primary">Accept</button><button type="button" className="btn" onClick={() => setDecline(order)}>Decline</button></form>}
      {stage === 'queued' && <div className="ticket-actions">
        {alert ? <button className="btn primary" onClick={() => actions('ack', active)}>{t('Read and understood')}</button> : !!active.length && <button className="btn primary" onClick={() => actions('start', active)}>{t('Start')}</button>}
        {!!voided.length && <button className="btn" onClick={() => actions('void-ack', voided)}>Acknowledge void</button>}
        {!!active.filter((item) => item.status === 'queued').length && <button className="btn" onClick={() => actions('blocked', active.filter((item) => item.status === 'queued'))}>Cannot make</button>}
      </div>}
      {stage === 'cooking' && <button className="btn primary" onClick={() => actions('ready')}>{t('Mark ready')}</button>}
      {stage !== 'awaiting' && <button type="button" className="btn small print-hide" onClick={printTicket}><Printer size={14}/> {t('Print ticket')}</button>}
      {stage === 'ready' && order.channel === 'direct' && ['ready', 'picked-up'].includes(order.status) && <button className="btn primary" onClick={() => actions(order.status === 'picked-up' ? 'delivered' : order.fulfilment === 'pickup' ? 'collected' : 'picked-up', [])}>{order.status === 'picked-up' ? 'Mark delivered' : order.fulfilment === 'pickup' ? 'Mark collected' : 'Simulate rider pickup'}</button>}
    </article>;
  }
  return <div className="kitchen"><Page title="Kitchen display" description="Live tickets by station and preparation stage." actions={<button className="btn" onClick={() => setAvailability(true)}><ChefHat size={17}/> Dish availability</button>}>
    <Segments values={['All stations', 'Tandoor', 'Curry', 'Drinks']} value={station} onChange={setStation}/>
    <div className="kitchen-board">{laneNames.map(([key, title]) => {
      const cards = tickets(key);
      return <section className="lane" key={key}><h2>{title}<span>{cards.length}</span></h2>{cards.length ? cards.map((entry) => renderTicket(entry, key)) : <Empty title="No tickets"/>}</section>;
    })}</div>
  </Page>
    {decline && <Modal title={'Decline ' + orderName(decline)} close={() => setDecline(null)}>
      <form className="stack" onSubmit={async (event) => {
        event.preventDefault();
        const reason = new FormData(event.currentTarget).get('reason');
        if (await act('/kitchen/' + decline.id, { action: 'reject', reason }, 'Order declined and refunded')) setDecline(null);
      }}>
        <Field label="Reason for declining"><input name="reason" maxLength="160" required/></Field>
        <button className="btn primary">Decline and refund</button>
      </form>
    </Modal>}
    {availability && <Modal title="Dish availability" close={() => setAvailability(false)}><div className="stack"><Search value={dishSearch} onChange={setDishSearch} placeholder="Search dishes"/><div className="scroll-list">{state.kitchenMenu.filter((entry) => entry.name.toLowerCase().includes(dishSearch.toLowerCase())).map((dish) => <div className="data-row" key={dish.id}><span className="grow">{dish.name}</span><button className="btn small" onClick={() => act('/menu/' + dish.id + '/availability', { soldOut: !dish.soldOut }, 'Availability updated')}>{dish.soldOut ? 'Restore' : 'Mark sold out'}</button></div>)}</div></div></Modal>}</div>;
}

export function BillLines({ order, totals }) {
  return <><div className="lines">{order.items.filter((item) => item.status !== 'void').map((item) => <div className="line" key={item.itemId}><div><strong>{item.quantity} × {item.name}</strong><small>{item.modifiers.map((entry) => entry.name).join(', ')}</small></div><strong>{money(lineTotal(item))}</strong></div>)}</div>
    {totals && <div className="amount-list"><div><span>Subtotal</span><strong>{money(totals.subtotal)}</strong></div>{!!totals.discount && <div><span>Discount</span><strong>−{money(totals.discount)}</strong></div>}<div><span>Taxable amount</span><strong>{money(totals.taxable)}</strong></div><div><span>CGST</span><strong>{money(totals.cgst)}</strong></div><div><span>SGST</span><strong>{money(totals.sgst)}</strong></div><div className="total"><span>Total</span><strong>{money(totals.total)}</strong></div></div>}</>;
}

export function Billing({ state, route, navigate, act }) {
  const order = state.orders.find((entry) => entry.id === route[1]);
  const receipt = state.bills.find((entry) => entry.id === order?.billId);
  const [discount, setDiscount] = useState('0');
  const [guestId, setGuestId] = useState('');
  const [guest, setGuest] = useState(null);
  const [guestError, setGuestError] = useState('');
  const [points, setPoints] = useState('');
  const [shares, setShares] = useState(1);
  const [percentage, setPercentage] = useState(false);
  const [gstin, setGstin] = useState('');
  const [split, setSplit] = useState('amount');
  const [chosen, setChosen] = useState([]);
  const paymentAttempt = useRef(null);
  const [reason, setReason] = useState('');
  const [pin, setPin] = useState('');
  const [method, setMethod] = useState('cash');
  const [amount, setAmount] = useState('');
  const [tendered, setTendered] = useState('');
  const [quote, setQuote] = useState(null);
  const [quoteError, setQuoteError] = useState('');
  const task = useTask();
  const orderId = order?.id;
  const billing = order?.billing;
  const signature = order?.items.map((item) => item.itemId + item.status).join() ?? '';
  const pricing = Number(points) > 0 ? { guestId: guest?.id, loyaltyPoints: Number(points) }
    : { ...(percentage ? { discountBps: paisa(discount) } : { discount: paisa(discount) }), guestId: guest?.id };
  const quoteRequest = JSON.stringify({ ...pricing, shares });
  useEffect(() => {
    if (!orderId || receipt) return;
    let cancelled = false;
    setQuote(null);
    setQuoteError('');
    const timer = setTimeout(() => {
      api('/billing/' + orderId + '/quote', JSON.parse(quoteRequest)).then((totals) => {
        if (!cancelled) { setQuote(totals); setQuoteError(''); }
      }).catch((error) => { if (!cancelled) { setQuote(null); setQuoteError(error.message); } });
    }, 120);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [orderId, quoteRequest, signature, billing?.totals.total, receipt?.id]);
  if (!order || order.channel === 'direct') {
    const tabs = state.orders.filter((entry) => entry.channel !== 'direct');
    return <Page title="Billing" description="Open a bill, record a payment, or view a receipt."><section className="panel padded data-list">
      {tabs.length ? tabs.map((entry) => <div className="data-row" key={entry.id}><span className="row-icon"><ReceiptText size={18}/></span><div className="grow"><strong>{orderName(entry)}</strong><small>DD-{entry.number} · {entry.channel}</small></div><Chip status={entry.status}/><button className="btn small" onClick={() => navigate('billing/' + entry.id)}>{entry.billId ? 'Receipt' : 'Open bill'}</button></div>) : <Empty title="No bills yet"/>}
    </section></Page>;
  }
  if (receipt) return <Page title="Paid receipt" description={receipt.number} actions={<><button className="btn" onClick={() => navigate('floor')}><ArrowLeft size={16}/> Floor plan</button><button className="btn primary" onClick={() => window.print()}><Printer size={16}/> Print receipt</button></>}>
    <section className="panel padded stack receipt"><div className="panel-head"><div><h2>{state.outlet.name}</h2><p>{orderName(order)} · {time(receipt.created)}</p></div><Chip status="paid"/></div>{receipt.gstin && <p>GSTIN {receipt.gstin}</p>}<BillLines order={receipt} totals={receipt}/><div className="amount-list">{receipt.payments.map((payment) => <div key={payment.id}><span>{payment.method.toUpperCase()}</span><strong>{money(payment.amount)}</strong></div>)}</div></section>
  </Page>;
  const payments = order.payments;
  const reserved = payments.filter((entry) => entry.status !== 'failed').reduce((sum, entry) => sum + entry.amount, 0);
  const pending = payments.filter((entry) => entry.status === 'pending');
  const remaining = Math.max(0, (quote?.total ?? 0) - reserved);
  const ready = !!quote && remaining === 0 && payments.some((entry) => entry.status === 'confirmed') && !pending.length;
  const unserved = order.items.some((item) => ['queued', 'cooking', 'blocked'].includes(item.status));
  const started = payments.find((entry) => entry.status !== 'failed');
  const byDish = started ? !!started.itemIds?.length : split === 'item';
  const covered = new Set(payments.filter((entry) => entry.status !== 'failed').flatMap((entry) => entry.itemIds ?? []));
  const itemIds = chosen.filter((key) => !covered.has(key));
  const itemAmount = itemIds.reduce((sum, key) => sum + (quote?.byItem[key] ?? 0), 0);
  const due = byDish ? itemAmount : amount === '' ? remaining : paisa(amount);
  const methodOptions = [['cash', <><Banknote size={15}/> Cash</>], ['upi', <><Smartphone size={15}/> UPI</>], ['card', <><CreditCard size={15}/> Card</>]];
  return <Page title={orderName(order) + ' bill'} description={'DD-' + order.number + ' · ' + order.channel} actions={<button className="btn" onClick={() => navigate('billing')}><ArrowLeft size={16}/> All bills</button>}>
    <div className="split-layout"><section className="panel padded stack"><div className="panel-title"><ReceiptText size={17}/><h2>{t('Bill summary')}</h2></div>{unserved && <Notice>Some dishes are still in the kitchen.</Notice>}<BillLines order={order} totals={quote}/>{quoteError && <Notice>{quoteError}</Notice>}
      {!billing && <>
        <div className="form-cols">
          <Field label={percentage ? 'Discount (%)' : 'Discount (₹)'}>
            <input type="number" min="0" max={percentage ? 100 : undefined} step="0.01" value={discount} onChange={(e) => setDiscount(e.target.value)}/>
          </Field>
          <Field label="Discount reason"><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Loyalty benefit"/></Field>
        </div>
        <label className="check"><input type="checkbox" checked={percentage} onChange={(e) => { setPercentage(e.target.checked); setDiscount('0'); }}/> Use percentage discount</label>
        <Field label="Guest GSTIN (optional)"><input value={gstin} maxLength={15} onChange={(e) => setGstin(e.target.value.toUpperCase())}/></Field>
        <div className="button-row">
          <Field label="Loyalty guest ID"><input value={guestId} onChange={(event) => {
            setGuestId(event.target.value); setGuest(null); setPoints(''); setGuestError('');
          }}/></Field>
          <button className="btn" disabled={!guestId.trim()} onClick={async () => {
            try { setGuest(await api('/loyalty/guest/' + encodeURIComponent(guestId.trim()))); setGuestError(''); }
            catch (failure) { setGuestError(failure.message); }
          }}>Find guest</button>
        </div>
        {guestError && <Notice>{guestError}</Notice>}
        {guest && <Field label={guest.name + ' · ' + guest.balance + ' points available'}><input type="number" step="1" min="0" max={guest.balance} value={points} onChange={(event) => setPoints(event.target.value)}/></Field>}
      </>}
      {!billing && quote && quote.discount * 10 > quote.subtotal && <Field label="Manager PIN"><input type="password" inputMode="numeric" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value)}/></Field>}
    </section>
    <aside className="panel padded stack aside-start"><div className="panel-title"><CreditCard size={18}/><h2>{t('Payment')}</h2></div>
      {!quote && !quoteError && <Loading text="Calculating balance…"/>}
      <div className="total"><span>Balance</span><strong>{money(remaining)}</strong></div>
      {!started && <Segments values={[['amount', 'Amount or equal shares'], ['item', 'By dish']]} value={split} onChange={(kind) => { setSplit(kind); setAmount(''); }}/>}
      {byDish && quote && !ready && <fieldset className="split-items">
        <legend>Choose dishes for this payment</legend>
        {order.items.filter((item) => item.status !== 'void').map((item) => {
          const paid = covered.has(item.itemId);
          return <label key={item.itemId} className="check">
            <input type="checkbox" disabled={paid} checked={paid || chosen.includes(item.itemId)}
              onChange={(event) => setChosen(event.target.checked ? [...chosen, item.itemId] : chosen.filter((id) => id !== item.itemId))}/>
            <span>{item.quantity} × {item.name} · KOT-{item.kot}</span>
            <strong>{paid ? 'Covered' : money(quote.byItem[item.itemId])}</strong>
          </label>;
        })}
        <div className="total"><span>Including discount and GST</span><strong>{money(itemAmount)}</strong></div>
      </fieldset>}
      {!byDish && !ready && <><Field label="Equal shares"><select value={shares} onChange={(e) => setShares(Number(e.target.value))}>{Array.from({ length: 20 }, (_, index) => <option key={index} value={index + 1}>{index + 1}</option>)}</select></Field>
      {quote && shares > 1 && <div className="share-list">{quote.shares.map((value, index) => <button className="btn small" type="button" key={index} onClick={() => setAmount((value / 100).toFixed(2))}>{index + 1} · {money(value)}</button>)}</div>}</> }
      {(!ready && !pending.length) && <form className="stack" onSubmit={async (event) => {
        event.preventDefault();
        const body = {
          method, amount: due, ...pricing, reason, gstin, pin: pin || undefined,
          itemIds: byDish ? itemIds : [], expectedBalance: remaining, expectedTotal: quote.total,
          tendered: method === 'cash' && tendered !== '' ? paisa(tendered) : undefined,
        };
        const payload = JSON.stringify(body);
        if (paymentAttempt.current?.payload !== payload) paymentAttempt.current = { payload, key: crypto.randomUUID() };
        const result = await task.run(() => act('/billing/' + order.id + '/payment', body,
          (value) => value.payment.change ? 'Payment recorded · change ' + money(value.payment.change) : 'Payment recorded',
          paymentAttempt.current.key));
        if (result) {
          paymentAttempt.current = null;
          setChosen([]);
          setAmount('');
          setTendered('');
          setPin('');
        }
      }}><Segments values={methodOptions} value={method} onChange={setMethod}/>
        {!byDish && <Field label="Payment amount (₹)"><input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={(remaining / 100).toFixed(2)}/></Field>}
        {method === 'cash' && <Field label="Cash tendered (₹)"><input type="number" min="0" step="0.01" value={tendered} onChange={(e) => setTendered(e.target.value)} placeholder="Exact amount"/></Field>}
        {method === 'cash' && tendered && <small>Change due {money(Math.max(0, paisa(tendered) - due))}</small>}
        <button className="btn primary" disabled={!quote || task.pending || (byDish && !itemIds.length)}>Record {method.toUpperCase()} payment</button>
      </form>}
      {!!payments.length && <div className="lines">{payments.map((entry) => <div className="line" key={entry.id}><div><strong>{entry.method.toUpperCase()} · {money(entry.amount)}</strong><small>{entry.status}{entry.change > 0 && ' · change ' + money(entry.change)}</small></div>{entry.status === 'pending' && state.demo && <div className="stack compact"><button className="btn small" onClick={() => act('/billing/' + order.id + '/payment/' + entry.id + '/simulate', { outcome: 'confirmed' }, 'Mock partner confirmed payment')}>Simulate confirmation</button><button className="btn small" onClick={() => act('/billing/' + order.id + '/payment/' + entry.id + '/simulate', { outcome: 'failed' }, 'Mock partner marked payment failed')}>Simulate failure</button></div>}</div>)}</div>}
      <button className="btn primary" disabled={!ready || unserved} onClick={() => act('/billing/' + order.id + '/finalize', {}, 'Bill finalized')}>{t('Finalize bill')}</button>
    </aside></div>
  </Page>;
}

