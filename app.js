/* Meu Financeiro v2 — lógica do app */
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const DB = 'meu-financeiro-local-v1';          // mesma chave da v1: seus dados antigos continuam valendo
const APP_VERSION = '2.1';
let data = { entries: [], plans: {}, theme: 'dark', meta: {}, cards: [] };
let deferredPrompt = null;

/* ---------- utilidades ---------- */
const pad = n => String(n).padStart(2, '0');
const round2 = n => Math.round(n * 100) / 100;
const money = n => (Number(n) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const todayISO = () => ReceiptParser.localISO();           // data LOCAL (não UTC)
const monthNow = () => todayISO().slice(0, 7);
const currentMonth = () => $('#month').value || monthNow();
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = iso => new Date(iso + 'T12:00:00').toLocaleDateString('pt-BR');

let toastTimer;
function toast(msg, err) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast show' + (err ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), err ? 6000 : 3000);
}

function addMonths(ym, n) {
  let [y, m] = ym.split('-').map(Number);
  m += n; y += Math.floor((m - 1) / 12); m = ((m - 1) % 12 + 12) % 12 + 1;
  return y + '-' + pad(m);
}
function addMonthsToDate(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const ym = addMonths(y + '-' + pad(m), n);
  const [yy, mm] = ym.split('-').map(Number);
  const last = new Date(yy, mm, 0).getDate();
  return ym + '-' + pad(Math.min(d, last));
}

const MONTH_ABBR = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const ymLabel = ym => MONTH_ABBR[Number(ym.slice(5, 7)) - 1] + '/' + ym.slice(0, 4);
const daysIn = ym => new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0).getDate();

/* ---------- cartões: em qual fatura a compra cai ---------- */
// Compra até o dia de fechamento entra na fatura que fecha neste mês; depois, na do mês seguinte.
// A fatura vence no mesmo mês do fechamento se o vencimento é depois do fechamento; senão, no mês seguinte.
function firstInvoiceMonth(purchaseISO, card) {
  let ym = purchaseISO.slice(0, 7);
  if (Number(purchaseISO.slice(8, 10)) > card.closingDay) ym = addMonths(ym, 1);
  if (card.dueDay <= card.closingDay) ym = addMonths(ym, 1);
  return ym;
}
const dueDateOf = (ym, card) => ym + '-' + pad(Math.min(card.dueDay, daysIn(ym)));
function cardOf(e) {
  return e.type === 'expense' && e.payment === 'Crédito' && e.cardId ? data.cards.find(c => c.id === e.cardId) || null : null;
}

/* ---------- dados: validação e armazenamento ---------- */
const TYPES = ['income', 'expense', 'investment'];
function normalizeEntry(e) {
  if (!e || typeof e !== 'object') return null;
  const type = TYPES.includes(e.type) ? e.type : null;
  const amount = Number(e.amount);
  const date = typeof e.date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(e.date) ? e.date.slice(0, 10) : null;
  if (!type || !isFinite(amount) || amount <= 0 || !date || isNaN(new Date(date + 'T12:00:00'))) return null;
  const n = Math.round(Number(e.installments)) || 1;
  const inst = type === 'expense' && n >= 2 && n <= 60 ? n : 1;
  const out = {
    id: String(e.id || newId()),
    type,
    amount: round2(amount),
    description: String(e.description || 'Sem descrição').slice(0, 70),
    category: String(e.category || '').slice(0, 40),
    kind: ['fixed', 'variable', 'none'].includes(e.kind) ? e.kind : (type === 'expense' ? 'variable' : 'none'),
    date,
    installments: inst
  };
  if (e.payment) out.payment = String(e.payment).slice(0, 20);
  if (out.type === 'expense' && out.payment === 'Crédito' && e.cardId) out.cardId = String(e.cardId).slice(0, 40);
  if (e.source) out.source = String(e.source).slice(0, 20);
  return out;
}
function normalizeData(x) {
  const res = { entries: [], plans: {}, theme: 'dark', meta: {}, cards: [] };
  let skipped = 0;
  const ids = new Set();
  (Array.isArray(x?.entries) ? x.entries : []).forEach(e => {
    const n = normalizeEntry(e);
    if (!n) { skipped++; return; }
    while (ids.has(n.id)) n.id = newId();
    ids.add(n.id);
    res.entries.push(n);
  });
  const cids = new Set();
  (Array.isArray(x?.cards) ? x.cards : []).forEach(c => {
    const cl = Math.round(Number(c?.closingDay)), du = Math.round(Number(c?.dueDay)), name = String(c?.name || '').trim().slice(0, 40);
    if (!name || !(cl >= 1 && cl <= 31) || !(du >= 1 && du <= 31)) return;
    let id = String(c.id || newId()).slice(0, 40);
    while (cids.has(id)) id = newId();
    cids.add(id);
    res.cards.push({ id, name, bank: String(c.bank || '').trim().slice(0, 40), closingDay: cl, dueDay: du });
  });
  res.entries.forEach(e => { if (e.cardId && !cids.has(e.cardId)) delete e.cardId; });
  if (x?.plans && typeof x.plans === 'object') {
    Object.entries(x.plans).forEach(([k, v]) => {
      if (/^\d{4}-\d{2}$/.test(k) && v && typeof v === 'object')
        res.plans[k] = { goal: Math.max(0, Number(v.goal) || 0), expected: Math.max(0, Number(v.expected) || 0) };
    });
  }
  res.theme = x?.theme === 'light' ? 'light' : 'dark';
  if (x?.meta && typeof x.meta.lastBackup === 'string') res.meta.lastBackup = x.meta.lastBackup;
  return { data: res, skipped };
}

function load() {
  let raw = null;
  try { raw = localStorage.getItem(DB); } catch (e) {
    toast('⚠ Este navegador está bloqueando o armazenamento. Seus dados não serão guardados.', true);
    return;
  }
  if (!raw) return;
  try {
    data = normalizeData(JSON.parse(raw)).data;
  } catch (e) {
    try { localStorage.setItem(DB + '-corrompido-' + Date.now(), raw); } catch (_) { /* sem espaço */ }
    toast('⚠ Os dados salvos estavam corrompidos. Uma cópia foi guardada à parte; o app abriu vazio.', true);
  }
}
let persistAsked = false;
function save() {
  try {
    localStorage.setItem(DB, JSON.stringify(data));
    if (!persistAsked && navigator.storage?.persist) { persistAsked = true; navigator.storage.persist().catch(() => {}); }
    return true;
  } catch (e) {
    toast('⚠ Não consegui salvar (armazenamento cheio ou bloqueado). Exporte um backup agora.', true);
    return false;
  }
}

/* ---------- ocorrências por mês (parcelas) ---------- */
function partsOf(e) {
  const n = e.installments || 1, card = cardOf(e);
  const cents = Math.round(e.amount * 100), base = Math.floor(cents / n);
  const first = card ? firstInvoiceMonth(e.date, card) : null;
  return Array.from({ length: n }, (_, k) => {
    const amount = n < 2 ? e.amount : (k < n - 1 ? base : cents - base * (n - 1)) / 100;
    if (card) {
      const inv = addMonths(first, k);
      return { k, n, amount, date: dueDateOf(inv, card), inv, card: card.name, purchase: e.date };
    }
    return { k, n, amount, date: n < 2 ? e.date : addMonthsToDate(e.date, k) };
  });
}
function entries() {
  const m = currentMonth(), out = [];
  data.entries.forEach(e => {
    partsOf(e).forEach(p => {
      if (p.date.slice(0, 7) === m) out.push({ ...e, amount: p.amount, date: p.date, _k: p.k, _n: p.n, _total: e.amount, _card: p.card, _inv: p.inv, _purchase: p.purchase });
    });
  });
  return out;
}
function sum(type) { return round2(entries().filter(x => x.type === type).reduce((a, x) => a + x.amount, 0)); }
function plan() {
  const m = currentMonth();
  if (data.plans[m]) return data.plans[m];
  const earlier = Object.keys(data.plans).filter(k => k < m).sort().pop();
  return earlier ? data.plans[earlier] : { goal: 0, expected: 0 };
}
function setTheme() {
  document.documentElement.classList.toggle('light', data.theme === 'light');
  document.querySelector('meta[name=theme-color]').content = data.theme === 'light' ? '#f3f5f7' : '#101318';
}

/* ---------- navegação ---------- */
function show(view) {
  $$('.view').forEach(x => x.classList.toggle('active', x.id === view));
  $$('[data-view]').forEach(x => x.classList.toggle('active', x.dataset.view === view));
  if (view === 'charts') drawChart();
  if (view === 'entries') renderEntries();
  if (view === 'plan') renderPlan();
  if (view === 'settings') renderSettings();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
$$('[data-view]').forEach(b => b.addEventListener('click', () => show(b.dataset.view)));
$$('[data-go]').forEach(b => b.addEventListener('click', () => show(b.dataset.go)));

/* ---------- visão geral ---------- */
function renderHome() {
  const inc = sum('income'), exp = sum('expense'), inv = sum('investment'), balance = round2(inc - exp - inv), p = plan();
  $('#incomeTotal').textContent = money(inc);
  $('#expenseTotal').textContent = money(exp);
  $('#investTotal').textContent = money(inv);
  $('#balance').textContent = money(balance);
  $('#balance').className = 'money ' + (balance >= 0 ? 'green' : 'red');

  const status = $('#budgetStatus'), bar = $('#budgetBar');
  if (!(p.goal > 0)) {
    status.className = 'status'; status.innerHTML = '<i class="dot"></i><span>Sem meta definida</span>';
    $('#budgetNumbers').textContent = money(exp);
    $('#budgetPercent').textContent = '';
    bar.style.width = '0';
    $('#budgetMessage').textContent = 'Defina sua meta de gastos na aba Planejamento.';
  } else {
    const ratio = exp / p.goal;
    let cls = 'green', label = 'Dentro do limite', msg = 'Você está dentro da meta.';
    if (ratio >= 1) { cls = 'red'; label = 'Limite ultrapassado'; msg = 'Você ultrapassou sua meta de despesas.'; }
    else if (ratio >= .8) { cls = 'yellow'; label = 'Atenção: perto do limite'; msg = 'Você está chegando perto do limite mensal.'; }
    status.className = 'status ' + cls;
    status.innerHTML = '<i class="dot"></i><span>' + label + '</span>';
    $('#budgetNumbers').textContent = money(exp) + ' / ' + money(p.goal);
    $('#budgetPercent').textContent = (ratio * 100).toFixed(1).replace('.', ',') + '%';
    bar.style.width = Math.min(ratio * 100, 100) + '%';
    bar.style.background = cls === 'green' ? 'var(--green)' : cls === 'yellow' ? 'var(--yellow)' : 'var(--red)';
    $('#budgetMessage').textContent = msg + ' ' + (p.goal - exp >= 0 ? 'Restam ' + money(p.goal - exp) + '.' : 'Excesso de ' + money(exp - p.goal) + '.');
  }
  const recent = entries().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);
  $('#recent').innerHTML = recent.length ? recent.map(itemHTML).join('') : '<div class="empty">Nenhum lançamento neste mês. Use “Adicionar” para começar.</div>';
  renderBackupBanner();
}

function itemHTML(x) {
  const sign = x.type === 'income' ? '+' : x.type === 'expense' ? '−' : '↗';
  const c = x.type === 'income' ? 'green' : x.type === 'expense' ? 'red' : 'blue';
  const kind = x.kind === 'fixed' ? 'Fixo' : x.kind === 'variable' ? 'Variável' : '';
  const cardTxt = x._card ? ` · <span class="badge">💳 ${esc(x._card)} · fatura ${ymLabel(x._inv)}</span> compra em ${fmtDate(x._purchase)}` : '';
  const parc = x._n > 1 ? ` · <span class="badge">parcela ${x._k + 1}/${x._n}</span> compra ${money(x._total)}` : '';
  return `<div class="item"><div><strong>${esc(x.description)}</strong><small>${esc(x.category || 'Sem categoria')} · ${x._card ? 'vence ' : ''}${fmtDate(x.date)}${kind ? ' · ' + kind : ''}${x.payment ? ' · ' + esc(x.payment) : ''}${parc}${cardTxt}</small></div><span class="amount ${c}">${sign} ${money(x.amount)}</span><div class="actions"><button data-edit="${esc(x.id)}" aria-label="Editar">✎</button><button data-delete="${esc(x.id)}" aria-label="Excluir">×</button></div></div>`;
}
function renderEntries() {
  const t = $('#filterType').value, k = $('#filterKind').value;
  const xs = entries().filter(x => t === 'all' || x.type === t).filter(x => k === 'all' || x.kind === k).sort((a, b) => b.date.localeCompare(a.date));
  $('#allEntries').innerHTML = xs.length ? xs.map(itemHTML).join('') : '<div class="empty">Nenhum lançamento encontrado para este mês e filtro.</div>';
}
document.addEventListener('click', e => {
  const ed = e.target.closest('[data-edit]'), del = e.target.closest('[data-delete]');
  if (ed) { const x = data.entries.find(a => a.id === ed.dataset.edit); if (x) openEntry(x); }
  if (del) {
    const x = data.entries.find(a => a.id === del.dataset.delete);
    if (!x) return;
    const msg = x.installments > 1 ? `Excluir esta compra e as ${x.installments} parcelas?` : 'Excluir este lançamento?';
    if (confirm(msg)) { data.entries = data.entries.filter(a => a.id !== x.id); save(); refresh(); toast('Lançamento excluído.'); }
  }
});

/* ---------- formulário de lançamento ---------- */
function fillInstallmentOptions(sel) {
  sel.innerHTML = '<option value="1">À vista / 1 vez</option>' + Array.from({ length: 23 }, (_, i) => `<option value="${i + 2}">${i + 2} parcelas</option>`).join('');
}
fillInstallmentOptions($('#installments'));
fillInstallmentOptions($('#rInstallments'));

function syncEntryForm() {
  const t = $('#type').value, exp = t === 'expense';
  $('#kindField').hidden = !exp;
  $('#instField').hidden = !exp;
  $('#payField').hidden = !exp;
  const credit = exp && $('#payment').value === 'Crédito';
  $('#cardField').hidden = !credit;
  if (credit) cardPreview($('#card').value, $('#date').value, $('#cardHint'));
  const n = Number($('#installments').value), v = Number($('#amount').value);
  $('#instHint').textContent = exp && n > 1 && v > 0 ? `${n} × ${money(v / n)} ${credit && $('#card').value ? 'nas faturas seguintes' : 'a partir do mês da compra'}` : '';
}

/* seletor de cartão (formulário manual e comprovante) */
function fillCardSelect(sel, selected) {
  sel.innerHTML = '<option value="">Sem cartão (conta no mês da compra)</option>' +
    data.cards.map(c => `<option value="${esc(c.id)}">${esc(c.name)}${c.bank ? ' · ' + esc(c.bank) : ''} (fecha dia ${c.closingDay}, vence dia ${c.dueDay})</option>`).join('') +
    '<option value="__new">＋ Cadastrar novo cartão…</option>';
  sel.value = selected && data.cards.some(c => c.id === selected) ? selected : '';
}
function cardPreview(cardId, dateISO, el) {
  const c = data.cards.find(x => x.id === cardId);
  if (!c) { el.textContent = data.cards.length ? 'Sem cartão escolhido: conta no mês da compra.' : 'Nenhum cartão cadastrado: conta no mês da compra. Escolha “Cadastrar novo cartão”.'; return; }
  if (!dateISO) { el.textContent = ''; return; }
  const ym = firstInvoiceMonth(dateISO, c);
  el.textContent = `Entra na fatura de ${ymLabel(ym)} (vence ${fmtDate(dueDateOf(ym, c))}) e conta nesse mês.`;
}
function onCardSelectChange(sel, after) {
  if (sel.value !== '__new') { after(); return; }
  sel.value = '';
  openCardDialog(null, id => { fillCardSelect(sel, id); after(); });
}
$('#payment').addEventListener('input', syncEntryForm);
$('#date').addEventListener('input', syncEntryForm);
$('#card').addEventListener('change', () => onCardSelectChange($('#card'), syncEntryForm));
['#type', '#installments', '#amount'].forEach(s => $(s).addEventListener('input', syncEntryForm));

function openEntry(x) {
  $('#entryForm').reset();
  $('#entryId').value = x?.id || '';
  $('#dialogTitle').textContent = x ? 'Editar lançamento' : 'Novo lançamento';
  $('#type').value = x?.type || 'expense';
  $('#amount').value = x?.amount ?? '';
  $('#description').value = x?.description || '';
  $('#category').value = x?.category || '';
  $('#kind').value = x?.kind === 'fixed' ? 'fixed' : 'variable';
  $('#date').value = x?.date || todayISO();
  $('#installments').value = String(x?.installments || 1);
  $('#payment').value = x?.payment || '';
  if (x?.payment && $('#payment').value !== x.payment) $('#payment').value = '';
  fillCardSelect($('#card'), x?.cardId);
  syncEntryForm();
  $('#entryDialog').showModal();
}
$('#add').onclick = $('#navAdd').onclick = () => openEntry();
$('#closeDialog').onclick = () => $('#entryDialog').close();

$('#entryForm').onsubmit = e => {
  e.preventDefault();
  const id = $('#entryId').value;
  const old = id ? data.entries.find(a => a.id === id) : null;
  const type = $('#type').value;
  const x = normalizeEntry({
    ...(old || {}),                                   // preserva pagamento, origem etc. ao editar
    id: id || newId(),
    type,
    amount: Number($('#amount').value),
    description: $('#description').value.trim() || 'Sem descrição',
    category: $('#category').value.trim(),
    kind: type === 'expense' ? $('#kind').value : 'none',
    date: $('#date').value,
    payment: type === 'expense' ? $('#payment').value : '',
    cardId: type === 'expense' && $('#payment').value === 'Crédito' ? $('#card').value : '',
    installments: type === 'expense' ? Number($('#installments').value) : 1
  });
  if (!x) { toast('Confira valor e data.', true); return; }
  const i = data.entries.findIndex(a => a.id === x.id);
  if (i >= 0) data.entries[i] = x; else data.entries.push(x);
  if (save()) { $('#entryDialog').close(); refresh(); toast('Lançamento salvo.'); }
};

/* ---------- planejamento ---------- */
function renderPlan() {
  const p = plan();
  $('#goal').value = p.goal || '';
  $('#expected').value = p.expected || '';
  const exp = sum('expense'), inc = sum('income');
  $('#remaining').textContent = money(p.goal - exp);
  $('#remaining').className = 'money ' + (p.goal - exp >= 0 ? 'green' : 'red');
  $('#incomeGap').textContent = money(Math.max(0, p.expected - inc));
}
$('#savePlan').onclick = () => {
  data.plans[currentMonth()] = { goal: Math.max(0, Number($('#goal').value) || 0), expected: Math.max(0, Number($('#expected').value) || 0) };
  if (save()) { refresh(); toast('Planejamento salvo.'); }
};

/* ---------- gráficos ---------- */
function drawChart() {
  const mode = $('#chartMode').value, xs = entries(), groups = {};
  const colors = ['#ffd60a', '#65c18c', '#8bbcff', '#f07178', '#bd9cf7', '#f4a261', '#55c2b8', '#e6a4c4', '#aab5c2'];
  let selected = [], title = '';
  const group = (list, keyFn) => {
    list.forEach(x => { const k = keyFn(x); const key = k.trim().toLowerCase(); (groups[key] ||= { label: k.trim(), v: 0 }).v += x.amount; });
    return Object.values(groups).map(g => [g.label, round2(g.v)]).sort((a, b) => b[1] - a[1]);
  };
  const exps = xs.filter(x => x.type === 'expense');
  if (mode === 'expense-kind') {
    title = 'Despesas: fixas x variáveis';
    selected = [['Fixas', exps.filter(x => x.kind === 'fixed').reduce((a, x) => a + x.amount, 0)], ['Variáveis', exps.filter(x => x.kind !== 'fixed').reduce((a, x) => a + x.amount, 0)]];
  } else if (mode === 'expense-item') { title = 'Despesas por conta'; selected = group(exps, x => x.description); }
  else if (mode === 'expense-cat') { title = 'Despesas por categoria'; selected = group(exps, x => x.category || 'Sem categoria'); }
  else if (mode === 'income') { title = 'Entradas por origem'; selected = group(xs.filter(x => x.type === 'income'), x => x.category || x.description); }
  else if (mode === 'investment') { title = 'Investimentos por destino'; selected = group(xs.filter(x => x.type === 'investment'), x => x.category || x.description); }
  else if (mode === 'budget') {
    title = 'Meta de gastos';
    const p = plan(), spent = sum('expense');
    selected = [['Gasto realizado', spent], ['Meta restante', Math.max(0, p.goal - spent)]];
  }
  $('#chartTitle').textContent = title;
  const total = selected.reduce((a, x) => a + x[1], 0);
  $('#chartSum').textContent = money(total);
  const canvas = $('#chart'), ctx = canvas.getContext('2d'), rect = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  canvas.width = rect.width * dpr; canvas.height = rect.height * dpr;
  ctx.scale(dpr, dpr);
  const w = rect.width, h = rect.height;
  ctx.clearRect(0, 0, w, h);
  const nonzero = selected.filter(x => x[1] > 0);
  $('#chartEmpty').textContent = nonzero.length ? '' : 'Ainda não há dados suficientes para este gráfico neste mês.';
  if (nonzero.length) {
    const cx = w / 2, cy = h / 2, r = Math.min(w * .31, h * .42), inner = r * .57;
    let start = -Math.PI / 2;
    nonzero.forEach((v, i) => {
      const a = v[1] / total * Math.PI * 2;
      ctx.beginPath(); ctx.arc(cx, cy, r, start, start + a); ctx.arc(cx, cy, inner, start + a, start, true); ctx.closePath();
      ctx.fillStyle = colors[i % colors.length]; ctx.fill();
      start += a;
    });
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--text');
    ctx.textAlign = 'center'; ctx.font = '600 15px system-ui';
    ctx.fillText(money(total), cx, cy + 5);
  }
  $('#legend').innerHTML = selected.map((v, i) => `<span><i class="swatch" style="background:${colors[i % colors.length]}"></i>${esc(v[0])}: <b>${money(v[1])}</b></span>`).join('');
}
$('#chartMode').onchange = drawChart;
window.addEventListener('resize', () => { if ($('#charts').classList.contains('active')) drawChart(); });

/* ---------- mês / tema ---------- */
function refresh() {
  renderHome(); renderEntries(); renderPlan();
  if ($('#charts').classList.contains('active')) drawChart();
}
$('#month').onchange = () => { if (!$('#month').value) $('#month').value = monthNow(); refresh(); };
$('#prevMonth').onclick = () => { $('#month').value = addMonths(currentMonth(), -1); refresh(); };
$('#nextMonth').onclick = () => { $('#month').value = addMonths(currentMonth(), 1); refresh(); };
$('#filterType').onchange = renderEntries;
$('#filterKind').onchange = renderEntries;
$('#theme').onclick = () => {
  data.theme = data.theme === 'dark' ? 'light' : 'dark';
  save(); setTheme();
  if ($('#charts').classList.contains('active')) drawChart();
};

/* ---------- cadastro de cartões ---------- */
let cardSaved = null;
function openCardDialog(card, onSaved) {
  cardSaved = onSaved || null;
  $('#cardForm').reset();
  $('#cardId').value = card?.id || '';
  $('#cardDialogTitle').textContent = card ? 'Editar cartão' : 'Novo cartão';
  $('#cardName').value = card?.name || '';
  $('#cardBank').value = card?.bank || '';
  $('#cardClosing').value = card?.closingDay || '';
  $('#cardDue').value = card?.dueDay || '';
  const used = card ? data.entries.filter(e => e.cardId === card.id).length : 0;
  $('#cardEditHint').textContent = card && used ? `Atenção: as novas datas valem para as ${used} compra(s) já lançadas neste cartão, que serão recalculadas.` : '';
  $('#cardDialog').showModal();
}
$('#closeCardDialog').onclick = () => $('#cardDialog').close();
$('#addCard').onclick = () => openCardDialog(null, () => renderCards());
$('#cardForm').onsubmit = e => {
  e.preventDefault();
  const cl = Math.round(Number($('#cardClosing').value)), du = Math.round(Number($('#cardDue').value)), name = $('#cardName').value.trim();
  if (!name || !(cl >= 1 && cl <= 31) || !(du >= 1 && du <= 31)) { toast('Confira o nome e os dias (1 a 31).', true); return; }
  const id = $('#cardId').value, old = id ? data.cards.find(c => c.id === id) : null;
  const card = { id: id || newId(), name, bank: $('#cardBank').value.trim(), closingDay: cl, dueDay: du };
  const snapshot = data.cards.slice();
  if (old) data.cards = data.cards.map(c => c.id === id ? card : c); else data.cards.push(card);
  if (!save()) { data.cards = snapshot; return; }
  $('#cardDialog').close();
  refresh(); renderCards();
  if (cardSaved) cardSaved(card.id);
  cardSaved = null;
  toast(old ? 'Cartão atualizado. As compras foram recalculadas.' : 'Cartão cadastrado.');
};
function renderCards() {
  $('#cardList').innerHTML = data.cards.length ? data.cards.map(c =>
    `<div class="item"><div><strong>💳 ${esc(c.name)}</strong><small>${c.bank ? esc(c.bank) + ' · ' : ''}fecha dia ${c.closingDay} · vence dia ${c.dueDay}</small></div><span></span><div class="actions"><button data-editcard="${esc(c.id)}" aria-label="Editar cartão">✎</button><button data-delcard="${esc(c.id)}" aria-label="Excluir cartão">×</button></div></div>`).join('')
    : '<div class="empty">Nenhum cartão cadastrado.</div>';
}
document.addEventListener('click', e => {
  const ed = e.target.closest('[data-editcard]'), del = e.target.closest('[data-delcard]');
  if (ed) { const c = data.cards.find(x => x.id === ed.dataset.editcard); if (c) openCardDialog(c, () => renderCards()); }
  if (del) {
    const c = data.cards.find(x => x.id === del.dataset.delcard);
    if (!c) return;
    const used = data.entries.filter(x => x.cardId === c.id).length;
    if (!confirm(`Excluir o cartão “${c.name}”?` + (used ? `\n${used} compra(s) ligadas a ele voltam a contar no mês da compra.` : ''))) return;
    const snap = { cards: data.cards, entries: data.entries };
    data.cards = data.cards.filter(x => x.id !== c.id);
    data.entries = data.entries.map(x => { if (x.cardId !== c.id) return x; const { cardId, ...rest } = x; return rest; });
    if (!save()) { data.cards = snap.cards; data.entries = snap.entries; return; }
    refresh(); renderCards(); toast('Cartão excluído.');
  }
});

/* ---------- backup ---------- */
function backupBlob() {
  data.meta.lastBackup = new Date().toISOString();
  save();
  return new Blob([JSON.stringify({ app: DB, version: 2, exportedAt: data.meta.lastBackup, data }, null, 2)], { type: 'application/json' });
}
const backupName = () => 'backup-meu-financeiro-' + todayISO() + '.json';
function exportBackup() {
  const blob = backupBlob(), a = document.createElement('a'), u = URL.createObjectURL(blob);
  a.href = u; a.download = backupName(); document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 4000);
  renderSettings(); renderBackupBanner();
  toast('Backup exportado. Guarde o arquivo em local seguro.');
}
$('#export').onclick = $('#bannerExport').onclick = exportBackup;

const canShareFiles = () => { try { return !!(navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.json', { type: 'application/json' })] })); } catch (e) { return false; } };
$('#shareBackup').hidden = !canShareFiles();
$('#shareBackup').onclick = async () => {
  const file = new File([backupBlob()], backupName(), { type: 'application/json' });
  try { await navigator.share({ files: [file], title: 'Backup Meu Financeiro' }); renderSettings(); renderBackupBanner(); }
  catch (e) { if (e.name !== 'AbortError') toast('Não foi possível abrir o compartilhamento. Use “Exportar backup”.', true); }
};

$('#import').onclick = () => $('#backupFile').click();
$('#backupFile').onchange = async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    if (f.size > 20 * 1024 * 1024) throw Error('grande');
    const j = JSON.parse(await f.text());
    if (j.app !== DB || !j.data || !Array.isArray(j.data.entries)) throw Error('invalid');
    const { data: nd, skipped } = normalizeData(j.data);
    const msg = `O backup tem ${nd.entries.length} lançamento(s)` + (skipped ? ` (${skipped} inválido(s) serão ignorados)` : '') + `.\nA importação substituirá os ${data.entries.length} lançamento(s) atuais deste aparelho. Continuar?`;
    if (!confirm(msg)) return;
    const before = data;
    data = nd;
    if (!save()) { data = before; return; }
    setTheme(); refresh(); renderSettings();
    toast(`Backup restaurado: ${nd.entries.length} lançamento(s).`);
  } catch (err) {
    toast('Não foi possível importar. Selecione um backup válido deste aplicativo.', true);
  }
};
$('#clear').onclick = () => {
  if (confirm('Isso apagará todos os lançamentos e planejamentos salvos neste aparelho. Faça backup antes. Tem certeza?')) {
    data = { entries: [], plans: {}, theme: data.theme, meta: {}, cards: [] };
    if (save()) { refresh(); renderSettings(); toast('Dados apagados.'); }
  }
};
function renderBackupBanner() {
  const last = data.meta.lastBackup ? new Date(data.meta.lastBackup) : null;
  const days = last ? Math.floor((Date.now() - last) / 864e5) : null;
  const need = data.entries.length > 0 && (days === null || days >= 30);
  $('#backupBanner').hidden = !need;
  if (need) $('#backupBannerText').textContent = days === null ? 'Você ainda não fez backup dos seus dados.' : `Seu último backup foi há ${days} dias.`;
}
async function renderSettings() {
  renderCards();
  const last = data.meta.lastBackup ? new Date(data.meta.lastBackup).toLocaleString('pt-BR') : null;
  $('#backupInfo').textContent = last ? 'Último backup: ' + last : 'Nenhum backup feito ainda.';
  $('#warmInfo').textContent = localStorage.getItem('mf-ocr-ready') ? 'Leitor pronto para uso offline ✓' : 'Ainda não baixado. Ele também é baixado na primeira leitura.';
  $('#versionInfo').textContent = 'Versão ' + APP_VERSION;
  try {
    if (navigator.storage?.persisted) {
      const p = await navigator.storage.persisted();
      $('#storageInfo').textContent = p ? 'Armazenamento protegido contra limpeza automática ✓' : 'O navegador pode limpar dados se faltar espaço; por isso o backup é importante.';
    }
  } catch (e) { /* ignora */ }
}

/* ---------- instalação / offline ---------- */
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredPrompt = e; $('#install').hidden = false; });
$('#install').onclick = async () => {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  await deferredPrompt.userChoice;
  deferredPrompt = null; $('#install').hidden = true;
};
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
$('#warm').onclick = async () => {
  $('#warm').disabled = true;
  try {
    await Scanner.warmup(m => $('#warmInfo').textContent = m);
    try { localStorage.setItem('mf-ocr-ready', '1'); } catch (e) { /* ok */ }
    $('#warmInfo').textContent = 'Leitor pronto para uso offline ✓';
  } catch (e) { $('#warmInfo').textContent = 'Falhou: ' + e.message; }
  $('#warm').disabled = false;
};

/* ---------- comprovantes ---------- */
let receiptUrl = null, lastParsed = null;
function setOcrStatus(msg) { $('#ocrStatus').textContent = msg; }
function setOcrBar(show, pct) { $('#ocrBar').hidden = !show; if (show) $('#ocrBar i').style.width = (pct || 0) + '%'; }
function resetReceipt() {
  $('#receiptReview').hidden = true;
  $('#receiptPreview').hidden = true;
  if (receiptUrl) { URL.revokeObjectURL(receiptUrl); receiptUrl = null; }
  $('#receiptPreview').removeAttribute('src');
  $('#receiptFile').value = ''; $('#receiptCam').value = '';
  setOcrBar(false);
}
async function handleReceiptFile(f) {
  if (!f) return;
  const isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
  if (!isPdf && !f.type.startsWith('image/')) { toast('Escolha uma imagem ou um PDF.', true); return; }
  if (f.size > 30 * 1024 * 1024) { toast('Arquivo muito grande (máx. 30 MB).', true); return; }
  $('#receiptReview').hidden = true;
  if (receiptUrl) URL.revokeObjectURL(receiptUrl);
  if (isPdf) { $('#receiptPreview').hidden = true; receiptUrl = null; }
  else { receiptUrl = URL.createObjectURL(f); $('#receiptPreview').src = receiptUrl; $('#receiptPreview').hidden = false; }
  setOcrBar(true, 3);
  try {
    const t0 = performance.now();
    const r = await Scanner.read(f, msg => {
      setOcrStatus(msg);
      const m = msg.match(/(\d+)%/); if (m) setOcrBar(true, +m[1]);
    });
    try { localStorage.setItem('mf-ocr-ready', '1'); } catch (e) { /* ok */ }
    fillReceiptForm(r, (performance.now() - t0) / 1000);
  } catch (err) {
    setOcrStatus('Não foi possível ler: ' + err.message);
  }
  setOcrBar(false);
}
$('#receiptFile').onchange = e => handleReceiptFile(e.target.files[0]);
$('#receiptCam').onchange = e => handleReceiptFile(e.target.files[0]);

function fillReceiptForm(r, secs) {
  const p = r.parsed; lastParsed = p;
  $('#rType').value = p.type;
  $('#rAmount').value = p.amount === '' ? '' : p.amount;
  $('#rDate').value = p.date;
  $('#rMerchant').value = p.description;
  $('#rPayment').value = p.payment;
  fillCardSelect($('#rCard'), guessCard(r.text));
  $('#rInstallments').value = String(p.installments);
  $('#rCategory').value = p.category;
  $('#rKind').value = p.kind;
  $('#rRaw').value = r.text || '(PDF com texto: lido direto, sem OCR)';
  $('#rDateWarn').hidden = p.dateFound;
  $('#rDate').classList.toggle('bad', !p.dateFound);
  $('#rAmount').classList.toggle('bad', p.amount === '' || !p.amountStrong);
  syncReceiptInstallment(); syncReceiptCard();
  $('#rChips').innerHTML = (p.candidates || []).filter(v => v !== p.amount).map(v => `<button type="button" class="chip" data-amt="${v}">${money(v)}</button>`).join('');
  const conf = p.confidence >= 85 ? 'alta' : p.confidence >= 60 ? 'média' : 'baixa';
  const how = r.method === 'pdf' ? 'PDF (texto exato)' : 'foto/imagem (OCR)';
  $('#receiptInfo').innerHTML = `Documento: <b>${esc(ReceiptParser.DOC_LABEL[p.doc])}</b> · Origem: ${how} · Confiança: <b>${conf}</b>` +
    (p.amount === '' ? '<br><span class="warn">Não encontrei o valor. Digite-o abaixo.</span>' :
      p.amountStrong ? '' : '<br><span class="warn">Não tenho certeza do valor. Toque em outro valor sugerido ou digite.</span>');
  $('#receiptReview').hidden = false;
  setOcrStatus(`Leitura concluída em ${secs.toFixed(0)} s. Confira e corrija antes de salvar.`);
  $('#receiptReview').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
$('#rChips').addEventListener('click', e => {
  const b = e.target.closest('[data-amt]');
  if (b) { $('#rAmount').value = b.dataset.amt; $('#rAmount').classList.remove('bad'); syncReceiptInstallment(); }
});
function guessCard(text) {
  if (data.cards.length === 1) return data.cards[0].id;
  const t = (text || '').toLowerCase();
  const hit = data.cards.find(c => (c.bank && t.includes(c.bank.toLowerCase())) || t.includes(c.name.toLowerCase()));
  return hit ? hit.id : '';
}
function syncReceiptCard() {
  const credit = $('#rType').value === 'expense' && $('#rPayment').value === 'Crédito';
  $('#rCardField').hidden = !credit;
  if (credit) cardPreview($('#rCard').value, $('#rDate').value, $('#rCardHint'));
}
$('#rPayment').addEventListener('change', syncReceiptCard);
$('#rDate').addEventListener('input', syncReceiptCard);
$('#rCard').addEventListener('change', () => onCardSelectChange($('#rCard'), syncReceiptCard));
function syncReceiptInstallment() {
  const n = Number($('#rInstallments').value), v = Number($('#rAmount').value);
  $('#rInstallmentValue').value = n > 1 && v ? (v / n).toFixed(2) : '';
}
$('#rInstallments').onchange = syncReceiptInstallment;
$('#rAmount').addEventListener('input', syncReceiptInstallment);
$('#rType').onchange = () => { if ($('#rType').value !== 'expense') $('#rInstallments').value = '1'; syncReceiptInstallment(); syncReceiptCard(); };

$('#confirmReceipt').onclick = () => {
  const type = $('#rType').value;
  const x = normalizeEntry({
    id: newId(),
    type,
    amount: Number($('#rAmount').value),
    description: $('#rMerchant').value.trim(),
    category: $('#rCategory').value.trim() || 'Compras',
    kind: type === 'expense' ? $('#rKind').value : 'none',
    date: $('#rDate').value,
    payment: type === 'expense' ? $('#rPayment').value : '',
    cardId: type === 'expense' && $('#rPayment').value === 'Crédito' ? $('#rCard').value : '',
    installments: type === 'expense' ? Number($('#rInstallments').value) : 1,
    source: 'receipt'
  });
  if (!x || !$('#rMerchant').value.trim()) { toast('Confira valor, data e descrição antes de salvar.', true); return; }
  const dup = data.entries.find(a => a.type === x.type && a.date === x.date && a.amount === x.amount);
  if (dup && !confirm(`Já existe um lançamento igual (“${dup.description}”, ${money(dup.amount)}, ${fmtDate(dup.date)}). Salvar mesmo assim?`)) return;
  data.entries.push(x);
  if (!save()) { data.entries.pop(); return; }
  $('#month').value = x.date.slice(0, 7);
  resetReceipt();
  setOcrStatus('Lançamento salvo após sua confirmação. Pode ler outro comprovante.');
  refresh();
  toast('Lançamento salvo.');
};

/* ---------- início ---------- */
load();
$('#month').value = monthNow();
setTheme();
refresh();
