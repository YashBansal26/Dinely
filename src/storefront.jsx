import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, Bike, Check, CircleHelp, MapPin, ShoppingBag, Sparkles, Store, Utensils } from 'lucide-react';
import { api, Brand, Chip, Empty, Field, Loading, Modal, money, Notice, Segments, statusLabel, time, useTask } from './ui';
import { DishPicker, DraftList, ItemDialog, useDraft } from './operations';
import { LanguagePicker, locale, t } from './locale';

const stages = ['awaiting', 'queued', 'cooking', 'ready', 'picked-up', 'delivered'];

function Tracking({ token }) {
  const [order, setOrder] = useState(null);
  const [error, setError] = useState('');
  const [issue, setIssue] = useState(false);
  const task = useTask();
  useEffect(() => {
    let ignore = false;
    const read = () => api('/public/orders/' + token).then((data) => {
      if (!ignore) { setOrder(data); setError(''); }
    }).catch((failure) => { if (!ignore) setError(failure.message); });
    read();
    const timer = setInterval(read, 2500);
    return () => { ignore = true; clearInterval(timer); };
  }, [token]);
  if (error && !order) return <section className="panel"><Empty title={error}/></section>;
  if (!order) return <Loading text="Loading your order…"/>;
  const progress = order.fulfilment === 'pickup' ? ['awaiting', 'queued', 'cooking', 'ready', 'collected'] : stages;
  const step = progress.indexOf(order.status);
  return <div className="tracking panel padded stack">
    <div className="panel-head"><div><h1>Order DD-{order.number}</h1><p>Placed at {time(order.created)}</p></div><Chip status={order.status}/></div>
    {error && <Notice>{error}</Notice>}
    {order.status === 'cancelled' ? <Notice>{order.cancellationReason || 'The kitchen could not accept the order'}. The simulated payment has been refunded.</Notice> : <ol className="progress-list">
      {progress.map((stage, index) => <li key={stage} className={index <= step ? 'complete' : ''}><span>{index <= step ? <Check size={14}/> : index + 1}</span>{statusLabel[stage]}{index === step && order.promisedAt && index < 3 && <small>Kitchen estimate {time(order.promisedAt)}</small>}</li>)}
    </ol>}
    <section className="lines">{order.items.map((item) => <div className="line" key={item.itemId}><strong>{item.quantity} × {item.name}</strong></div>)}<div className="total"><span>Paid at checkout</span><strong>{money(order.total)}</strong></div></section>
    {order.issue && <Notice>Issue reported: {order.issue.message}</Notice>}
    {order.refunds.map((refund) => <div className="data-row" key={refund.ref}><span className="grow">{refund.ref} · {money(refund.amount)}</span><Chip status={refund.status}/></div>)}
    <div className="button-row"><a className="btn" href={'tel:' + order.phone}><CircleHelp size={16}/> Call restaurant</a>
      {!order.issue && ['collected', 'delivered'].includes(order.status) && <button className="btn" onClick={() => setIssue(true)}>Report a problem</button>}
    </div>
    {issue && <Modal title="Report a problem" close={() => setIssue(false)}><form className="stack" onSubmit={async (event) => {
      event.preventDefault(); const form = Object.fromEntries(new FormData(event.currentTarget));
      const result = await task.run(() => api('/public/orders/' + token + '/issue', form));
      if (result) { setOrder(result); setIssue(false); }
    }}><Field label="Dish"><select name="item" required>{order.items.map((item) => <option key={item.itemId} value={item.itemId}>{item.name}</option>)}</select></Field><Field label="What happened?"><textarea name="message" maxLength="160" required/></Field>{task.error && <Notice>{task.error}</Notice>}<button className="btn primary" disabled={task.pending}>Send to restaurant</button></form></Modal>}
  </div>;
}

export function Storefront() {
  const token = window.location.pathname.split('/')[1] === 'order' ? window.location.pathname.split('/')[2] : '';
  const [data, setData] = useState(null);
  const [fetchError, setFetchError] = useState('');
  const [selected, setSelected] = useState(null);
  const [fulfilment, setFulfilment] = useState('delivery');
  const [distance, setDistance] = useState('3.2');
  const [sentence, setSentence] = useState('');
  const [suggestion, setSuggestion] = useState(null);
  const [menuSearch, setMenuSearch] = useState('');
  const [quote, setQuote] = useState(null);
  const [quoteError, setQuoteError] = useState('');
  const [checkout, setCheckout] = useState(false);
  const [checkoutKey, setCheckoutKey] = useState('');
  const outlet = new URLSearchParams(location.search).get('outlet');
  const draft = useDraft('dd-public-cart' + (outlet ? '-' + outlet : ''));
  const assistant = useTask();
  const payment = useTask();
  const input = { items: draft.items, distance: Number(distance), fulfilment };
  const fingerprint = JSON.stringify(input);

  useEffect(() => {
    if (token) return;
    let ignore = false;
    const read = () => api('/public/menu').then((result) => { if (!ignore) { setData(result); setFetchError(''); } }).catch((failure) => { if (!ignore) setFetchError(failure.message); });
    read();
    const timer = setInterval(read, 3000);
    return () => { ignore = true; clearInterval(timer); };
  }, [token]);
  const menuVersion = data?.menu.map(({ soldOut, version }) => (soldOut ? 'o' : 'i') + version).join() + JSON.stringify(data?.outlet);
  useEffect(() => {
    if (token || !draft.items.length) return;
    let ignore = false;
    const timer = setTimeout(() => {
      api('/public/quote', JSON.parse(fingerprint)).then((result) => {
        if (!ignore) { setQuote({ result, fingerprint }); setQuoteError(''); }
      }).catch((failure) => { if (!ignore) { setQuote(null); setQuoteError(failure.message); } });
    }, 170);
    return () => { ignore = true; clearTimeout(timer); };
  }, [fingerprint, menuVersion, token, draft.items.length]);

  const totals = quote?.fingerprint === fingerprint ? quote.result : null;
  const cartCount = draft.items.reduce((sum, item) => sum + item.quantity, 0);
  return <div className="public-shell"><header className="public-header"><div><a href="/shop" aria-label="Dinely restaurant ordering"><Brand/></a><a className="btn small" href={token ? '/shop' : '/'}><ArrowLeft size={15}/>{token ? 'Restaurant menu' : 'Staff workspace'}</a></div></header>
    <main className="public-main">
      {!token && <nav className="button-row public-links"><a className="btn small" href="/network">{t('Restaurants')}</a>
        <a className="btn small" href={'/reserve' + (outlet ? '?outlet=' + outlet : '')}>{t('Reservations')}</a>
        <a className="btn small" href="/guest">{t('Guest account')}</a><LanguagePicker/></nav>}
      {token ? <Tracking token={token}/> : !data ? (fetchError ? <Empty title={fetchError}/> : <Loading text="Loading the restaurant menu…"/>) : <>
        <section className="store-hero"><div><Chip status={data.outlet.direct ? 'free' : 'cancelled'}>{data.outlet.direct ? 'Accepting orders' : 'Orders paused'}</Chip><h1>{data.outlet.name}</h1><p>North Indian kitchen</p><span><MapPin size={16}/> {data.outlet.area}, {data.outlet.city}</span></div></section>
        <div className="store-info"><span><Bike size={17}/> Delivery within {data.outlet.radius} km</span><span><Store size={17}/> Pickup available</span><span>Food licence {data.outlet.licence}</span></div>
        {fetchError && <Notice>{fetchError}</Notice>}
        <div className="split-layout store-layout">
          <section className="stack"><div className="panel padded stack assistant-card"><div className="panel-title"><Sparkles size={20}/><h2>Order in your own words</h2></div><form className="assistant-form" onSubmit={async (event) => {
            event.preventDefault();
            const output = await assistant.run(() => api('/public/assistant', { text: sentence, language: locale }));
            setSuggestion(output);
            const query = sentence.toLowerCase();
            const match = data.menu.find((dish) => query.includes(dish.name.toLowerCase()));
            setMenuSearch(output ? '' : match?.name ?? '');
          }}><input value={sentence} onChange={(event) => setSentence(event.target.value)} aria-label="Describe what you want to order" required minLength={2} maxLength={300} placeholder="Two chicken biryani and a raita"/><button className="btn primary" disabled={assistant.pending}><Sparkles size={16}/> {t('Suggest dishes')}</button></form>
          {assistant.error && <Notice>{assistant.error}</Notice>}
          {suggestion && <div className="stack compact"><span>{suggestion.message}</span>
            {suggestion.question && <p>{suggestion.question}</p>}
            {suggestion.items.map((item) => <strong key={item.menuId}>{item.quantity} × {data.menu.find((dish) => dish.id === item.menuId)?.name}</strong>)}
            {suggestion.alternatives?.map((name) => <button key={name} className="btn small" onClick={() => setSelected(data.menu.find((dish) => dish.name === name))}>{name}</button>)}
            {!!suggestion.items.length && <div><button className="btn small" onClick={() => { suggestion.items.forEach(draft.add); setSuggestion(null); }}><Check size={15}/> {t('Add suggested dishes')}</button></div>}
          </div>}
          </div><div className="panel padded stack"><div className="panel-title"><Utensils size={18}/><h2>Restaurant menu</h2></div><DishPicker key={menuSearch} initialSearch={menuSearch} menu={data.menu} onPick={setSelected}/></div></section>
          <aside className="panel padded stack aside-start cart" id="order-cart"><div className="panel-head"><h2><ShoppingBag size={18}/> Your cart</h2><span className="count-pill">{cartCount}</span></div>
            <Segments values={[[ 'delivery', 'Delivery' ], ['pickup', 'Pickup']]} value={fulfilment} onChange={setFulfilment}/>
            {fulfilment === 'delivery' && <Field label="Delivery distance (km)"><input type="number" min="0" max="50" step=".1" value={distance} onChange={(event) => setDistance(event.target.value)}/></Field>}
            {!cartCount ? <Empty title="Your cart is empty" detail="Add dishes from the menu to get started." icon={ShoppingBag}/> : <DraftList {...draft} menu={data.menu} modifiers={data.modifiers}/>}
            {cartCount > 0 && !totals && quoteError && <Notice>{quoteError}</Notice>}
            {cartCount > 0 && totals && <div className="amount-list">{[['Food subtotal', totals.subtotal], ['GST on food', totals.cgst + totals.sgst], ['Delivery', totals.delivery], ['Dinely fee', totals.dinerFee], ['Total', totals.total]].map(([label, value]) => <div key={label} className={label === 'Total' ? 'total' : ''}><span>{t(label)}</span><strong>{money(value)}</strong></div>)}</div>}
            <button className="btn primary" disabled={!data.outlet.direct || !totals || !cartCount} onClick={() => { setCheckoutKey(crypto.randomUUID()); payment.setError(''); setCheckout(true); }}>{t('Review and pay')} {totals && !!cartCount ? money(totals.total) : ''}<ArrowRight size={17}/></button>
            <small>The restaurant pays a separate flat fee of {money(data.outlet.restaurantFee)}. Payments are simulated in this demo.</small>
          </aside>
        </div>
        {cartCount > 0 && <a className="btn primary cart-jump" href="#order-cart"><ShoppingBag size={16}/> Cart · {cartCount}</a>}
        {selected && <ItemDialog dish={selected} modifiers={data.modifiers} add={draft.add} close={() => setSelected(null)}/>}
        {checkout && <Modal title={fulfilment === 'delivery' ? 'Delivery details' : 'Pickup details'} subtitle="Use sample details for this demo checkout." close={() => setCheckout(false)}><form className="stack" onSubmit={async (event) => {
          event.preventDefault(); const form = Object.fromEntries(new FormData(event.currentTarget));
          if (!totals) return;
          const { earnPoints, ...fields } = form;
          const guestToken = earnPoints ? sessionStorage.getItem('dinely-guest') || '' : '';
          const result = await payment.run(() => api('/public/orders', { ...fields, ...input, total: totals.total, guestToken }, checkoutKey));
          if (result) { draft.setItems([]); window.location.assign('/order/' + result.tracking); }
        }}><Field label="Name"><input name="name" required maxLength="160" placeholder="Farah"/></Field><Field label="Contact phone"><input name="phone" type="tel" required maxLength="19" placeholder="90000 00000"/></Field>
        {fulfilment === 'delivery' && <Field label="Delivery address"><textarea name="address" minLength="5" maxLength="240" required placeholder="Street and building"/></Field>}
        {fulfilment === 'delivery' && !!data.poolZones?.length && <Field label="Share a rider in your delivery area">
          <select name="poolZone"><option value="">Standard delivery</option>
            {data.poolZones.map((pin) => <option key={pin} value={pin}>PIN {pin} · allow shared delivery</option>)}
          </select>
        </Field>}
        {sessionStorage.getItem('dinely-guest') && <label className="check"><input name="earnPoints" type="checkbox"/> Earn points on this order</label>}
        {payment.error && <Notice>{payment.error}</Notice>}<button className="btn primary" disabled={payment.pending || !totals}>Simulate payment · {money(totals?.total)}</button></form></Modal>}
      </>}
    </main>
  </div>;
}

