import React, { useState, useEffect, useRef } from 'react';
import Icon from './Icon';
import RecurIcon from './RecurIcon';
import {
  currentYM, fmtMonth, fmtDate, billsForMonth, downloadCSV, localDateStr,
  BILL_CATEGORIES, BILL_GROUPS, normalizeBillCategory, billCategoryLabel,
  billPaidFromLogs, billLogsFor, billAccount, sameText,
} from '../utils/helpers';

// Accounts (formerly Payments) — one list of bills for the selected month.
//
// Every payment is a LOG entry ({ id, amount, date, kind, note, billTotal,
// billName, recordedAt }) stored under the bill's id, never its name. So a
// bill (or person) can be renamed freely and keeps all of its payment history.
// Paid = sum of the month's logs, Pending = Total − Paid.
//
// Filters: category (All / Personal / Company / House / Dues), type
// (All / Monthly / One-time) and sort (Normal = your drag order, Amount ↑/↓).

const TYPE_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'monthly', label: 'Monthly' },
  { id: 'one-time', label: 'One-time' },
];
const SORTS = [
  { id: 'normal', label: 'Normal order' },
  { id: 'asc', label: 'Amount ↑' },
  { id: 'desc', label: 'Amount ↓' },
];

// account = the name (person/account) a bill sits under; name = what the bill is for
const EMPTY_FORM = { account: '', name: '', amount: '', type: 'monthly', category: 'Personal', month: currentYM() };
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
// Anything that isn't one-time recurs monthly (old custom sections included)
const isOneTime = (b) => b.type === 'one-time';
const money = (n) => `AED ${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function usePref(key, initial) {
  const [val, setVal] = useState(() => {
    try { const v = localStorage.getItem(key); return v == null ? initial : JSON.parse(v); } catch { return initial; }
  });
  const set = (v) => {
    setVal(v);
    try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode */ }
  };
  return [val, set];
}

// ⋯ menu for less frequent actions. An item with `submenu` opens a second
// list in place (e.g. Category › Personal / Company / House / Dues).
function RowMenu({ items }) {
  const [open, setOpen] = useState(false);
  const [sub, setSub] = useState(null); // label of the open submenu
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (ref.current && !ref.current.contains(e.target)) { setOpen(false); setSub(null); } };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const list = items.filter(Boolean);
  const active = sub && list.find((it) => it.label === sub);
  const done = (fn) => { setOpen(false); setSub(null); fn(); };
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button className="icon-btn" aria-label="More actions" aria-expanded={open} onClick={() => { setOpen((o) => !o); setSub(null); }} style={{ fontSize: 18 }}>⋯</button>
      {open && (
        <div className="row-menu" role="menu">
          {active ? (
            <>
              <button role="menuitem" className="menu-back" onClick={() => setSub(null)}>‹ {active.label}</button>
              {active.submenu.map((opt) => (
                <button key={opt.label} role="menuitemradio" aria-checked={!!opt.checked} onClick={() => done(opt.onClick)}>
                  <span className="menu-check">{opt.checked ? '✓' : ''}</span>{opt.label}
                </button>
              ))}
            </>
          ) : list.map((it) => (
            <button
              key={it.label} role="menuitem" className={it.danger ? 'danger' : ''}
              aria-haspopup={it.submenu ? 'menu' : undefined}
              onClick={() => (it.submenu ? setSub(it.label) : done(it.onClick))}
            >
              <span style={{ flex: 1 }}>{it.label}</span>
              {it.submenu && <span className="menu-hint">{it.hint} ›</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function BillsView({
  bills = [],
  billPaymentLogs = {},
  onAdd,
  onUpdate,
  onUpdateMany,
  onDelete,
  onReorder,
  onAddPayment,
  onAddPayments,
  onMarkUnpaid,
  onSavePayments,
  onViewLogs,
}) {
  const [filterMonth, setFilterMonth] = useState(currentYM());
  const [groupFilter, setGroupFilter] = usePref('bills_group_filter', 'All');
  const [typeFilter, setTypeFilter] = usePref('bills_type_filter', 'all');
  const [sortBy, setSortBy] = usePref('bills_sort', 'normal');
  const [showPaid, setShowPaid] = usePref('bills_show_paid', false);

  const [showAddForm, setShowAddForm] = useState(false);
  const [addForm, setAddForm] = useState(EMPTY_FORM);
  const [editingBillId, setEditingBillId] = useState(null);
  const [editForm, setEditForm] = useState(EMPTY_FORM);
  // Shown when an edit moves a bill out of the month on screen
  const [movedNotice, setMovedNotice] = useState(null);
  const [payingBillId, setPayingBillId] = useState(null);
  const [payForm, setPayForm] = useState({ amount: '', date: localDateStr(new Date()), note: '' });
  // Edit payments panel: this month's payments for one bill, editable
  const [editPaysBillId, setEditPaysBillId] = useState(null);
  const [payEdits, setPayEdits] = useState([]);
  // Inline edit of a bill's Total (double-click the amount)
  const [totalEditId, setTotalEditId] = useState(null);
  const [totalDraft, setTotalDraft] = useState('');
  const cancelTotalRef = useRef(false);
  // Names (accounts) holding several bills
  const [collapsedNames, setCollapsedNames] = usePref('bills_collapsed_names', []);
  const [addingFor, setAddingFor] = useState(null); // name key: inline "add bill under this name"
  const [groupPaying, setGroupPaying] = useState(null); // name key: paying a name across its bills
  const [dragBillId, setDragBillId] = useState(null);
  const [dragOverBillId, setDragOverBillId] = useState(null);
  // Where the dragged bill would land: 'before' / 'after' (reorder) or
  // 'nest' (put it under the target's name). Target may be a bill id or a name.
  const [dropMode, setDropMode] = useState(null);
  const [dropName, setDropName] = useState(null);
  const [nestNotice, setNestNotice] = useState(null); // { label, name, prev: { billId: previous account } }
  const [dragGroupKey, setDragGroupKey] = useState(null); // dragging a whole name and its bills

  const isCurrentMonth = filterMonth === currentYM();

  // Current month + every month that has logs or a one-time bill, newest first
  const allMonths = [...new Set([
    currentYM(),
    ...Object.keys(billPaymentLogs || {}),
    ...bills.filter(b => isOneTime(b) && b.month).map(b => b.month),
  ])].sort().reverse();
  const monthIdx = allMonths.indexOf(filterMonth);

  const paidFor = (billId) => billPaidFromLogs(billPaymentLogs, filterMonth, billId);
  const logCountFor = (billId) => billLogsFor(billPaymentLogs, filterMonth, billId).length;
  const lastPaymentFor = (billId) => [...billLogsFor(billPaymentLogs, filterMonth, billId)]
    .sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.recordedAt || '').localeCompare(b.recordedAt || ''))
    .pop();

  // Filters
  const monthBills = billsForMonth(bills, filterMonth);
  const byType = (b) => typeFilter === 'all' || (typeFilter === 'one-time' ? isOneTime(b) : !isOneTime(b));
  const byGroup = (b) => groupFilter === 'All' || normalizeBillCategory(b.category) === groupFilter;
  const filteredBills = monthBills.filter(b => byType(b) && byGroup(b));
  const groupCounts = BILL_GROUPS.reduce((acc, g) => {
    acc[g] = monthBills.filter(b => byType(b) && (g === 'All' || normalizeBillCategory(b.category) === g)).length;
    return acc;
  }, {});
  const typeCounts = TYPE_FILTERS.reduce((acc, t) => {
    acc[t.id] = monthBills.filter(b => byGroup(b) && (t.id === 'all' || (t.id === 'one-time' ? isOneTime(b) : !isOneTime(b)))).length;
    return acc;
  }, {});

  // Sort: normal = saved drag order; otherwise by total amount
  const normalOrder = (a, b) => (a.order ?? 9999) - (b.order ?? 9999) || (a.createdAt || '').localeCompare(b.createdAt || '');
  const sorter = sortBy === 'asc'
    ? (a, b) => (Number(a.amount) || 0) - (Number(b.amount) || 0) || normalOrder(a, b)
    : sortBy === 'desc'
      ? (a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0) || normalOrder(a, b)
      : normalOrder;
  const sorted = [...filteredBills].sort(sorter);
  const isSettled = (b) => (Number(b.amount) || 0) > 0 && paidFor(b.id) >= (Number(b.amount) || 0);
  const settled = sorted.filter(isSettled);

  // Group bills under their name, in list order. A name whose only bill is
  // named the same is shown as a plain row, exactly as before.
  const nameKey = (b) => billAccount(b).toLowerCase();
  const groups = [];
  sorted.forEach(b => {
    const key = nameKey(b);
    let g = groups.find(x => x.key === key);
    if (!g) { g = { key, name: billAccount(b), items: [] }; groups.push(g); }
    g.items.push(b);
  });
  if (sortBy !== 'normal') {
    const gTotal = (g) => g.items.reduce((x, b) => x + (Number(b.amount) || 0), 0);
    groups.sort((a, b) => (sortBy === 'asc' ? gTotal(a) - gTotal(b) : gTotal(b) - gTotal(a)));
  }
  const isPlain = (g) => g.items.length === 1 && sameText(g.items[0].name, g.name);
  const groupSettled = (g) => g.items.every(isSettled);
  const toPayGroups = groups.filter(g => !groupSettled(g));
  const settledGroups = groups.filter(groupSettled);
  const knownNames = [...new Set(bills.map(billAccount).filter(Boolean))].sort((a, b) => a.localeCompare(b));

  // Summary (follows the filters)
  const total = filteredBills.reduce((s, b) => s + (Number(b.amount) || 0), 0);
  const paid = filteredBills.reduce((s, b) => s + Math.min(paidFor(b.id), Number(b.amount) || 0), 0);
  const pending = Math.max(0, total - paid);
  const pct = total > 0 ? Math.round((paid / total) * 100) : 0;

  const exportCSV = () => {
    const rows = [['Name', 'Bill', 'Type', 'Category', 'Total (AED)', 'Paid (AED)', 'Pending (AED)', 'Payments']];
    sorted.forEach(b => {
      const t = Number(b.amount) || 0;
      const p = paidFor(b.id);
      rows.push([billAccount(b), b.name, isOneTime(b) ? 'One-time' : 'Monthly', billCategoryLabel(normalizeBillCategory(b.category)), t, p, Math.max(0, t - p), logCountFor(b.id)]);
    });
    downloadCSV(`bills-${filterMonth}.csv`, rows);
  };

  /* ── add / edit ── */
  const validate = (form) => {
    if (!form.account.trim()) { alert('Name is required.'); return false; }
    if (!form.amount || Number(form.amount) <= 0) { alert('Please enter a valid amount.'); return false; }
    return true;
  };
  const toPayload = (form) => {
    const { paidAmount: _p, ...rest } = form;
    const account = form.account.trim();
    // "For" is optional: without it the bill is simply named after the person
    return { ...rest, account, name: form.name.trim() || account, amount: Number(form.amount), category: normalizeBillCategory(form.category) };
  };

  const openAdd = () => {
    setEditingBillId(null); setPayingBillId(null); setAddingFor(null); setGroupPaying(null); setEditPaysBillId(null);
    setAddForm({ ...EMPTY_FORM, month: filterMonth, category: groupFilter !== 'All' ? groupFilter : 'Personal', type: typeFilter === 'one-time' ? 'one-time' : 'monthly' });
    setShowAddForm(true);
  };
  // Add another bill under an existing name, inline under that name
  const openAddFor = (name, likeBill) => {
    setEditingBillId(null); setPayingBillId(null); setShowAddForm(false); setGroupPaying(null); setEditPaysBillId(null);
    setAddForm({
      ...EMPTY_FORM,
      account: name,
      month: filterMonth,
      category: likeBill ? normalizeBillCategory(likeBill.category) : 'Personal',
      type: 'one-time',
    });
    setAddingFor(name.toLowerCase());
    setCollapsedNames(collapsedNames.filter(k => k !== name.toLowerCase()));
  };
  const saveAdd = () => {
    if (!validate(addForm)) return;
    const maxOrder = bills.reduce((m, b) => Math.max(m, b.order ?? -1), -1);
    onAdd({
      ...toPayload(addForm),
      order: maxOrder + 1,
      id: `bill-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
      createdAt: new Date().toISOString(),
    });
    setShowAddForm(false);
    setAddingFor(null);
  };

  const openEdit = (bill) => {
    setPayingBillId(null); setShowAddForm(false); setEditPaysBillId(null);
    // A monthly bill may carry a stale `month` from when it was created; never
    // let that leak into the form, or switching it to One-time would silently
    // move it to that old month and it would vanish from the month on screen.
    setAddingFor(null); setGroupPaying(null);
    const account = billAccount(bill);
    setEditForm({ account, name: sameText(bill.name, account) ? '' : bill.name, amount: bill.amount, type: isOneTime(bill) ? 'one-time' : 'monthly', category: normalizeBillCategory(bill.category), month: isOneTime(bill) && bill.month ? bill.month : filterMonth });
    setEditingBillId(bill.id);
  };
  const saveEdit = () => {
    if (!validate(editForm)) return;
    const payload = toPayload(editForm);
    const bill = bills.find(b => b.id === editingBillId);
    // Same id, so every payment log stays attached after a rename
    onUpdate(editingBillId, payload);
    setEditingBillId(null);
    if (bill && !billsForMonth([{ ...bill, ...payload }], filterMonth).length) {
      setMovedNotice({ name: payload.name, month: payload.month });
    }
  };

  const startTotalEdit = (bill) => {
    if (!isCurrentMonth) return;
    setTotalDraft(String(Number(bill.amount) || ''));
    setTotalEditId(bill.id);
  };
  // Runs once, on blur (Enter blurs the field; Escape blurs with cancel set)
  const saveTotalEdit = (bill) => {
    setTotalEditId(null);
    if (cancelTotalRef.current) { cancelTotalRef.current = false; return; }
    const next = Number(totalDraft);
    if (!(next > 0)) return alert('Total must be greater than 0.');
    const alreadyPaid = paidFor(bill.id);
    if (next < alreadyPaid) return alert(`${money(alreadyPaid)} is already paid for "${bill.name}" this month, so the total can't be lower than that.`);
    if (next !== (Number(bill.amount) || 0)) onUpdate(bill.id, { amount: Math.round(next * 100) / 100 });
  };

  /* ── edit payments / mark unpaid ── */
  const closePanels = () => { setEditingBillId(null); setPayingBillId(null); setEditPaysBillId(null); setShowAddForm(false); };
  const openEditPayments = (bill) => {
    closePanels();
    const list = [...billLogsFor(billPaymentLogs, filterMonth, bill.id)]
      .sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.recordedAt || '').localeCompare(b.recordedAt || ''));
    setPayEdits(list.map(e => ({ id: e.id, amount: String(e.amount ?? ''), date: e.date || `${filterMonth}-01`, note: e.note || '', removed: false, orig: e })));
    setEditPaysBillId(bill.id);
  };
  const setPayEdit = (id, patch) => setPayEdits(list => list.map(e => (e.id === id ? { ...e, ...patch } : e)));
  const saveEditPayments = (bill) => {
    const total = Number(bill.amount) || 0;
    const live = payEdits.filter(e => !e.removed);
    for (const e of live) {
      if (!(Number(e.amount) > 0)) return alert('Each payment needs an amount greater than 0. Remove it instead if it should not count.');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date || '')) return alert('Each payment needs a date.');
    }
    // No month may end up paid beyond the bill total
    const editedIds = new Set(payEdits.map(e => e.id));
    const months = new Set(live.map(e => e.date.slice(0, 7)));
    for (const m of months) {
      const others = billLogsFor(billPaymentLogs, m, bill.id).filter(x => !editedIds.has(x.id));
      const sum = others.reduce((x, y) => x + (Number(y.amount) || 0), 0)
        + live.filter(e => e.date.slice(0, 7) === m).reduce((x, y) => x + Number(y.amount), 0);
      if (sum > total + 0.001) return alert(`Payments for ${fmtMonth(m)} would add up to ${money(sum)}, more than the ${money(total)} total.`);
    }
    const outside = [...months].filter(m => m !== filterMonth && !billsForMonth([bill], m).length);
    if (outside.length && !window.confirm(`"${bill.name}" isn't listed in ${outside.map(fmtMonth).join(', ')} on Accounts, so a payment moved there will only show in Logs. Continue?`)) return;
    const changes = payEdits
      .filter(e => e.removed || Number(e.amount) !== Number(e.orig.amount) || e.date !== e.orig.date || e.note !== (e.orig.note || ''))
      .map(e => (e.removed ? { id: e.id, removed: true } : { id: e.id, amount: Number(e.amount), date: e.date, note: e.note.trim() }));
    if (changes.length) onSavePayments(filterMonth, bill.id, changes, total);
    setEditPaysBillId(null);
  };
  const markUnpaid = (bill) => {
    const logs = billLogsFor(billPaymentLogs, filterMonth, bill.id);
    const sum = logs.reduce((x, y) => x + (Number(y.amount) || 0), 0);
    if (!logs.length) return;
    if (window.confirm(`Mark "${bill.name}" unpaid for ${fmtMonth(filterMonth)}?\n\nThis removes its ${logs.length} payment${logs.length === 1 ? '' : 's'} (${money(sum)}) for that month from Logs.`)) {
      onMarkUnpaid(filterMonth, bill.id);
      if (editPaysBillId === bill.id) setEditPaysBillId(null);
    }
  };

  /* ── payments ── */
  // Partial: any amount up to what's pending, with a date and note
  const openPartial = (bill) => {
    setEditingBillId(null); setShowAddForm(false); setEditPaysBillId(null);
    setPayForm({ amount: '', date: localDateStr(new Date()), note: '' });
    setPayingBillId(bill.id);
  };
  // Pay full: one click records the whole pending balance (Undo is in the ⋯ menu)
  const payFull = (bill) => {
    const due = Math.max(0, (Number(bill.amount) || 0) - paidFor(bill.id));
    if (due <= 0) return;
    onAddPayment(filterMonth, bill.id, due, localDateStr(new Date()), 'full', '', {
      billTotal: Number(bill.amount) || 0,
      billName: bill.name,
    });
    if (payingBillId === bill.id) setPayingBillId(null);
  };
  const savePay = (bill) => {
    const amount = Number(payForm.amount) || 0;
    const due = Math.max(0, (Number(bill.amount) || 0) - paidFor(bill.id));
    if (amount <= 0) return alert('Enter an amount greater than 0.');
    if (amount > due + 0.001) return alert(`Only ${money(due)} is still pending for "${bill.name}".`);
    onAddPayment(filterMonth, bill.id, amount, payForm.date || localDateStr(new Date()), amount >= due ? 'full' : 'partial', payForm.note.trim(), {
      billTotal: Number(bill.amount) || 0,
      billName: bill.name,
    });
    setPayingBillId(null);
  };

  /* ── paying a name across its bills ── */
  // Oldest bill first (your list order), each part logged on that bill
  const pendingOf = (g) => [...g.items].filter(b => !isSettled(b)).sort(normalOrder);
  const allocate = (g, amount) => {
    let left = round2(amount);
    const parts = [];
    pendingOf(g).forEach(b => {
      if (left <= 0) return;
      const due = round2(Math.max(0, (Number(b.amount) || 0) - paidFor(b.id)));
      if (due <= 0) return;
      const pay = round2(Math.min(due, left));
      left = round2(left - pay);
      parts.push({ bill: b, amount: pay, kind: pay >= due ? 'full' : 'partial' });
    });
    return parts;
  };
  const toPayments = (parts, date, note) => parts.map(x => ({
    billId: x.bill.id, amount: x.amount, date, kind: x.kind, note,
    billTotal: Number(x.bill.amount) || 0, billName: x.bill.name,
  }));
  const groupDue = (g) => round2(g.items.reduce((x, b) => x + Math.max(0, (Number(b.amount) || 0) - paidFor(b.id)), 0));
  const openGroupPay = (g) => {
    setEditingBillId(null); setPayingBillId(null); setShowAddForm(false); setAddingFor(null); setEditPaysBillId(null);
    setPayForm({ amount: '', date: localDateStr(new Date()), note: '' });
    setGroupPaying(g.key);
  };
  const payGroupFull = (g) => {
    const parts = allocate(g, groupDue(g));
    if (parts.length) onAddPayments(filterMonth, toPayments(parts, localDateStr(new Date()), ''));
    if (groupPaying === g.key) setGroupPaying(null);
  };
  const saveGroupPay = (g) => {
    const amount = Number(payForm.amount) || 0;
    const due = groupDue(g);
    if (amount <= 0) return alert('Enter an amount greater than 0.');
    if (amount > due + 0.001) return alert(`Only ${money(due)} is still pending for ${g.name}.`);
    onAddPayments(filterMonth, toPayments(allocate(g, amount), payForm.date || localDateStr(new Date()), payForm.note.trim()));
    setGroupPaying(null);
  };
  const renameName = (g) => {
    const next = (window.prompt(`Rename "${g.name}" to:`, g.name) || '').trim();
    if (!next || next === g.name) return;
    const patches = {};
    bills.filter(b => nameKey(b) === g.key).forEach(b => {
      patches[b.id] = { account: next, ...(sameText(b.name, g.name) ? { name: next } : {}) };
    });
    onUpdateMany(patches);
  };
  const toggleName = (key) => setCollapsedNames(collapsedNames.includes(key) ? collapsedNames.filter(k => k !== key) : [...collapsedNames, key]);

  /* ── drag: reorder (row edges, normal order) or nest (row middle) ── */
  const canDrag = isCurrentMonth && sortBy === 'normal'; // reordering
  const canNest = isCurrentMonth;                         // putting a bill under a name
  const resetDrag = () => { setDragBillId(null); setDragGroupKey(null); setDragOverBillId(null); setDropMode(null); setDropName(null); };
  // What is being dragged: one bill, or every bill under a name
  const draggedItems = () => (dragGroupKey
    ? bills.filter(b => nameKey(b) === dragGroupKey)
    : bills.filter(b => b.id === dragBillId));
  const draggedKey = () => dragGroupKey || (bills.find(b => b.id === dragBillId) ? nameKey(bills.find(b => b.id === dragBillId)) : null);

  // Over a bill row or a name row. The middle half nests (puts the dragged
  // bill(s) under the target's name); the top/bottom quarters reorder.
  const dragOverTarget = (e, targetId, targetKey, targetName) => {
    const items = draggedItems();
    if (!items.length || items.some(b => b.id === targetId)) return;
    const r = e.currentTarget.getBoundingClientRect();
    const rel = (e.clientY - r.top) / r.height;
    const sameName = draggedKey() === targetKey;
    let mode = null;
    if (dragGroupKey) {
      // A whole name only moves: it never merges into another name
      if (canDrag && !sameName) mode = rel < 0.5 ? 'before' : 'after';
    } else if (!sameName && canNest && rel > 0.25 && rel < 0.75) mode = 'nest';
    else if (canDrag) mode = rel < 0.5 ? 'before' : 'after';
    else if (!sameName && canNest) mode = 'nest';
    if (!mode) return;
    e.preventDefault();
    setDragOverBillId(targetId); setDropMode(mode); setDropName(targetName);
  };
  const dragOverRow = (e, bill) => dragOverTarget(e, bill.id, nameKey(bill), billAccount(bill));
  const dragOverName = (e, g) => dragOverTarget(e, `name:${g.key}`, g.key, g.name);

  // Put bills under a name. They keep their own names ("Car Payment"); only
  // the name they sit under changes, so payments and logs are untouched.
  const nestUnder = (items, name, label) => {
    const prev = {};
    const patches = {};
    items.forEach(b => { prev[b.id] = b.account; patches[b.id] = { account: name }; });
    onUpdateMany(patches);
    setCollapsedNames(collapsedNames.filter(k => k !== name.toLowerCase()));
    setNestNotice({ label, name, prev });
  };
  const moveOut = (bill) => {
    onUpdate(bill.id, { account: bill.name });
    setNestNotice({ label: `“${bill.name}”`, name: null, prev: { [bill.id]: bill.account } });
  };
  const undoNest = () => {
    if (!nestNotice) return;
    const patches = {};
    Object.entries(nestNotice.prev).forEach(([id, account]) => { patches[id] = { account: account || undefined }; });
    onUpdateMany(patches);
    setNestNotice(null);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    const items = draggedItems();
    if (items.length && !dragGroupKey && dropMode === 'nest' && dropName) {
      nestUnder(items, dropName, `“${items[0].name}”`);
    } else if (items.length && (dropMode === 'before' || dropMode === 'after') && dragOverBillId) {
      // Reorder: the dragged bill, or a whole name's bills as one block
      const all = [...bills].sort(normalOrder);
      const ids = new Set(items.map(b => b.id));
      const moving = all.filter(b => ids.has(b.id));
      const rest = all.filter(b => !ids.has(b.id));
      const targetIds = dragOverBillId.startsWith('name:')
        ? rest.filter(b => nameKey(b) === dragOverBillId.slice(5)).map(b => b.id)
        : [dragOverBillId];
      const idxs = targetIds.map(id => rest.findIndex(b => b.id === id)).filter(i => i !== -1);
      if (idxs.length) {
        const at = dropMode === 'before' ? Math.min(...idxs) : Math.max(...idxs) + 1;
        rest.splice(at, 0, ...moving);
        const orderOf = new Map(rest.map((b, i) => [b.id, i]));
        onReorder(bills.map(b => ({ ...b, order: orderOf.get(b.id) })));
      }
    }
    resetDrag();
  };

  /* ── pieces ── */
  const formFields = (form, setForm, focusFor = false) => (
    <div className="pay-fields">
      <div>
        <div className="field-label">Name *</div>
        <input className="form-input" list="bill-names" value={form.account} onChange={e => setForm({ ...form, account: e.target.value })} placeholder="Person or account, e.g. Mobeen B" autoFocus={!focusFor} />
        <datalist id="bill-names">{knownNames.map(n => <option key={n} value={n} />)}</datalist>
      </div>
      <div>
        <div className="field-label">For</div>
        <input className="form-input" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="Optional, e.g. Laptop loan" autoFocus={!!focusFor} />
      </div>
      <div>
        <div className="field-label">Amount (AED) *</div>
        <input className="form-input" type="number" min="0" value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value })} placeholder="0.00" />
      </div>
      <div>
        <div className="field-label">Type</div>
        <select className="form-select" value={form.type} onChange={e => setForm({ ...form, type: e.target.value, ...(e.target.value === 'one-time' && form.type !== 'one-time' ? { month: filterMonth } : {}) })}>
          <option value="monthly">Monthly</option>
          <option value="one-time">One-time</option>
        </select>
      </div>
      <div>
        <div className="field-label">Category</div>
        <select className="form-select" value={form.category} onChange={e => setForm({ ...form, category: e.target.value })}>
          {BILL_CATEGORIES.map(c => <option key={c} value={c}>{billCategoryLabel(c)}</option>)}
        </select>
      </div>
      {form.type === 'one-time' && (
        <div>
          <div className="field-label">Month</div>
          <input className="form-input" type="month" value={form.month} onChange={e => setForm({ ...form, month: e.target.value })} />
        </div>
      )}
    </div>
  );

  const renderRow = (bill, nested = false) => {
    const rowDrag = canNest; // any bill can be dragged: to reorder or to put under another name
    const t = Number(bill.amount) || 0;
    const p = paidFor(bill.id);
    const due = Math.max(0, t - p);
    const done = isSettled(bill);
    const logs = logCountFor(bill.id);
    const editing = editingBillId === bill.id;
    const paying = payingBillId === bill.id;
    const rowPct = t > 0 ? Math.min(100, (p / t) * 100) : 0;
    const last = lastPaymentFor(bill.id);

    return (
      <React.Fragment key={bill.id}>
        <div
          className={[
            'bill-row',
            nested && 'nested',
            done && 'settled',
            (editing || paying || editPaysBillId === bill.id) && 'open',
            dragOverBillId === bill.id && dragBillId !== bill.id && `drop-${dropMode}`,
            (dragBillId === bill.id || (dragGroupKey && nameKey(bill) === dragGroupKey)) && 'dragging',
          ].filter(Boolean).join(' ')}
          draggable={rowDrag}
          onDragStart={e => { e.stopPropagation(); setDragBillId(bill.id); setDragGroupKey(null); e.dataTransfer.effectAllowed = 'move'; }}
          onDragOver={e => dragOverRow(e, bill)}
          onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget) && dragOverBillId === bill.id) { setDragOverBillId(null); setDropMode(null); } }}
          onDrop={handleDrop}
          onDragEnd={resetDrag}
          data-drop-label={dragOverBillId === bill.id && dropMode === 'nest' ? `Put under ${dropName}` : undefined}
        >
          <div className={`drag-handle${rowDrag ? '' : ' off'}`} title="Drag to reorder, or onto another bill to put it under that name">⠿</div>

          <div style={{ minWidth: 0 }}>
            <div className="bill-name" title={bill.name}>{bill.name}{!isOneTime(bill) && <RecurIcon />}</div>
            <div className="bill-meta">
              <span className="chip">{billCategoryLabel(normalizeBillCategory(bill.category))}</span>
              {last && <span className="last-paid">Last paid {money(last.amount)} · {fmtDate(last.date)}</span>}
            </div>
          </div>

          <div className="bill-amounts">
            {totalEditId === bill.id ? (
              <input
                className="total-input"
                type="number" min="0" step="any" autoFocus
                aria-label={`Total for ${bill.name}`}
                value={totalDraft}
                onChange={e => setTotalDraft(e.target.value)}
                onFocus={e => e.target.select()}
                onKeyDown={e => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                  if (e.key === 'Escape') { cancelTotalRef.current = true; e.currentTarget.blur(); }
                }}
                onBlur={() => saveTotalEdit(bill)}
              />
            ) : (
              <div
                className={`bill-total${isCurrentMonth ? ' editable' : ''}`}
                onDoubleClick={() => startTotalEdit(bill)}
                title={isCurrentMonth ? 'Double-click to change the total' : undefined}
              >
                {money(t)}
              </div>
            )}
            <div className="bill-split">
              <span className={due > 0 ? 'p' : 'z'}>Pending {money(due)}</span>
              <span className="sep">|</span>
              <span className={p > 0 ? 'd' : 'z'}>Paid {money(p)}</span>
            </div>
            {onViewLogs && (
              <button className="logs-link" onClick={() => onViewLogs(bill.id)} title="Payment history for this bill">
                Logs{logs ? ` (${logs})` : ''} ›
              </button>
            )}
          </div>

          <div className="bill-actions">
            {done ? (
              <button className="paid-badge as-btn" onClick={() => (editPaysBillId === bill.id ? setEditPaysBillId(null) : openEditPayments(bill))} title="Edit or undo this payment" aria-expanded={editPaysBillId === bill.id}>✓ Paid</button>
            ) : isCurrentMonth ? (
              <>
                <button className="pay-btn" onClick={() => payFull(bill)} title={`Record ${money(due)} paid today`}>Pay full</button>
                <button className={`partial-btn${paying ? ' on' : ''}`} onClick={() => (paying ? setPayingBillId(null) : openPartial(bill))} aria-expanded={paying}>Partial</button>
              </>
            ) : (
              <span className="paid-badge" style={{ color: 'var(--text-light)', background: 'var(--border-light)' }}>{p > 0 ? 'Partial' : 'Unpaid'}</span>
            )}
            <RowMenu items={[
                isCurrentMonth && { label: 'Edit bill', onClick: () => openEdit(bill) },
                isCurrentMonth && !nested && { label: 'Add bill under this name', onClick: () => openAddFor(billAccount(bill), bill) },
                isCurrentMonth && nested && { label: `Move out of ${billAccount(bill)}`, onClick: () => moveOut(bill) },
                logs > 0 && { label: 'Edit payments', onClick: () => openEditPayments(bill) },
                p > 0 && { label: 'Mark unpaid', onClick: () => markUnpaid(bill) },
                isCurrentMonth && {
                  label: 'Category',
                  hint: billCategoryLabel(normalizeBillCategory(bill.category)),
                  submenu: BILL_CATEGORIES.map(c => ({
                    label: billCategoryLabel(c),
                    checked: normalizeBillCategory(bill.category) === c,
                    onClick: () => { if (normalizeBillCategory(bill.category) !== c) onUpdate(bill.id, { category: c }); },
                  })),
                },
                isCurrentMonth && { label: 'Delete bill', danger: true, onClick: () => { if (window.confirm(`Delete "${bill.name}"? Its payment logs will be removed too.`)) onDelete(bill.id); } },
              ]} />
          </div>

          {t > 0 && <div className="bill-bar" aria-hidden="true"><span style={{ width: `${rowPct}%` }} /></div>}
        </div>

        {paying && (
          <div className="row-panel">
            <div className="row-panel-title">Partial payment · {bill.name}</div>
            <div className="row-panel-sub">Pay any amount up to {money(due)}{p > 0 ? ` (${money(p)} of ${money(t)} already paid)` : ''}. It is saved to Logs with its date.</div>
            <div className="pay-fields">
              <div>
                <div className="field-label">Amount paid (AED)</div>
                <input
                  autoFocus className="form-input" type="number" min="0" max={due} step="any" value={payForm.amount}
                  placeholder={`Up to ${money(due)}`}
                  onChange={e => setPayForm({ ...payForm, amount: e.target.value })}
                  onKeyDown={e => { if (e.key === 'Enter') savePay(bill); if (e.key === 'Escape') setPayingBillId(null); }}
                />
                {Number(payForm.amount) > 0 && Number(payForm.amount) <= due && (
                  <div className="pay-preview">{money(Math.max(0, due - Number(payForm.amount)))} will still be pending</div>
                )}
              </div>
              <div>
                <div className="field-label">Date paid</div>
                <input className="form-input" type="date" value={payForm.date} onChange={e => setPayForm({ ...payForm, date: e.target.value })} />
              </div>
              <div>
                <div className="field-label">Note</div>
                <input className="form-input" value={payForm.note} onChange={e => setPayForm({ ...payForm, note: e.target.value })} placeholder="Cash, bank transfer…" onKeyDown={e => { if (e.key === 'Enter') savePay(bill); }} />
              </div>
            </div>
            <div className="panel-foot">
              <button className="btn btn-ghost btn-sm" onClick={() => setPayingBillId(null)}>Cancel</button>
              <button className="btn btn-primary btn-sm" onClick={() => savePay(bill)} disabled={!(Number(payForm.amount) > 0)}>Save payment</button>
            </div>
          </div>
        )}

        {editPaysBillId === bill.id && (
          <div className="row-panel">
            <div className="row-panel-title">Payments · {bill.name} · {fmtMonth(filterMonth)}</div>
            <div className="row-panel-sub">Change a date to move a payment to another month, fix an amount, or remove a payment. Total {money(t)}.</div>
            <div className="pay-edit-list">
              {payEdits.map(e => (
                <div key={e.id} className={`pay-edit-row${e.removed ? ' removed' : ''}`}>
                  <input className="form-input" type="date" value={e.date} disabled={e.removed} aria-label="Date paid" onChange={ev => setPayEdit(e.id, { date: ev.target.value })} />
                  <input className="form-input" type="number" min="0" step="any" value={e.amount} disabled={e.removed} aria-label="Amount paid (AED)" onChange={ev => setPayEdit(e.id, { amount: ev.target.value })} />
                  <input className="form-input" value={e.note} disabled={e.removed} placeholder="Note" aria-label="Note" onChange={ev => setPayEdit(e.id, { note: ev.target.value })} />
                  <button className="btn btn-ghost btn-sm" onClick={() => setPayEdit(e.id, { removed: !e.removed })}>{e.removed ? 'Keep' : 'Remove'}</button>
                  {!e.removed && e.date && e.date.slice(0, 7) !== filterMonth && (
                    <div className="pay-edit-move">Moves to {fmtMonth(e.date.slice(0, 7))}</div>
                  )}
                </div>
              ))}
            </div>
            <div className="panel-foot" style={{ justifyContent: 'space-between' }}>
              <button className="btn btn-ghost btn-sm danger-text" onClick={() => markUnpaid(bill)}>Mark unpaid</button>
              <span style={{ display: 'flex', gap: 8 }}>
                <button className="btn btn-ghost btn-sm" onClick={() => setEditPaysBillId(null)}>Cancel</button>
                <button className="btn btn-primary btn-sm" onClick={() => saveEditPayments(bill)}>Save changes</button>
              </span>
            </div>
          </div>
        )}

        {editing && (
          <div className="row-panel">
            <div className="row-panel-title">Edit · {bill.name}</div>
            <div className="row-panel-sub">Renaming keeps all of this bill's payment logs.</div>
            {formFields(editForm, setEditForm)}
            <div className="panel-foot">
              <button className="btn btn-ghost btn-sm" onClick={() => setEditingBillId(null)}>Cancel</button>
              <button className="btn btn-primary btn-sm" onClick={saveEdit}>Save changes</button>
            </div>
          </div>
        )}

        {!nested && addingFor === nameKey(bill) && addForPanel(billAccount(bill))}
      </React.Fragment>
    );
  };

  // Inline form: another bill under an existing name
  const addForPanel = (name) => (
    <div className="row-panel">
      <div className="row-panel-title">Add bill · {name}</div>
      <div className="row-panel-sub">A separate bill under {name}, with its own total and payments.</div>
      {formFields(addForm, setAddForm, true)}
      <div className="panel-foot">
        <button className="btn btn-ghost btn-sm" onClick={() => setAddingFor(null)}>Cancel</button>
        <button className="btn btn-primary btn-sm" onClick={saveAdd}>Add bill</button>
      </div>
    </div>
  );

  // A name holding several bills: one summary row, its bills listed under it
  const renderGroup = (g) => {
    if (isPlain(g)) return renderRow(g.items[0]);
    const t = g.items.reduce((x, b) => x + (Number(b.amount) || 0), 0);
    const p = g.items.reduce((x, b) => x + Math.min(paidFor(b.id), Number(b.amount) || 0), 0);
    const due = Math.max(0, round2(t - p));
    const done = groupSettled(g);
    const open = !collapsedNames.includes(g.key);
    const paying = groupPaying === g.key;
    const cats = [...new Set(g.items.map(b => normalizeBillCategory(b.category)))];
    const lasts = g.items.map(b => lastPaymentFor(b.id)).filter(Boolean)
      .sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.recordedAt || '').localeCompare(b.recordedAt || ''));
    const last = lasts[lasts.length - 1];
    const rowPct = t > 0 ? Math.min(100, (p / t) * 100) : 0;
    const preview = paying && Number(payForm.amount) > 0 && Number(payForm.amount) <= due + 0.001 ? allocate(g, Number(payForm.amount)) : [];

    return (
      <React.Fragment key={`name-${g.key}`}>
        <div
          className={['bill-row', 'group-row', done && 'settled', (paying || addingFor === g.key) && 'open', dragOverBillId === `name:${g.key}` && `drop-${dropMode}`, dragGroupKey === g.key && 'dragging'].filter(Boolean).join(' ')}
          draggable={canDrag}
          onDragStart={e => { setDragGroupKey(g.key); setDragBillId(null); e.dataTransfer.effectAllowed = 'move'; }}
          onDragEnd={resetDrag}
          onDragOver={e => dragOverName(e, g)}
          onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget) && dragOverBillId === `name:${g.key}`) { setDragOverBillId(null); setDropMode(null); } }}
          onDrop={handleDrop}
          data-drop-label={dragOverBillId === `name:${g.key}` && dropMode === 'nest' ? `Put under ${g.name}` : undefined}
        >
          <button className="group-toggle" onClick={() => toggleName(g.key)} aria-expanded={open} aria-label={open ? `Hide ${g.name}'s bills` : `Show ${g.name}'s bills`}>
            <span className="chevron" style={{ transform: open ? 'rotate(90deg)' : 'none' }}>▶</span>
          </button>

          <div style={{ minWidth: 0 }}>
            <div className="bill-name" title={g.name}>{g.name}<span className="count-chip">{g.items.length} bills</span></div>
            <div className="bill-meta">
              <span className="chip">{cats.length === 1 ? billCategoryLabel(cats[0]) : 'Mixed'}</span>
              {last && <span className="last-paid">Last paid {money(last.amount)} · {fmtDate(last.date)}</span>}
            </div>
          </div>

          <div className="bill-amounts">
            <div className="bill-total">{money(t)}</div>
            <div className="bill-split">
              <span className={due > 0 ? 'p' : 'z'}>Pending {money(due)}</span>
              <span className="sep">|</span>
              <span className={p > 0 ? 'd' : 'z'}>Paid {money(p)}</span>
            </div>
            {onViewLogs && <button className="logs-link" onClick={() => onViewLogs(null, g.name)}>Logs ›</button>}
          </div>

          <div className="bill-actions">
            {done ? (
              <span className="paid-badge">✓ Paid</span>
            ) : isCurrentMonth ? (
              <>
                <button className="pay-btn" onClick={() => payGroupFull(g)} title={`Record ${money(due)} paid today across ${g.name}'s bills`}>Pay all</button>
                <button className={`partial-btn${paying ? ' on' : ''}`} onClick={() => (paying ? setGroupPaying(null) : openGroupPay(g))} aria-expanded={paying}>Partial</button>
              </>
            ) : (
              <span className="paid-badge" style={{ color: 'var(--text-light)', background: 'var(--border-light)' }}>{p > 0 ? 'Partial' : 'Unpaid'}</span>
            )}
            {isCurrentMonth && (
              <RowMenu items={[
                { label: 'Add bill under this name', onClick: () => openAddFor(g.name, g.items[0]) },
                { label: 'Rename', onClick: () => renameName(g) },
              ]} />
            )}
          </div>

          {t > 0 && <div className="bill-bar" aria-hidden="true"><span style={{ width: `${rowPct}%` }} /></div>}
        </div>

        {paying && (
          <div className="row-panel">
            <div className="row-panel-title">Partial payment · {g.name}</div>
            <div className="row-panel-sub">Pay any amount up to {money(due)}. It goes to {g.name}'s unpaid bills oldest first, and each part is saved to Logs with this date.</div>
            <div className="pay-fields">
              <div>
                <div className="field-label">Amount paid (AED)</div>
                <input
                  autoFocus className="form-input" type="number" min="0" max={due} step="any" value={payForm.amount}
                  placeholder={`Up to ${money(due)}`}
                  onChange={e => setPayForm({ ...payForm, amount: e.target.value })}
                  onKeyDown={e => { if (e.key === 'Enter') saveGroupPay(g); if (e.key === 'Escape') setGroupPaying(null); }}
                />
              </div>
              <div>
                <div className="field-label">Date paid</div>
                <input className="form-input" type="date" value={payForm.date} onChange={e => setPayForm({ ...payForm, date: e.target.value })} />
              </div>
              <div>
                <div className="field-label">Note</div>
                <input className="form-input" value={payForm.note} onChange={e => setPayForm({ ...payForm, note: e.target.value })} placeholder="Cash, bank transfer…" onKeyDown={e => { if (e.key === 'Enter') saveGroupPay(g); }} />
              </div>
            </div>
            {preview.length > 0 && (
              <div className="split-preview">
                {preview.map(x => (
                  <div key={x.bill.id}><span>{x.bill.name}</span><b>{money(x.amount)}</b><em>{x.kind === 'full' ? 'settles it' : `${money(Math.max(0, (Number(x.bill.amount) || 0) - paidFor(x.bill.id) - x.amount))} left`}</em></div>
                ))}
              </div>
            )}
            <div className="panel-foot">
              <button className="btn btn-ghost btn-sm" onClick={() => setGroupPaying(null)}>Cancel</button>
              <button className="btn btn-primary btn-sm" onClick={() => saveGroupPay(g)} disabled={!(Number(payForm.amount) > 0)}>Save payment</button>
            </div>
          </div>
        )}

        {open && <div className="group-items">{g.items.map(b => renderRow(b, true))}</div>}
        {addingFor === g.key && addForPanel(g.name)}
      </React.Fragment>
    );
  };

  return (
    <div className="animate-fade-in">
      <div className="pay-head">
        <div>
          <h1>Accounts</h1>
          <div className="pay-sub">Bills for the month. Every payment is kept in Logs.</div>
        </div>
        <div className="pay-actions">
          <div className="month-nav">
            <button aria-label="Previous month" disabled={monthIdx >= allMonths.length - 1} onClick={() => setFilterMonth(allMonths[monthIdx + 1])}>‹</button>
            <select value={filterMonth} onChange={e => setFilterMonth(e.target.value)} aria-label="Month">
              {allMonths.map(m => <option key={m} value={m}>{fmtMonth(m)}</option>)}
            </select>
            <button aria-label="Next month" disabled={monthIdx <= 0} onClick={() => setFilterMonth(allMonths[monthIdx - 1])}>›</button>
          </div>
          {onViewLogs && <button className="btn btn-ghost btn-md" onClick={() => onViewLogs(null)}>Logs</button>}
          <button className="btn btn-ghost btn-md" onClick={exportCSV} disabled={!sorted.length} title="Export to CSV"><Icon name="download" size={14} /> CSV</button>
          {isCurrentMonth && <button className="btn btn-primary btn-md" onClick={openAdd}><Icon name="plus" size={14} /> Add bill</button>}
        </div>
      </div>

      {nestNotice && (
        <div className="history-banner" role="status">
          {nestNotice.name
            ? <>{nestNotice.label} now under {nestNotice.name}. Payments and logs are unchanged.</>
            : <>{nestNotice.label} is now on its own. Payments and logs are unchanged.</>}
          <button onClick={undoNest}>Undo</button>
          <button onClick={() => setNestNotice(null)} aria-label="Dismiss" style={{ marginLeft: 0, textDecoration: 'none' }}>×</button>
        </div>
      )}

      {movedNotice && (
        <div className="history-banner" role="status">
          “{movedNotice.name}” is now a one-time bill for {fmtMonth(movedNotice.month)}, so it's listed under that month.
          <button onClick={() => { setFilterMonth(movedNotice.month); setMovedNotice(null); }}>Go to {fmtMonth(movedNotice.month)}</button>
          <button onClick={() => setMovedNotice(null)} aria-label="Dismiss" style={{ marginLeft: 0, textDecoration: 'none' }}>×</button>
        </div>
      )}

      {!isCurrentMonth && (
        <div className="history-banner">
          Viewing {fmtMonth(filterMonth)}. Past months are read-only.
          <button onClick={() => setFilterMonth(currentYM())}>Back to this month</button>
        </div>
      )}

      <div className="pay-summary">
        <div className="pay-summary-grid">
          <div>
            <div className="pay-stat-label">Total</div>
            <div className="pay-stat-val">{money(total)}</div>
          </div>
          <div>
            <div className="pay-stat-label">Pending</div>
            <div className="pay-stat-val pending">{money(pending)}</div>
          </div>
          <div>
            <div className="pay-stat-label">Paid</div>
            <div className="pay-stat-val paid">{money(paid)}</div>
          </div>
        </div>
        <div className="pay-progress" aria-hidden="true"><span style={{ width: `${pct}%` }} /></div>
        <div className="pay-progress-note">{pct}% paid · {settled.length} of {sorted.length} bill{sorted.length === 1 ? '' : 's'} settled</div>
      </div>

      <div className="pay-toolbar">
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <div className="seg" role="tablist" aria-label="Category">
            {BILL_GROUPS.map(g => (
              <button key={g} role="tab" aria-selected={groupFilter === g} className={groupFilter === g ? 'on' : ''} onClick={() => setGroupFilter(g)}>
                {billCategoryLabel(g)}<span className="count">{groupCounts[g]}</span>
              </button>
            ))}
          </div>
          <div className="seg" role="tablist" aria-label="Type">
            {TYPE_FILTERS.map(t => (
              <button key={t.id} role="tab" aria-selected={typeFilter === t.id} className={typeFilter === t.id ? 'on' : ''} onClick={() => setTypeFilter(t.id)}>
                {t.label}<span className="count">{typeCounts[t.id]}</span>
              </button>
            ))}
          </div>
        </div>
        <select className="sort-select" value={sortBy} onChange={e => setSortBy(e.target.value)} aria-label="Sort">
          {SORTS.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
      </div>

      {showAddForm && (
        <div className="row-panel" style={{ borderRadius: 12, borderTop: '1px solid var(--text-faint)', marginBottom: 18 }}>
          <div className="row-panel-title" style={{ marginBottom: 12 }}>New bill</div>
          {formFields(addForm, setAddForm)}
          <div className="panel-foot">
            <button className="btn btn-ghost btn-sm" onClick={() => setShowAddForm(false)}>Cancel</button>
            <button className="btn btn-primary btn-sm" onClick={saveAdd}>Add bill</button>
          </div>
        </div>
      )}

      {bills.length === 0 ? (
        <div className="empty-state" style={{ textAlign: 'center', padding: '56px 20px', color: 'var(--text-light)', background: 'var(--card)', borderRadius: 14, border: '1px solid var(--border)' }}>
          <div style={{ fontWeight: 600, marginBottom: 6, color: 'var(--text)' }}>No bills yet</div>
          <div style={{ fontSize: 13 }}>Add rent, utilities, loans and other regular payments to track them here.</div>
        </div>
      ) : sorted.length === 0 ? (
        <div className="empty-note" style={{ padding: '24px 2px' }}>No bills match these filters for {fmtMonth(filterMonth)}.</div>
      ) : (
        <>
          {toPayGroups.length > 0 ? toPayGroups.map(renderGroup) : (
            <div className="empty-note" style={{ paddingBottom: 10 }}>Everything here is paid for {fmtMonth(filterMonth)}.</div>
          )}
          {settledGroups.length > 0 && (
            <>
              <button className="paid-toggle" onClick={() => setShowPaid(!showPaid)} aria-expanded={showPaid}>
                <span className="chevron" style={{ transform: showPaid ? 'rotate(90deg)' : 'none' }}>▶</span>
                Paid · {settledGroups.length} · {money(settledGroups.reduce((s, g) => s + g.items.reduce((x, b) => x + (Number(b.amount) || 0), 0), 0))}
              </button>
              {showPaid && settledGroups.map(renderGroup)}
            </>
          )}
          {isCurrentMonth && sorted.length > 1 && (
            <div className="hint">
              {canDrag
                ? 'Drag a bill by its edge to reorder, or onto another bill to put it under that name.'
                : 'Drag a bill onto another to put it under that name. Switch sort to "Normal order" to reorder.'}
            </div>
          )}
        </>
      )}
    </div>
  );
}
