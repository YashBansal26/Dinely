import { useState } from 'react';
import { Armchair, ArrowRight, CalendarDays, ChefHat, Clock3, LayoutGrid, List, Plus, ReceiptText, Sparkles, Users, Utensils, ArrowRightLeft, Check } from 'lucide-react';
import { Chip, Empty, Field, Modal, Page, Segments, elapsed, statusLabel, tableName, dateLabel } from './ui';

const states = ['free', 'seated', 'held', 'ready', 'billing', 'cleaning'];
const floorIcons = { free: Armchair, seated: Utensils, ready: ChefHat, held: CalendarDays, billing: ReceiptText, cleaning: Sparkles };
const metricConfig = [
  ['Tables', LayoutGrid, 'neutral'], ['Occupied', Users, 'seated'], ['Ready to serve', ChefHat, 'ready'], ['Awaiting payment', ReceiptText, 'billing'],
];

function ServiceRail({ state, setDialog }) {
  const reservations = state.reservations.filter((entry) => entry.status === 'held');
  return <aside className="service-rail">
    <section className="panel"><div className="panel-head"><div className="panel-title"><CalendarDays size={18}/><h2>Reservations</h2></div><button className="icon-btn" aria-label="New reservation" onClick={() => setDialog({ type: 'reservation' })}><Plus size={18}/></button></div>
      {reservations.length ? <div className="reservation-list">{reservations.map((entry) => <button className="reservation-row" key={entry.id} onClick={() => setDialog({ type: 'table', id: entry.tableId })}>
        <span className="reservation-time">{entry.time}</span><span><strong>{entry.name}</strong><small>{entry.party} guests · {tableName(entry.tableId)}</small></span><ArrowRight size={15}/>
      </button>)}</div> : <Empty title="No reservations"/>}
    </section>
    <section className="panel"><div className="panel-head"><div className="panel-title"><Clock3 size={18}/><h2>Service activity</h2></div></div>
      <ol className="activity-list">{state.activity.slice(0, 5).map((entry) => {
        const Icon = ({ ready: ChefHat, billing: ReceiptText, reservation: CalendarDays, table: Armchair })[entry.kind] || Utensils;
        return <li key={entry.id}><span className={'event-icon tone-' + (entry.kind === 'reservation' ? 'held' : entry.kind)}><Icon size={16}/></span><div><strong>{entry.action}</strong><small>{entry.detail}</small></div><time>{elapsed(entry.at)}</time></li>;
      })}</ol>
      {!state.activity.length && <Empty title="No activity yet"/>}
    </section>
  </aside>;
}

export function Floor({ state, act, navigate, canPay }) {
  const [zone, setZone] = useState('all');
  const [filter, setFilter] = useState('all');
  const [view, setView] = useState('grid');
  const [dialog, setDialog] = useState(null);
  const floor = state.floor;
  const zones = [...new Set(floor.map((table) => table.section))];
  const occupied = floor.filter(({ status }) => ['seated', 'ready', 'billing'].includes(status));
  const metrics = [[floor.length, floor.filter(({ status }) => status === 'free').length + ' available now'], [occupied.length, occupied.reduce((sum, table) => sum + table.party, 0) + ' guests seated'], [floor.filter(({ status }) => status === 'ready').length, 'At the kitchen pass'], [floor.filter(({ status }) => status === 'billing').length, 'Bills to settle']];
  const table = dialog?.id && floor.find((entry) => entry.id === dialog.id);
  const reserver = state.reservations.find((entry) => entry.tableId === table?.id && entry.status === 'held');
  const close = () => setDialog(null);

  async function tableAction(action, rest = {}, next) {
    const result = await act('/tables/' + table.id + '/action', { action, ...rest }, action === 'bill' ? 'Bill requested' : 'Table updated');
    if (result) { close(); if (next) navigate(next); }
  }

  return <Page title="Floor plan" description={state.outlet.name + ' · ' + dateLabel.format(new Date())} actions={<button className="btn primary" onClick={() => setDialog({ type: 'reservation' })}><Plus size={18}/> New reservation</button>}>
    <div className="metrics">{metricConfig.map(([label, Icon, tone], index) => <article key={label} className="metric panel"><div><span>{label}</span><strong>{metrics[index][0]}</strong><small>{metrics[index][1]}</small></div><span className={'metric-icon tone-' + tone}><Icon size={22}/></span></article>)}</div>
    <div className="floor-layout">
      <section className="panel floor-panel">
        <div className="panel-head floor-title"><div><h2>Dining room</h2><p>Choose a table to manage its service.</p></div><div className="view-toggle"><button aria-label="Grid view" aria-pressed={view === 'grid'} onClick={() => setView('grid')}><LayoutGrid size={17}/></button><button aria-label="List view" aria-pressed={view === 'list'} onClick={() => setView('list')}><List size={18}/></button></div></div>
        <div className="floor-filters"><Segments values={[[ 'all', 'All areas' ], ...zones]} value={zone} onChange={setZone}/><select aria-label="Filter table status" value={filter} onChange={(e) => setFilter(e.target.value)}><option value="all">All statuses</option>{states.map((status) => <option key={status} value={status}>{statusLabel[status]}</option>)}</select></div>
        <div className={'table-canvas ' + (view === 'list' ? 'list-view' : '')}>
          {zones.filter((name) => zone === 'all' || name === zone).map((name) => {
            const tables = floor.filter((entry) => entry.section === name && (filter === 'all' || entry.status === filter));
            return <section key={name} className="zone"><div className="zone-heading"><h3>{name}</h3><span>{tables.length} {tables.length === 1 ? 'table' : 'tables'}</span></div>
              {tables.length ? <div className="table-grid">{tables.map((entry) => {
                const Icon = floorIcons[entry.status];
                return <button key={entry.id} className={'table-tile tone-' + entry.status} onClick={() => setDialog({ type: 'table', id: entry.id })}>
                  <span className="tile-top"><strong>{tableName(entry.id)}</strong><Icon size={16}/></span>
                  <span className="tile-foot"><span className="tile-status"><i/>{statusLabel[entry.status]}</span><span className="tile-seats"><Users size={12}/>{entry.party ? entry.party + '/' : ''}{entry.seats}</span></span>
                </button>;
              })}</div> : <Empty title="No matching tables"/>}
            </section>;
          })}
        </div>
        <div className="legend">{states.map((status) => <span key={status} className={'tone-' + status}><i/>{statusLabel[status]}</span>)}</div>
      </section>
      <ServiceRail state={state} setDialog={setDialog}/>
    </div>
    {table && dialog.type === 'table' && <Modal title={tableName(table.id)} subtitle={table.section + ' · ' + table.seats + ' seats'} close={close}>
      <div className="table-dialog-info"><Chip status={table.status}/>{reserver && <span>{reserver.name} · {reserver.party} guests at {reserver.time}</span>}</div>
      {['free', 'held'].includes(table.status) ? <form className="stack" onSubmit={(event) => {
        event.preventDefault(); tableAction('seat', { party: Number(new FormData(event.currentTarget).get('party')) }, 'orders/table/' + table.id);
      }}><Field label="Guests"><input name="party" type="number" min="1" max={table.seats} defaultValue={reserver?.party || Math.min(2, table.seats)} required/></Field>
        <div className="dialog-actions">{reserver && <button type="button" className="btn" onClick={() => tableAction('release')}>Release reservation</button>}<button className="btn primary"><Users size={16}/> Seat guests</button></div>
      </form> : table.status === 'cleaning' ? <button className="btn primary" onClick={() => tableAction('clean')}><Check size={17}/> Mark cleaned</button> : <div className="stack">
        <div className="dialog-actions wrap">
          {table.status !== 'billing' && <button className="btn primary" onClick={() => { close(); navigate('orders/table/' + table.id); }}><Utensils size={16}/> Open order</button>}
          {!!table.orderId && <button className="btn" onClick={() => tableAction('bill', {}, canPay ? 'billing/' + table.orderId : undefined)}><ReceiptText size={16}/>{canPay ? 'Open bill' : 'Request bill'}</button>}
          {table.status === 'ready' && <button className="btn" onClick={async () => { if (await act('/orders/' + table.orderId + '/serve', {}, 'Marked as served')) close(); }}>Mark served</button>}
          {table.status === 'seated' && <button className="btn" onClick={() => setDialog({ type: 'move', id: table.id })}><ArrowRightLeft size={15}/> Move</button>}
        </div>
      </div>}
    </Modal>}
    {table && dialog.type === 'move' && <Modal title={'Move ' + tableName(table.id)} close={close}><form className="stack" onSubmit={(event) => {
      event.preventDefault(); tableAction('move', { target: Number(new FormData(event.currentTarget).get('target')) });
    }}><Field label="Available table"><select name="target" required><option value="">Choose a table</option>{floor.filter((item) => item.status === 'free' && item.seats >= table.party).map((item) => <option value={item.id} key={item.id}>{tableName(item.id)} · {item.section}</option>)}</select></Field><button className="btn primary">Move guests</button></form></Modal>}
    {dialog?.type === 'reservation' && <Modal title="New reservation" close={close}><form className="stack" onSubmit={async (event) => {
      event.preventDefault(); const values = Object.fromEntries(new FormData(event.currentTarget)); if (await act('/reservations', { ...values, tableId: Number(values.tableId), party: Number(values.party) }, 'Reservation added')) close();
    }}><Field label="Guest or party name"><input name="name" required maxLength={80} placeholder="Guest name"/></Field>
      <div className="form-cols"><Field label="Guests"><input name="party" type="number" min="1" max="20" defaultValue="2" required/></Field><Field label="Arrival"><input name="time" type="time" defaultValue="19:45" required/></Field></div>
      <Field label="Table"><select name="tableId" required><option value="">Choose an available table</option>{floor.filter((item) => item.status === 'free').map((item) => <option value={item.id} key={item.id}>{tableName(item.id)} · {item.seats} seats</option>)}</select></Field><button className="btn primary">Save reservation</button>
    </form></Modal>}
  </Page>;
}

