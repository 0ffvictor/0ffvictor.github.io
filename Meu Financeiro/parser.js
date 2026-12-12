/* Leitor de comprovantes: transforma o texto (de OCR ou de PDF) em campos do lançamento.
   Sem IA e sem internet: só regras. Funciona no navegador e no Node (para testes). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ReceiptParser = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MONTHS = { jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12 };

  const strip = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const pad = n => String(n).padStart(2, '0');
  const localISO = (d = new Date()) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());

  /* ---------- limpeza do texto ---------- */
  function fixNumberToken(t) {
    // O/o lidos no lugar de 0, l/I/| no lugar de 1, dentro de números como 1O,5O ou 12,5O
    if (!/\d/.test(t)) return t;
    return t.replace(/[Oo]/g, '0').replace(/[lI|]/g, '1');
  }
  function cleanText(raw) {
    let t = String(raw || '').replace(/\r/g, '').replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ');
    t = t.replace(/\bR\s?[S5$§]\s?(?=\d)/g, 'R$ ');                 // "RS 10,00", "R5 10,00"
    t = t.replace(/\b[\dOo][\dOolI|.]*[.,]\s?[\dOolI|]{2}\b/g, m => fixNumberToken(m).replace(/\s/g, ''));
    return t;
  }
  function toLines(text) {
    return cleanText(text).split(/\n/).map(s => s.trim()).filter(Boolean);
  }

  /* ---------- valores em dinheiro ---------- */
  const AMOUNT_RE = /(?:R\s?\$\s*)?(-?\d{1,3}(?:\.\d{3})+|-?\d+)[,.](\d{2})(?!\d)/g;
  function findAmounts(line) {
    const out = [];
    let m;
    AMOUNT_RE.lastIndex = 0;
    while ((m = AMOUNT_RE.exec(line))) {
      const intPart = m[1].replace(/\./g, '');
      const v = Number(intPart + '.' + m[2]);
      // descarta o que parece data (12.10) ou código muito longo
      if (!isFinite(v) || v <= 0 || v > 9999999) continue;
      const before = line.slice(Math.max(0, m.index - 1), m.index);
      if (/[\d]/.test(before)) continue;
      out.push({ value: Math.round(v * 100) / 100, index: m.index, hasRS: /R\s?\$/.test(m[0]), text: m[0] });
    }
    return out;
  }

  /* ---------- tipo do documento ---------- */
  function detectDoc(t) {
    const s = strip(t);
    const strongCupom = /cupom fiscal|nfc-?e|danfe|chave de acesso|qtd\.? total de itens|consumidor|documento auxiliar/.test(s);
    if (strongCupom) return 'cupom';
    if (/\bpix\b/.test(s)) return 'pix';
    if (/boleto|linha digitavel|codigo de barras|beneficiario|cedente/.test(s) && !/\bted\b/.test(s)) return 'boleto';
    if (/transferencia|\bted\b|\bdoc\b|transf\./.test(s) && !/cartao/.test(s)) return 'transferencia';
    if (/autoriza|comprovante de venda|via cliente|\bnsu\b|bandeira|mastercard|visa|\belo\b|cartao|credito|debito|maquin/.test(s)) return 'cartao';
    if (/cnpj|\bcnpj\b|total/.test(s)) return 'cupom';
    return 'desconhecido';
  }

  /* ---------- pontuação do valor ---------- */
  // [regex, pontos]; aplicadas ao rótulo (texto da linha sem o número, sem acento)
  const POS = {
    pix:   [[/valor (do )?pix|valor (da )?transferencia|valor pago|valor enviado|valor recebido|valor total|valor/, 100]],
    transferencia: [[/valor (da )?transferencia|valor (do )?(ted|doc)|valor pago|valor enviado|valor total|valor/, 100]],
    boleto: [[/valor (total )?(pago|cobrado|a pagar)|total (pago|a pagar)|valor total/, 100],
             [/valor (do )?(documento|titulo|nominal)|valor/, 60]],
    cartao: [[/valor (total|da compra|da venda|autorizado|pago)|total (pago|da compra)|valor|total/, 100]],
    cupom: [[/valor total|total geral|total a pagar|valor a pagar|total r\$|total da compra|^total\b|\btotal\b/, 100],
            [/valor pago|total pago|forma (de )?pagamento|cartao|credito|debito|pix|dinheiro/, 45]]
  };
  const NEG = /troco|desconto|desc\.|tribut|imposto|icms|pis|cofins|saldo|limite|tarifa|juros|multa|encargo|iof|acrescimo|unit|qtd|quantidade|pontos|cashback|taxa|recebido em dinheiro|dinheiro recebido|fcp|aprox|lei \d|cpf|cnpj|nsu|autoriza|protocolo|agencia|conta|documento n|codigo|chave|serie|numero/;
  const SUBTOTAL = /sub-?total/;

  function labelFor(lines, i, amountIdx) {
    const line = lines[i];
    let left = strip(line.slice(0, amountIdx)).replace(/r\s?\$/g, ' ').replace(/[^a-z\s.\/()-]/g, ' ').replace(/\s+/g, ' ').trim();
    let lab = left;
    // número sozinho na linha: o rótulo está na linha de cima
    if (lab.replace(/[^a-z]/g, '').length < 3 && i > 0) {
      lab = strip(lines[i - 1]).replace(/[^a-z\s.\/()-]/g, ' ').replace(/\s+/g, ' ').trim() + ' ' + lab;
    }
    // rótulo à direita ("R$ 10,00 Valor")
    const right = strip(line.slice(amountIdx)).replace(/r\s?\$/g, ' ').replace(/[^a-z\s]/g, ' ').trim();
    if (lab.replace(/[^a-z]/g, '').length < 3 && right.length > 2) lab = right;
    return lab;
  }

  function pickAmount(lines, doc) {
    const rules = POS[doc] || POS.cupom;
    const cands = [];
    const total = lines.length;
    lines.forEach((line, i) => {
      findAmounts(line).forEach(a => {
        const lab = labelFor(lines, i, a.index);
        let score = 10, via = '';
        for (const [re, pts] of rules) if (re.test(lab)) { score = Math.max(score, pts); via = lab; }
        if (a.hasRS) score += 8;
        if (SUBTOTAL.test(lab)) score -= 35;
        if (NEG.test(lab)) score -= 70;
        // parcelas "3x de R$ 50,00": não é o total
        if (/\b\d{1,2}\s*x\b/i.test(line) && /\bde\b|r\$/i.test(line) && !/total/.test(lab)) score -= 40;
        if (doc === 'cupom' || doc === 'cartao') score += Math.round((i / total) * 6);   // totais ficam no fim
        cands.push({ value: a.value, score, line, via: via || lab, i });
      });
    });
    if (!cands.length) return { amount: '', candidates: [], strong: false, line: '' };
    cands.sort((a, b) => b.score - a.score || b.i - a.i);
    const best = cands[0];
    // fallback sem rótulo: maior valor "razoável" do terço final
    let chosen = best, strong = best.score >= 90;
    if (!strong) {
      const tail = cands.filter(c => c.score > -20 && c.i >= Math.floor(total * 0.35));
      const pool = tail.length ? tail : cands.filter(c => c.score > -20);
      if (pool.length) chosen = pool.slice().sort((a, b) => b.value - a.value)[0];
    }
    const seen = new Set(), top = [];
    [chosen, ...cands].forEach(c => {
      if (c.score > -30 && !seen.has(c.value) && top.length < 4) { seen.add(c.value); top.push(c.value); }
    });
    return { amount: chosen.value, candidates: top, strong, line: chosen.line };
  }

  /* ---------- datas ---------- */
  function validDate(d, m, y) {
    if (y < 100) y += 2000;
    if (m < 1 || m > 12 || d < 1 || d > 31 || y < 2000) return null;
    const dt = new Date(y, m - 1, d);
    if (dt.getMonth() !== m - 1) return null;
    const lim = new Date(); lim.setFullYear(lim.getFullYear() + 1);
    if (dt > lim) return null;
    return y + '-' + pad(m) + '-' + pad(d);
  }
  function datesIn(line) {
    const found = [];
    const s = strip(line);
    let m;
    const r1 = /(?<!\d)(\d{1,2})\s?[\/.\-]\s?(\d{1,2})\s?[\/.\-]\s?(\d{4}|\d{2})(?!\d)/g;
    while ((m = r1.exec(s))) { const d = validDate(+m[1], +m[2], +m[3]); if (d) found.push(d); }
    const r2 = /(?<!\d)(\d{1,2})\s+(?:de\s+)?(jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)[a-z]*\.?\s+(?:de\s+)?(\d{4})/g;
    while ((m = r2.exec(s))) { const d = validDate(+m[1], MONTHS[m[2]], +m[3]); if (d) found.push(d); }
    const r3 = /(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g;
    while ((m = r3.exec(s))) { const d = validDate(+m[3], +m[2], +m[1]); if (d) found.push(d); }
    return found;
  }
  function pickDate(lines) {
    let best = null;
    lines.forEach((line, i) => {
      const ds = datesIn(line);
      if (!ds.length) return;
      const s = strip(line) + ' ' + strip(lines[i - 1] || '');
      let score = 20;
      if (/pagamento|transferencia|realizad|efetivad|compra|emissao|data|hora|em\b/.test(s)) score += 30;
      if (/pagamento|realizad|efetivad|data da transf|debitad|autorizad/.test(s)) score += 20;
      if (/vencimento|venc\.|validade|vence|competencia|nascimento/.test(s)) score -= 60;
      if (!best || score > best.score) best = { score, date: ds[0] };
    });
    return best ? { date: best.date, found: true } : { date: localISO(), found: false };
  }

  /* ---------- parcelas ---------- */
  function pickInstallments(lines, doc, amount) {
    if (doc !== 'cartao' && doc !== 'cupom') return { count: 1, value: '' };
    let count = 1, value = '';
    for (const line of lines) {
      const s = strip(line);
      let m = s.match(/parcelad[oa]\s*(?:em)?\s*(\d{1,2})\b/) ||
              s.match(/\b(\d{1,2})\s*(?:x|vezes)\s*(?:de\s*)?r?\$?\s*\d/) ||
              s.match(/(?:parc(?:elas?|\.)?|em)\s*(\d{1,2})\s*x\b/) ||
              s.match(/\b(\d{1,2})\s*parcelas?\b/);
      if (m && /parc|vezes|sem juros|credito|\d\s*x\s*(de\s*)?r\$/.test(s)) {
        const n = Number(m[1]);
        if (n >= 2 && n <= 24) {
          count = n;
          const am = findAmounts(line).map(a => a.value);
          if (am.length && /\bx\b|vezes/.test(s)) value = am[0];
          break;
        }
      }
    }
    if (count > 1 && !value && amount) value = Math.round((amount / count) * 100) / 100;
    return { count, value };
  }

  /* ---------- nomes ---------- */
  const LEGAL = /\b(ltda|s\/?a|eireli|mei|me|epp|comercio|supermercado|mercado|atacado|atacadista|drogaria|farmacia|padaria|restaurante|posto|loja|distribuidora|industria|servicos)\b/;
  const NOISE = /cnpj|cpf|cupom|nota fiscal|nfc|danfe|comprovante|telefone|fone|tel\b|http|www|inscri|ie\b|im\b|endereco|rua |av\.|avenida|rodovia|cep|bairro|consumidor|via cliente|via estabelecimento|extrato|documento auxiliar|\d{5,}/;

  function titleCase(s) {
    const letters = s.replace(/[^A-Za-zÀ-ú]/g, '');
    if (!letters) return s;
    const upper = letters.replace(/[^A-ZÀ-Ú]/g, '').length / letters.length;
    if (upper < 0.7) return s;
    return s.toLowerCase().replace(/(^|[\s\-\/.])([a-zà-ú])/g, (m, a, b) => a + b.toUpperCase())
      .replace(/\b(Da|De|Do|Das|Dos|E)\b/g, x => x.toLowerCase()).replace(/\b(Ltda|Me|Epp|Sa|S\/a|Eireli|Mei)\b/g, x => x.toUpperCase());
  }
  function afterLabel(lines, labelRe) {
    for (let i = 0; i < lines.length; i++) {
      const s = strip(lines[i]);
      const m = s.match(labelRe);
      if (!m) continue;
      // valor na mesma linha: "Para: NOME"
      const rest = lines[i].slice(lines[i].toLowerCase().length ? Math.min(lines[i].length, m.index + m[0].length) : 0).replace(/^[\s:\-–]+/, '').trim();
      if (rest.replace(/[^A-Za-zÀ-ú]/g, '').length >= 3 && !/^\d/.test(rest)) return rest;
      for (let j = i + 1; j <= i + 2 && j < lines.length; j++) {
        const cand = lines[j].replace(/^[\s:\-–]+/, '').trim();
        const cs = strip(cand);
        if (cand.replace(/[^A-Za-zÀ-ú]/g, '').length < 3) continue;
        if (/^nome( d[oae] \w+)?:?$/.test(cs)) continue;
        if (/^(nome|cpf|cnpj|instituicao|banco|agencia|conta|chave|tipo|valor|data)\b/.test(cs) && j === i + 1 && !/^nome/.test(cs)) continue;
        return cand.replace(/^nome[:\s]+/i, '');
      }
    }
    return '';
  }
  function pickMerchant(lines, doc, text) {
    const s = strip(text);
    const income = /voce recebeu|pix recebido|transferencia recebida|recebido de/.test(s);
    let name = '', prefix = '';
    if (doc === 'pix' || doc === 'transferencia') {
      name = income ? afterLabel(lines, /\b(de|origem|pagador|remetente|quem pagou|nome de quem pagou)\b/)
                    : afterLabel(lines, /\b(para|destino|favorecido|recebedor|quem recebeu|nome do recebedor|nome do favorecido)\b/);
      prefix = (income ? (doc === 'pix' ? 'Pix de ' : 'Transferência de ') : (doc === 'pix' ? 'Pix para ' : 'Transferência para '));
    } else if (doc === 'boleto') {
      name = afterLabel(lines, /\b(beneficiario|cedente|razao social|favorecido|nome fantasia)\b/);
      prefix = 'Boleto: ';
    } else {
      let idx = lines.findIndex(l => /cnpj/i.test(l));
      if (idx > 0) {
        for (let j = idx - 1; j >= 0 && j >= idx - 3; j--) {
          if (!NOISE.test(strip(lines[j])) && /[A-Za-z]{3}/.test(lines[j])) { name = lines[j]; break; }
        }
      }
      if (!name) name = lines.slice(0, 10).find(l => LEGAL.test(strip(l)) && !NOISE.test(strip(l))) || '';
      if (!name) name = lines.slice(0, 8).find(l => l.replace(/[^A-Za-zÀ-ú]/g, '').length >= 4 && !NOISE.test(strip(l))) || '';
    }
    name = name.replace(/\s+/g, ' ').replace(/[|_\[\]{}<>]/g, '').trim();
    if (!name) return { merchant: '', description: doc === 'pix' ? 'Pix' : doc === 'boleto' ? 'Boleto' : doc === 'transferencia' ? 'Transferência' : 'Compra por comprovante' };
    name = titleCase(name).slice(0, 52);
    return { merchant: name, description: (prefix + name).slice(0, 70) };
  }

  /* ---------- forma de pagamento / categoria ---------- */
  function pickPayment(text, doc) {
    const s = strip(text);
    if (doc === 'pix') return 'Pix';
    if (doc === 'boleto') return 'Boleto';
    if (doc === 'transferencia') return /\bted\b/.test(s) ? 'TED' : /\bdoc\b/.test(s) ? 'DOC' : 'Transferência';
    if (/\bcredito\b|cartao de credito|\bcredit/.test(s)) return 'Crédito';
    if (/\bdebito\b|cartao de debito|\bdebit/.test(s)) return 'Débito';
    if (/\bpix\b/.test(s)) return 'Pix';
    if (/dinheiro|especie/.test(s)) return 'Dinheiro';
    return '';
  }
  const CATS = [
    ['Mercado', /supermerc|mercad|atacad|hortifruti|acougue|assai|carrefour|extra\b|sacolao|emporio|padaria/],
    ['Alimentação', /restaurante|lanchonete|pizzaria|ifood|burger|cafe|bar\b|sorvet/],
    ['Saúde', /farmaci|drogaria|droga|clinica|laborat|hospital|medic|odonto/],
    ['Transporte', /posto|combust|gasolina|uber|\b99\b|estacion|pedagio|metro|onibus/],
    ['Moradia', /aluguel|condomin|energ|enel|cemig|copel|light\b|agua|sabesp|copasa|gas\b|internet|iptu/],
    ['Contas', /vivo|claro|\btim\b|oi\b|telefon|seguro|plano|mensalidade|fatura/],
    ['Educação', /escola|faculdade|curso|colegio|universidade|livraria/]
  ];
  function suggestCategory(text, doc, merchant) {
    const s = strip(merchant + ' ' + text.slice(0, 600));
    for (const [c, re] of CATS) if (re.test(s)) return c;
    if (doc === 'boleto') return 'Contas';
    if (doc === 'pix' || doc === 'transferencia') return 'Transferências';
    return 'Compras';
  }

  /* ---------- principal ---------- */
  function parseReceipt(rawText) {
    const lines = toLines(rawText);
    const text = lines.join('\n');
    const doc = detectDoc(text);
    const amt = pickAmount(lines, doc);
    const dt = pickDate(lines);
    const inst = pickInstallments(lines, doc, amt.amount);
    const who = pickMerchant(lines, doc, text);
    const payment = pickPayment(text, doc);
    const s = strip(text);
    const type = /voce recebeu|pix recebido|transferencia recebida|recebido de/.test(s) ? 'income' : 'expense';
    const category = suggestCategory(text, doc, who.merchant);
    const kind = (category === 'Moradia' || category === 'Contas') ? 'fixed' : 'variable';
    let confidence = 0;
    if (amt.amount !== '') confidence += amt.strong ? 55 : 20;
    if (dt.found) confidence += 20;
    if (who.merchant) confidence += 15;
    if (doc !== 'desconhecido') confidence += 10;
    return {
      doc, type, amount: amt.amount, candidates: amt.candidates, amountLine: amt.line, amountStrong: amt.strong,
      date: dt.date, dateFound: dt.found,
      description: who.description, merchant: who.merchant,
      payment, installments: inst.count, installmentValue: inst.value,
      category, kind, confidence
    };
  }

  const DOC_LABEL = { pix: 'Pix', boleto: 'Boleto', transferencia: 'Transferência', cartao: 'Comprovante de cartão', cupom: 'Cupom / nota fiscal', desconhecido: 'Não identificado' };

  return { parseReceipt, findAmounts, detectDoc, cleanText, localISO, DOC_LABEL };
});
