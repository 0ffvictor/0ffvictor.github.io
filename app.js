/* Meu Financeiro — lógica do app (v2.2) */
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const DB = 'meu-financeiro-local-v1';          // mesma chave da v1: seus dados antigos continuam valendo
const APP_VERSION = '2.2.2';
const emptyData = theme => ({ entries: [], plans: {}, theme: theme || 'dark', meta: {}, cards: [], invest: { opening: 0 }, home: null });
let data = emptyData();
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
const monthLabel = ym => MONTH_ABBR[Number(ym.slice(5, 7)) - 1].replace(/^./, c => c.toUpperCase()) + '.' + ym.slice(0, 4);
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

// Antecipação: abate a primeira fatura que ainda vence na data do pagamento (ou depois dela).
function prepayTarget(e, card) {
  let ym = e.date.slice(0, 7);
  if (dueDateOf(ym, card) < e.date) ym = addMonths(ym, 1);
  return ym;
}
// Fatura de um cartão para o mês ym (mês em que ela vence): total, já antecipado e o que falta pagar.
function cardInvoice(card, ym, excludeId) {
  let cents = 0, paid = 0;
  data.entries.forEach(e => {
    if (e.cardId !== card.id) return;
    if (e.type === 'expense' && cardOf(e)) partsOf(e).forEach(p => { if (p.inv === ym) cents += Math.round(p.amount * 100); });
    else if (e.type === 'prepay' && e.id !== excludeId && prepayTarget(e, card) === ym) paid += Math.round(e.amount * 100);
  });
  return { total: cents / 100, paid: paid / 100, left: (cents - paid) / 100, due: dueDateOf(ym, card) };
}
// Na aba do mês M aparece sempre a fatura do mês seguinte (a que vence em M+1): Dez → fatura de Jan, Jan → Fev...
const invoiceMonthFor = (card, M) => addMonths(M, 1);
// Data de fechamento da fatura que vence em invM
const closingDateOf = (invM, card) => { const cm = card.dueDay <= card.closingDay ? addMonths(invM, -1) : invM; return cm + '-' + pad(Math.min(card.closingDay, daysIn(cm))); };
// Limite usado agora: faturas ainda não vencidas + parcelas futuras, menos o que já foi antecipado.
function cardCommitted(card) {
  const today = todayISO();
  let c = 0;
  data.entries.forEach(e => {
    if (e.cardId !== card.id || e.date > today) return;
    if (e.type === 'expense' && cardOf(e)) partsOf(e).forEach(p => { if (p.date >= today) c += Math.round(p.amount * 100); });
    else if (e.type === 'prepay' && dueDateOf(prepayTarget(e, card), card) >= today) c -= Math.round(e.amount * 100);
  });
  return Math.max(0, c / 100);
}
// Total investido (saldo inicial + aportes − retiradas) até o fim do mês ym.
function investTotalUntil(ym, excludeId) {
  let t = Math.round((data.invest.opening || 0) * 100);
  data.entries.forEach(e => {
    if (e.id === excludeId || e.date.slice(0, 7) > ym) return;
    if (e.type === 'investment') t += Math.round(e.amount * 100);
    if (e.type === 'withdraw') t -= Math.round(e.amount * 100);
  });
  return t / 100;
}

/* ---------- dados: validação e armazenamento ---------- */
const TYPES = ['income', 'expense', 'investment', 'withdraw', 'prepay'];
const DEFAULT_DESC = { prepay: 'Antecipação de fatura', withdraw: 'Retirada', investment: 'Aporte' };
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
    description: String(e.description || DEFAULT_DESC[type] || 'Sem descrição').slice(0, 70),
    category: String(e.category || '').slice(0, 40),
    kind: ['fixed', 'variable', 'none'].includes(e.kind) ? e.kind : (type === 'expense' ? 'variable' : 'none'),
    date,
    installments: inst
  };
  if (e.payment) out.payment = String(e.payment).slice(0, 20);
  if (((out.type === 'expense' && out.payment === 'Crédito') || out.type === 'prepay') && e.cardId) out.cardId = String(e.cardId).slice(0, 40);
  if (e.source) out.source = String(e.source).slice(0, 20);
  return out;
}
function normalizeData(x) {
  const res = emptyData();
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
    res.cards.push({ id, name, bank: String(c.bank || '').trim().slice(0, 40), closingDay: cl, dueDay: du, limit: Math.max(0, round2(Number(c.limit) || 0)) });
  });
  res.entries = res.entries.filter(e => { if (e.type === 'prepay' && !cids.has(e.cardId)) { skipped++; return false; } return true; });
  res.entries.forEach(e => { if (e.cardId && !cids.has(e.cardId)) delete e.cardId; });
  res.invest.opening = Math.max(0, round2(Number(x?.invest?.opening) || 0));
  res.home = Array.isArray(x?.home) ? x.home.filter(v => typeof v === 'string').slice(0, 60) : null;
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
  if (view === 'invest') renderInvest();
  if (view === 'plan') renderPlan();
  if (view === 'settings') renderSettings();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
$$('[data-view]').forEach(b => b.addEventListener('click', () => show(b.dataset.view)));
document.addEventListener('click', e => { const g = e.target.closest('[data-go]'); if (g) show(g.dataset.go); });
document.addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[data-go][role=button]')) { e.preventDefault(); show(e.target.dataset.go); }
});

/* ---------- visão geral (cards personalizáveis) ---------- */
const DEFAULT_HOME = ['income', 'expense', 'invest-month', 'balance', 'budget', 'recent'];
function homeCatalog() {
  return [
    { id: 'income', label: 'Entradas do mês', kind: 'tile' },
    { id: 'expense', label: 'Despesas do mês', kind: 'tile' },
    { id: 'balance', label: 'Saldo do mês', kind: 'tile' },
    { id: 'invest-month', label: 'Investido no mês (abre a aba Investimentos)', kind: 'tile' },
    { id: 'invest-total', label: 'Investimento total acumulado (abre a aba Investimentos)', kind: 'tile' },
    { id: 'budget', label: 'Limite de gastos (meta)', kind: 'panel' },
    { id: 'cards-all', label: 'Cartões de crédito: todos juntos', kind: 'panel' },
    ...data.cards.map(c => ({ id: 'card:' + c.id, label: 'Cartão: ' + c.name + (c.bank ? ' · ' + c.bank : ''), kind: 'panel' })),
    { id: 'recent', label: 'Últimos lançamentos', kind: 'panel' }
  ];
}
const ordinary = () => entries().filter(x => x.type === 'income' || x.type === 'expense' || x.type === 'prepay');

function tileHTML(id) {
  const inc = sum('income'), exp = sum('expense'), inv = sum('investment'), wd = sum('withdraw'), ym = currentMonth();
  if (id === 'income') return `<div class="stat"><span>Entradas do mês</span><b class="money green" id="incomeTotal">${money(inc)}</b></div>`;
  if (id === 'expense') return `<div class="stat"><span>Despesas do mês</span><b class="money" id="expenseTotal">${money(exp)}</b></div>`;
  if (id === 'balance') { const bal = round2(inc - exp - inv + wd); return `<div class="stat"><span>Saldo do mês</span><b class="money ${bal >= 0 ? 'green' : 'red'}" id="balance">${money(bal)}</b></div>`; }
  if (id === 'invest-month') return `<div class="stat link" data-go="invest" role="button" tabindex="0"><span>Investido no mês ›</span><b class="money blue" id="investTotal">${money(inv)}</b><small>Retiradas: ${money(wd)}</small></div>`;
  if (id === 'invest-total') return `<div class="stat link" data-go="invest" role="button" tabindex="0"><span>Investimento total ›</span><b class="money blue" id="investAll">${money(investTotalUntil(ym))}</b><small>acumulado até ${monthLabel(ym)}</small></div>`;
  return '';
}
function budgetHTML() {
  const exp = sum('expense'), p = plan();
  let cls = '', label = 'Sem meta definida', nums = money(exp), pct = '', w = 0, color = 'var(--green)', msg = 'Defina sua meta de gastos na aba Planejamento.';
  if (p.goal > 0) {
    const ratio = exp / p.goal;
    cls = 'green'; label = 'Dentro do limite'; msg = 'Você está dentro da meta.';
    if (ratio >= 1) { cls = 'red'; label = 'Limite ultrapassado'; msg = 'Você ultrapassou sua meta de despesas.'; color = 'var(--red)'; }
    else if (ratio >= .8) { cls = 'yellow'; label = 'Atenção: perto do limite'; msg = 'Você está chegando perto do limite mensal.'; color = 'var(--yellow)'; }
    nums = money(exp) + ' / ' + money(p.goal);
    pct = (ratio * 100).toFixed(1).replace('.', ',') + '%';
    w = Math.min(ratio * 100, 100);
    msg += ' ' + (p.goal - exp >= 0 ? 'Restam ' + money(p.goal - exp) + '.' : 'Excesso de ' + money(exp - p.goal) + '.');
  }
  return `<div class="panel"><div class="row"><div><h2>Limite de gastos</h2><div class="hint">Acompanhe quanto da sua meta mensal já foi usado.</div></div><div id="budgetStatus" class="status ${cls}"><i class="dot"></i><span>${label}</span></div></div><div class="row" style="margin-top:12px"><strong id="budgetNumbers" class="money">${nums}</strong><span id="budgetPercent" class="hint">${pct}</span></div><div class="progress"><i id="budgetBar" style="width:${w}%;background:${color}"></i></div><div class="hint" id="budgetMessage">${msg}</div></div>`;
}
function limitRows(limit, used) {
  const ratio = used / limit, color = ratio >= 1 ? 'var(--red)' : ratio >= .8 ? 'var(--yellow)' : 'var(--green)';
  return `<div class="kv"><span>Limite</span><b>${money(limit)}</b></div><div class="limitbar"><i style="width:${Math.min(100, ratio * 100)}%;background:${color}"></i></div><div class="kv"><span>Usado (faturas em aberto + parcelas futuras)</span><b>${money(used)}</b></div><div class="kv"><span>Disponível agora</span><b class="${limit - used >= 0 ? 'green' : 'red'}">${money(limit - used)}</b></div>`;
}
function cardPanelHTML(card) {
  const M = currentMonth(), invM = invoiceMonthFor(card, M), inv = cardInvoice(card, invM), used = cardCommitted(card);
  return `<div class="panel"><h2>💳 ${esc(card.name)}</h2><div class="hint">${card.bank ? esc(card.bank) + ' · ' : ''}fecha dia ${card.closingDay} · vence dia ${card.dueDay}</div>
<div class="kv homegap"><span>Gastos de ${monthLabel(M)} → fatura de ${monthLabel(invM)} (fecha ${fmtDate(closingDateOf(invM, card))}, vence ${fmtDate(inv.due)})</span><b>${money(inv.total)}</b></div>
<div class="kv"><span>Antecipado</span><b>${money(inv.paid)}</b></div>
<div class="kv"><span>Falta pagar da fatura</span><b class="${inv.left < 0 ? 'red' : ''}">${money(inv.left)}</b></div>
${card.limit > 0 ? limitRows(card.limit, used) : '<div class="hint">Informe o limite em Ajustes → Cartões para ver o disponível.</div>'}</div>`;
}
function allCardsHTML() {
  const M = currentMonth();
  const legacy = entries().filter(x => x.type === 'expense' && x.payment === 'Crédito' && !x._card).reduce((a, x) => a + x.amount, 0);
  let spent = legacy, paid = 0, limit = 0, used = 0;
  data.cards.forEach(c => {
    const inv = cardInvoice(c, invoiceMonthFor(c, M));
    spent += inv.total; paid += inv.paid;
    if (c.limit > 0) { limit += c.limit; used += cardCommitted(c); }
  });
  spent = round2(spent); paid = round2(paid);
  return `<div class="panel"><h2>💳 Cartões de crédito (todos)</h2><div class="hint">${data.cards.length} cartão(ões) cadastrado(s)</div>
<div class="kv homegap"><span>Gastos no crédito em ${monthLabel(M)} (vão para a próxima fatura de cada cartão)</span><b>${money(spent)}</b></div>
<div class="kv"><span>Antecipado</span><b>${money(paid)}</b></div>
<div class="kv"><span>Falta pagar</span><b>${money(spent - paid)}</b></div>
${limit > 0 ? limitRows(limit, used) : '<div class="hint">Informe o limite dos cartões em Ajustes para ver o disponível.</div>'}</div>`;
}
function recentHTML() {
  const recent = ordinary().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);
  return `<div class="panel"><div class="row"><h2>Últimos lançamentos</h2><button class="btn" data-go="entries">Ver todos</button></div><div id="recent" class="list">${recent.length ? recent.map(itemHTML).join('') : '<div class="empty">Nenhum lançamento neste mês. Use “Novo” para começar.</div>'}</div></div>`;
}
function renderHome() {
  const cat = Object.fromEntries(homeCatalog().map(c => [c.id, c]));
  const ids = (data.home || DEFAULT_HOME).filter(id => cat[id]);
  let html = '', tiles = '';
  const flush = () => { if (tiles) { html += `<div class="stats">${tiles}</div>`; tiles = ''; } };
  ids.forEach(id => {
    if (cat[id].kind === 'tile') { tiles += tileHTML(id); return; }
    flush();
    html += id === 'budget' ? budgetHTML() : id === 'cards-all' ? allCardsHTML() : id === 'recent' ? recentHTML() : cardPanelHTML(data.cards.find(c => 'card:' + c.id === id));
  });
  flush();
  $('#homeCards').innerHTML = html || '<div class="empty">Nenhum card selecionado. Toque em “Personalizar”.</div>';
  renderBackupBanner();
}

/* personalizar tela inicial */
let homeDraft = [];
function buildHomeDraft(selected) {
  const cat = homeCatalog();
  const sel = selected.filter(id => cat.some(c => c.id === id));
  homeDraft = [...sel.map(id => ({ id, on: true })), ...cat.filter(c => !sel.includes(c.id)).map(c => ({ id: c.id, on: false }))];
}
function renderHomeList() {
  const cat = Object.fromEntries(homeCatalog().map(c => [c.id, c]));
  $('#homeList').innerHTML = homeDraft.map((d, i) => `<div class="hrow"><label><input type="checkbox" data-hon="${i}" ${d.on ? 'checked' : ''}> <span>${esc(cat[d.id].label)}</span></label><div class="mv"><button type="button" class="iconbtn" data-hup="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Subir">▲</button><button type="button" class="iconbtn" data-hdown="${i}" ${i === homeDraft.length - 1 ? 'disabled' : ''} aria-label="Descer">▼</button></div></div>`).join('');
}
$('#customizeHome').onclick = () => { buildHomeDraft(data.home || DEFAULT_HOME); renderHomeList(); $('#homeDialog').showModal(); };
$('#closeHomeDialog').onclick = () => $('#homeDialog').close();
$('#homeList').addEventListener('click', e => {
  const up = e.target.closest('[data-hup]'), dn = e.target.closest('[data-hdown]');
  const i = up ? Number(up.dataset.hup) : dn ? Number(dn.dataset.hdown) : -1;
  if (i < 0) return;
  const j = up ? i - 1 : i + 1;
  if (j < 0 || j >= homeDraft.length) return;
  [homeDraft[i], homeDraft[j]] = [homeDraft[j], homeDraft[i]];
  renderHomeList();
});
$('#homeList').addEventListener('change', e => { const c = e.target.closest('[data-hon]'); if (c) homeDraft[Number(c.dataset.hon)].on = c.checked; });
$('#resetHome').onclick = () => { buildHomeDraft(DEFAULT_HOME); renderHomeList(); };
$('#saveHome').onclick = () => {
  data.home = homeDraft.filter(d => d.on).map(d => d.id);
  if (save()) { $('#homeDialog').close(); renderHome(); toast('Tela inicial atualizada.'); }
};

function itemHTML(x) {
  const SIGN = { income: '+', expense: '−', investment: '↗', withdraw: '↙', prepay: '⇢' };
  const COLOR = { income: 'green', expense: 'red', investment: 'blue', withdraw: 'green', prepay: 'blue' };
  const act = `<div class="actions"><button data-edit="${esc(x.id)}" aria-label="Editar">✎</button><button data-delete="${esc(x.id)}" aria-label="Excluir">×</button></div>`;
  const amt = `<span class="amount ${COLOR[x.type]}">${SIGN[x.type]} ${money(x.amount)}</span>`;
  if (x.type === 'prepay') {
    const card = data.cards.find(c => c.id === x.cardId);
    const ym = card ? prepayTarget(x, card) : '';
    return `<div class="item"><div><strong>${esc(x.description)}</strong><small>${fmtDate(x.date)} · 💳 ${card ? esc(card.name) : 'cartão'}${ym ? ' · abate a fatura de ' + ymLabel(ym) : ''}</small></div>${amt}${act}</div>`;
  }
  if (x.type === 'investment' || x.type === 'withdraw') {
    return `<div class="item"><div><strong>${esc(x.description)}</strong><small>${esc(x.category || 'Sem destino')} · ${fmtDate(x.date)} · ${x.type === 'withdraw' ? 'Retirada' : 'Aporte'}</small></div>${amt}${act}</div>`;
  }
  const kind = x.kind === 'fixed' ? 'Fixo' : x.kind === 'variable' ? 'Variável' : '';
  const cardTxt = x._card ? ` · <span class="badge">💳 ${esc(x._card)} · fatura ${ymLabel(x._inv)}</span> compra em ${fmtDate(x._purchase)}` : '';
  const parc = x._n > 1 ? ` · <span class="badge">parcela ${x._k + 1}/${x._n}</span> compra ${money(x._total)}` : '';
  return `<div class="item"><div><strong>${esc(x.description)}</strong><small>${esc(x.category || 'Sem categoria')} · ${x._card ? 'vence ' : ''}${fmtDate(x.date)}${kind ? ' · ' + kind : ''}${x.payment ? ' · ' + esc(x.payment) : ''}${parc}${cardTxt}</small></div>${amt}${act}</div>`;
}
function renderEntries() {
  const t = $('#filterType').value, k = $('#filterKind').value;
  const xs = ordinary().filter(x => t === 'all' || x.type === t).filter(x => k === 'all' || x.kind === k).sort((a, b) => b.date.localeCompare(a.date));
  $('#allEntries').innerHTML = xs.length ? xs.map(itemHTML).join('') : '<div class="empty">Nenhum lançamento encontrado para este mês e filtro.</div>';
}
document.addEventListener('click', e => {
  const ed = e.target.closest('[data-edit]'), del = e.target.closest('[data-delete]');
  if (ed) {
    const x = data.entries.find(a => a.id === ed.dataset.edit);
    if (x) (x.type === 'investment' || x.type === 'withdraw') ? openInvest(x) : openEntry(x);
  }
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
  const t = $('#type').value, exp = t === 'expense', pre = t === 'prepay';
  $('#kindField').hidden = !exp;
  $('#instField').hidden = !exp;
  $('#payField').hidden = !exp;
  $('#descField').hidden = pre;
  $('#catField').hidden = pre;
  $('#amountLabel').textContent = pre ? 'Valor antecipado (R$)' : exp ? 'Valor total (R$)' : 'Valor (R$)';
  $('#dateLabel').textContent = pre ? 'Data do pagamento' : exp ? 'Data da compra' : 'Data';
  const credit = exp && $('#payment').value === 'Crédito';
  $('#cardField').hidden = !(credit || pre);
  $('#cardLabel').textContent = pre ? 'Cartão (qual fatura abater)' : 'Cartão de crédito';
  if (pre) {
    fillCardSelect($('#card'), $('#card').value, true);
    prepayPreview($('#card').value, $('#date').value, $('#cardHint'), $('#entryId').value);
  } else if (credit) {
    fillCardSelect($('#card'), $('#card').value, false);
    cardPreview($('#card').value, $('#date').value, $('#cardHint'));
  }
  const n = Number($('#installments').value), v = Number($('#amount').value);
  $('#instHint').textContent = exp && n > 1 && v > 0 ? `${n} × ${money(v / n)} ${credit && $('#card').value ? 'nas faturas seguintes' : 'a partir do mês da compra'}` : '';
}

/* seletor de cartão (formulário manual e comprovante) */
function fillCardSelect(sel, selected, required) {
  sel.dataset.required = required ? '1' : '';
  sel.innerHTML = (required ? '' : '<option value="">Sem cartão (conta no mês da compra)</option>') +
    data.cards.map(c => `<option value="${esc(c.id)}">${esc(c.name)}${c.bank ? ' · ' + esc(c.bank) : ''} (fecha dia ${c.closingDay}, vence dia ${c.dueDay})</option>`).join('') +
    '<option value="__new">＋ Cadastrar novo cartão…</option>';
  const ok = selected && data.cards.some(c => c.id === selected);
  sel.value = ok ? selected : (required && data.cards[0] ? data.cards[0].id : (required ? '__new' : ''));
}
function cardPreview(cardId, dateISO, el) {
  const c = data.cards.find(x => x.id === cardId);
  if (!c) { el.textContent = data.cards.length ? 'Sem cartão escolhido: conta no mês da compra.' : 'Nenhum cartão cadastrado: conta no mês da compra. Escolha “Cadastrar novo cartão”.'; return; }
  if (!dateISO) { el.textContent = ''; return; }
  const ym = firstInvoiceMonth(dateISO, c);
  el.textContent = `Entra na fatura de ${ymLabel(ym)} (vence ${fmtDate(dueDateOf(ym, c))}) e conta nesse mês.`;
}
function prepayPreview(cardId, dateISO, el, excludeId) {
  const c = data.cards.find(x => x.id === cardId);
  if (!c) { el.textContent = data.cards.length ? 'Escolha o cartão.' : 'Nenhum cartão cadastrado. Cadastre em Ajustes → Cartões de crédito.'; return; }
  if (!dateISO) { el.textContent = ''; return; }
  const ym = prepayTarget({ date: dateISO }, c), inv = cardInvoice(c, ym, excludeId);
  el.textContent = `Abate a fatura de ${ymLabel(ym)} (vence ${fmtDate(inv.due)}). Fatura: ${money(inv.total)} · já antecipado: ${money(inv.paid)} · em aberto: ${money(inv.left)}.`;
}
function onCardSelectChange(sel, after) {
  if (sel.value !== '__new') { after(); return; }
  sel.value = sel.dataset.required ? (data.cards[0]?.id || '__new') : '';
  openCardDialog(null, id => { fillCardSelect(sel, id, !!sel.dataset.required); after(); });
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
  fillCardSelect($('#card'), x?.cardId, x?.type === 'prepay');
  syncEntryForm();
  $('#entryDialog').showModal();
}
$('#add').onclick = $('#navAdd').onclick = () => openEntry();
$('#closeDialog').onclick = () => $('#entryDialog').close();

$('#entryForm').onsubmit = e => {
  e.preventDefault();
  const id = $('#entryId').value;
  const old = id ? data.entries.find(a => a.id === id) : null;
  const type = $('#type').value, amount = Number($('#amount').value), date = $('#date').value;
  const pre = type === 'prepay';
  if (pre) {
    const card = data.cards.find(c => c.id === $('#card').value);
    if (!card) { toast('Escolha o cartão da fatura. Cadastre em Ajustes se ainda não existir.', true); return; }
    const ym = prepayTarget({ date }, card), inv = cardInvoice(card, ym, id);
    if (amount > inv.left + 0.004 && !confirm(`Esse valor (${money(amount)}) passa do que está em aberto na fatura de ${ymLabel(ym)} (${money(Math.max(0, inv.left))}). Salvar mesmo assim?`)) return;
  }
  const x = normalizeEntry({
    ...(old || {}),                                   // preserva pagamento, origem etc. ao editar
    id: id || newId(),
    type,
    amount,
    description: pre ? ($('#description').value.trim() || 'Antecipação de fatura') : ($('#description').value.trim() || 'Sem descrição'),
    category: pre ? '' : $('#category').value.trim(),
    kind: type === 'expense' ? $('#kind').value : 'none',
    date,
    payment: type === 'expense' ? $('#payment').value : '',
    cardId: pre || (type === 'expense' && $('#payment').value === 'Crédito') ? $('#card').value : '',
    installments: type === 'expense' ? Number($('#installments').value) : 1
  });
  if (!x) { toast('Confira valor e data.', true); return; }
  const i = data.entries.findIndex(a => a.id === x.id);
  const before = data.entries.slice();
  if (i >= 0) data.entries[i] = x; else data.entries.push(x);
  if (save()) { $('#entryDialog').close(); refresh(); toast(pre ? `Antecipação registrada (${monthLabel(date.slice(0, 7))}).` : 'Lançamento salvo.'); }
  else data.entries = before;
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
const CHART_COLORS = ['#ffd60a', '#65c18c', '#8bbcff', '#f07178', '#bd9cf7', '#f4a261', '#55c2b8', '#e6a4c4', '#aab5c2'];
function groupBy(list, keyFn) {
  const groups = {};
  list.forEach(x => { const k = String(keyFn(x) || 'Sem categoria').trim(); (groups[k.toLowerCase()] ||= { label: k, v: 0 }).v += x.amount; });
  return Object.values(groups).map(g => [g.label, round2(g.v)]).sort((a, b) => b[1] - a[1]);
}
function sizeCanvas(canvas) {
  const rect = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1, ctx = canvas.getContext('2d');
  canvas.width = rect.width * dpr; canvas.height = rect.height * dpr;
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, rect.width, rect.height);
  return { ctx, w: rect.width, h: rect.height };
}
function legendHTML(selected) {
  return selected.map((v, i) => `<span><i class="swatch" style="background:${CHART_COLORS[i % CHART_COLORS.length]}"></i>${esc(v[0])}: <b>${money(v[1])}</b></span>`).join('');
}
function renderDonut(canvas, legendEl, sumEl, emptyEl, selected, emptyMsg) {
  const total = selected.reduce((a, x) => a + x[1], 0);
  sumEl.textContent = money(total);
  const { ctx, w, h } = sizeCanvas(canvas);
  const nonzero = selected.filter(x => x[1] > 0);
  emptyEl.textContent = nonzero.length ? '' : emptyMsg;
  if (nonzero.length) {
    const cx = w / 2, cy = h / 2, r = Math.min(w * .31, h * .42), inner = r * .57;
    let start = -Math.PI / 2;
    nonzero.forEach((v, i) => {
      const a = v[1] / total * Math.PI * 2;
      ctx.beginPath(); ctx.arc(cx, cy, r, start, start + a); ctx.arc(cx, cy, inner, start + a, start, true); ctx.closePath();
      ctx.fillStyle = CHART_COLORS[i % CHART_COLORS.length]; ctx.fill();
      start += a;
    });
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--text');
    ctx.textAlign = 'center'; ctx.font = '600 15px system-ui';
    ctx.fillText(money(total), cx, cy + 5);
  }
  legendEl.innerHTML = legendHTML(selected);
}
function drawChart() {
  const mode = $('#chartMode').value, xs = entries();
  let selected = [], title = '';
  const exps = xs.filter(x => x.type === 'expense');
  if (mode === 'expense-kind') {
    title = 'Despesas: fixas x variáveis';
    selected = [['Fixas', exps.filter(x => x.kind === 'fixed').reduce((a, x) => a + x.amount, 0)], ['Variáveis', exps.filter(x => x.kind !== 'fixed').reduce((a, x) => a + x.amount, 0)]];
  } else if (mode === 'expense-item') { title = 'Despesas por conta'; selected = groupBy(exps, x => x.description); }
  else if (mode === 'expense-cat') { title = 'Despesas por categoria'; selected = groupBy(exps, x => x.category || 'Sem categoria'); }
  else if (mode === 'income') { title = 'Entradas por origem'; selected = groupBy(xs.filter(x => x.type === 'income'), x => x.category || x.description); }
  else if (mode === 'budget') {
    title = 'Meta de gastos';
    const p = plan(), spent = sum('expense');
    selected = [['Gasto realizado', spent], ['Meta restante', Math.max(0, p.goal - spent)]];
  }
  $('#chartTitle').textContent = title;
  renderDonut($('#chart'), $('#legend'), $('#chartSum'), $('#chartEmpty'), selected, 'Ainda não há dados suficientes para este gráfico neste mês.');
}
$('#chartMode').onchange = drawChart;
window.addEventListener('resize', () => { if ($('#charts').classList.contains('active')) drawChart(); if ($('#invest').classList.contains('active')) drawInvestChart(); });

/* ---------- aba de investimentos ---------- */
function drawInvestChart() {
  const mode = $('#iChartMode').value, ym = currentMonth();
  const emptyEl = $('#iChartEmpty');
  if (mode === 'evolution') {
    $('#iChartTitle').textContent = 'Evolução do total investido';
    const months = Array.from({ length: 12 }, (_, i) => addMonths(ym, i - 11));
    const vals = months.map(m => investTotalUntil(m));
    $('#iChartSum').textContent = money(vals[vals.length - 1]);
    const { ctx, w, h } = sizeCanvas($('#ichart'));
    const max = Math.max(...vals, 0);
    emptyEl.textContent = max > 0 ? '' : 'Ainda não há investimentos para mostrar.';
    if (max > 0) {
      const padL = 8, padB = 24, padT = 16, bw = (w - padL * 2) / 12;
      ctx.textAlign = 'center'; ctx.font = '11px system-ui';
      vals.forEach((v, i) => {
        const bh = Math.max(0, v) / max * (h - padB - padT), x = padL + i * bw + bw * .15;
        ctx.fillStyle = i === 11 ? '#ffd60a' : '#8bbcff';
        ctx.fillRect(x, h - padB - bh, bw * .7, bh);
        ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--muted');
        ctx.fillText(MONTH_ABBR[Number(months[i].slice(5, 7)) - 1], x + bw * .35, h - 8);
      });
    }
    $('#ilegend').innerHTML = months.map((m, i) => `<span>${monthLabel(m)}: <b>${money(vals[i])}</b></span>`).reverse().join('');
    return;
  }
  let selected = [];
  if (mode === 'month-dest') {
    $('#iChartTitle').textContent = 'Aportes do mês por destino';
    selected = groupBy(entries().filter(x => x.type === 'investment'), x => x.category || x.description || 'Sem destino');
  } else {
    $('#iChartTitle').textContent = 'Total acumulado por destino';
    const g = {};
    if (data.invest.opening > 0) g['saldo inicial'] = { label: 'Saldo inicial', v: data.invest.opening };
    data.entries.forEach(e => {
      if ((e.type !== 'investment' && e.type !== 'withdraw') || e.date.slice(0, 7) > ym) return;
      const k = (e.category || 'Sem destino').trim();
      (g[k.toLowerCase()] ||= { label: k, v: 0 }).v += e.type === 'investment' ? e.amount : -e.amount;
    });
    selected = Object.values(g).map(x => [x.label, round2(x.v)]).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]);
  }
  renderDonut($('#ichart'), $('#ilegend'), $('#iChartSum'), emptyEl, selected, 'Ainda não há dados suficientes para este gráfico.');
}
function renderInvest() {
  const ym = currentMonth();
  $('#iIn').textContent = money(sum('investment'));
  $('#iOut').textContent = money(sum('withdraw'));
  $('#iTotalLabel').textContent = 'Total investido (acumulado até ' + monthLabel(ym) + ')';
  $('#iTotal').textContent = money(investTotalUntil(ym));
  if (document.activeElement !== $('#iOpening')) $('#iOpening').value = data.invest.opening || '';
  const xs = entries().filter(x => x.type === 'investment' || x.type === 'withdraw').sort((a, b) => b.date.localeCompare(a.date));
  $('#investList').innerHTML = xs.length ? xs.map(itemHTML).join('') : '<div class="empty">Nenhuma movimentação neste mês. Use “Aporte” ou “Retirada”.</div>';
  drawInvestChart();
}
$('#iChartMode').onchange = drawInvestChart;
$('#saveOpening').onclick = () => {
  const prev = data.invest.opening;
  data.invest.opening = Math.max(0, round2(Number($('#iOpening').value) || 0));
  if (save()) { refresh(); toast('Saldo inicial salvo.'); } else data.invest.opening = prev;
};
function defaultInvestDate() { return todayISO().slice(0, 7) === currentMonth() ? todayISO() : currentMonth() + '-01'; }
function syncInvestForm() {
  const wd = $('#iKind').value === 'withdraw';
  $('#iHint').textContent = wd ? 'A retirada diminui o total investido e volta como dinheiro no saldo do mês.' : 'O aporte sai do saldo do mês e vai para o total investido.';
}
$('#iKind').addEventListener('change', syncInvestForm);
function openInvest(x, kind) {
  $('#investForm').reset();
  $('#investId').value = x?.id || '';
  $('#iKind').value = x?.type || kind || 'investment';
  $('#investDialogTitle').textContent = (x ? 'Editar ' : 'Novo ') + ($('#iKind').value === 'withdraw' ? 'retirada' : 'aporte');
  $('#iAmount').value = x?.amount ?? '';
  $('#iDate').value = x?.date || defaultInvestDate();
  $('#iDest').value = x?.category || '';
  $('#iDesc').value = x && x.description !== DEFAULT_DESC[x.type] ? x.description : '';
  syncInvestForm();
  $('#investDialog').showModal();
}
$('#addInvest').onclick = () => openInvest(null, 'investment');
$('#addWithdraw').onclick = () => openInvest(null, 'withdraw');
$('#closeInvestDialog').onclick = () => $('#investDialog').close();
$('#investForm').onsubmit = e => {
  e.preventDefault();
  const id = $('#investId').value, old = id ? data.entries.find(a => a.id === id) : null;
  const type = $('#iKind').value, amount = Number($('#iAmount').value), date = $('#iDate').value;
  if (type === 'withdraw') {
    const total = investTotalUntil(date.slice(0, 7), id);
    if (amount > total + 0.004 && !confirm(`A retirada (${money(amount)}) é maior que o total investido até ${monthLabel(date.slice(0, 7))} (${money(total)}). Salvar mesmo assim?`)) return;
  }
  const x = normalizeEntry({ ...(old || {}), id: id || newId(), type, amount, date, category: $('#iDest').value.trim(), description: $('#iDesc').value.trim() || DEFAULT_DESC[type], kind: 'none' });
  if (!x) { toast('Confira valor e data.', true); return; }
  const before = data.entries.slice(), i = data.entries.findIndex(a => a.id === x.id);
  if (i >= 0) data.entries[i] = x; else data.entries.push(x);
  if (save()) { $('#investDialog').close(); refresh(); toast(`${type === 'withdraw' ? 'Retirada' : 'Aporte'} salvo (${monthLabel(date.slice(0, 7))}).`); }
  else data.entries = before;
};

/* ---------- mês / tema ---------- */
function refresh() {
  $('#monthLabel').textContent = monthLabel(currentMonth());
  renderHome(); renderEntries(); renderPlan();
  if ($('#charts').classList.contains('active')) drawChart();
  if ($('#invest').classList.contains('active')) renderInvest();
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
  $('#cardLimit').value = card?.limit || '';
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
  const card = { id: id || newId(), name, bank: $('#cardBank').value.trim(), closingDay: cl, dueDay: du, limit: Math.max(0, round2(Number($('#cardLimit').value) || 0)) };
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
    `<div class="item"><div><strong>💳 ${esc(c.name)}</strong><small>${c.bank ? esc(c.bank) + ' · ' : ''}fecha dia ${c.closingDay} · vence dia ${c.dueDay}${c.limit > 0 ? ' · limite ' + money(c.limit) : ''}</small></div><span></span><div class="actions"><button data-editcard="${esc(c.id)}" aria-label="Editar cartão">✎</button><button data-delcard="${esc(c.id)}" aria-label="Excluir cartão">×</button></div></div>`).join('')
    : '<div class="empty">Nenhum cartão cadastrado.</div>';
}
document.addEventListener('click', e => {
  const ed = e.target.closest('[data-editcard]'), del = e.target.closest('[data-delcard]');
  if (ed) { const c = data.cards.find(x => x.id === ed.dataset.editcard); if (c) openCardDialog(c, () => renderCards()); }
  if (del) {
    const c = data.cards.find(x => x.id === del.dataset.delcard);
    if (!c) return;
    const used = data.entries.filter(x => x.cardId === c.id && x.type === 'expense').length, pre = data.entries.filter(x => x.cardId === c.id && x.type === 'prepay').length;
    if (!confirm(`Excluir o cartão “${c.name}”?` + (used ? `\n${used} compra(s) ligadas a ele voltam a contar no mês da compra.` : '') + (pre ? `\n${pre} antecipação(ões) de fatura deste cartão também serão excluídas.` : ''))) return;
    const snap = { cards: data.cards, entries: data.entries };
    data.cards = data.cards.filter(x => x.id !== c.id);
    data.entries = data.entries.filter(x => !(x.type === 'prepay' && x.cardId === c.id)).map(x => { if (x.cardId !== c.id) return x; const { cardId, ...rest } = x; return rest; });
    if (data.home) data.home = data.home.filter(id => id !== 'card:' + c.id);
    if (!save()) { data.cards = snap.cards; data.entries = snap.entries; return; }
    refresh(); renderCards(); toast('Cartão excluído.');
  }
});

/* ---------- backup ---------- */
function backupBlob() {
  data.meta.lastBackup = new Date().toISOString();
  save();
  return new Blob([JSON.stringify({ app: DB, version: 3, exportedAt: data.meta.lastBackup, data }, null, 2)], { type: 'application/json' });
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
    data = emptyData(data.theme);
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
