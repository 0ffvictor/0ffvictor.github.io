/* Leitura de comprovantes no próprio aparelho: imagem (foto/print) ou PDF.
   - PDF com texto: lê o texto direto (sem OCR, 100% exato).
   - Imagem: tratamento (tons de cinza, contraste, inversão de modo escuro) + Tesseract local.
   - Se a 1ª leitura não achar o valor com segurança, tenta de novo com a imagem binarizada.
   Todos os arquivos (Tesseract, idioma português, pdf.js) ficam na pasta vendor/ do app. */
(function () {
  'use strict';

  const abs = p => new URL(p, location.href).href;
  const loaded = {};
  function loadScript(src) {
    if (loaded[src]) return loaded[src];
    loaded[src] = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = abs(src);
      s.onload = res;
      s.onerror = () => { delete loaded[src]; rej(new Error('Não consegui carregar ' + src + '. Abra o app uma vez com internet.')); };
      document.head.appendChild(s);
    });
    return loaded[src];
  }

  /* ---------- Tesseract ---------- */
  let worker = null, workerPromise = null, onProgress = null;
  async function getWorker() {
    if (worker) return worker;
    if (workerPromise) return workerPromise;
    workerPromise = (async () => {
      await loadScript('vendor/tesseract/tesseract.min.js');
      const w = await Tesseract.createWorker('por', 1, {
        workerPath: abs('vendor/tesseract/worker.min.js'),
        corePath: abs('vendor/tesseract/'),
        langPath: abs('vendor/tesseract/lang'),
        workerBlobURL: false,
        logger: m => { if (onProgress) onProgress(m); }
      });
      await w.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1', user_defined_dpi: '300' });
      worker = w;
      return w;
    })().catch(e => { workerPromise = null; throw e; });
    return workerPromise;
  }

  /* ---------- tratamento de imagem ---------- */
  const MAX_LONG = 2400, MIN_WIDTH = 1000;

  function canvasFrom(source, w, h) {
    let scale = 1;
    const long = Math.max(w, h);
    if (long > MAX_LONG) scale = MAX_LONG / long;
    else if (w < MIN_WIDTH) scale = Math.min(2, MIN_WIDTH / w);
    const cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
    const c = document.createElement('canvas');
    c.width = cw; c.height = ch;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cw, ch);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, cw, ch);
    return c;
  }

  // devolve { gray: Uint8ClampedArray, w, h } já com contraste esticado e fundo claro
  function toGray(canvas) {
    const w = canvas.width, h = canvas.height;
    const img = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h);
    const d = img.data, n = w * h, gray = new Uint8ClampedArray(n), hist = new Uint32Array(256);
    let sum = 0;
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const g = (d[p] * 299 + d[p + 1] * 587 + d[p + 2] * 114) / 1000 | 0;
      gray[i] = g; hist[g]++; sum += g;
    }
    // percentis 1% e 99% para esticar o contraste
    const lo = pct(hist, n, 0.01), hi = pct(hist, n, 0.99);
    const range = Math.max(40, hi - lo);
    const dark = (sum / n) < 115;            // modo escuro: texto claro em fundo escuro
    for (let i = 0; i < n; i++) {
      let v = (gray[i] - lo) * 255 / range;
      v = v < 0 ? 0 : v > 255 ? 255 : v;
      gray[i] = dark ? 255 - v : v;
    }
    return { gray, w, h };
  }
  function pct(hist, n, p) {
    let acc = 0; const t = n * p;
    for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= t) return i; }
    return 255;
  }

  function integralOf(gray, w, h) {
    const integral = new Float64Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) {
      let row = 0;
      for (let x = 0; x < w; x++) {
        row += gray[y * w + x];
        integral[(y + 1) * (w + 1) + x + 1] = integral[y * (w + 1) + x + 1] + row;
      }
    }
    return integral;
  }
  function localMean(integral, w, h, x, y, s) {
    const x1 = Math.max(0, x - s), x2 = Math.min(w - 1, x + s), y1 = Math.max(0, y - s), y2 = Math.min(h - 1, y + s);
    const cnt = (x2 - x1 + 1) * (y2 - y1 + 1);
    return (integral[(y2 + 1) * (w + 1) + x2 + 1] - integral[y1 * (w + 1) + x2 + 1] - integral[(y2 + 1) * (w + 1) + x1] + integral[y1 * (w + 1) + x1]) / cnt;
  }

  // tira sombras e brilho irregular: divide cada pixel pela média da vizinhança grande
  function flatten(g) {
    const { gray, w, h } = g, integral = integralOf(gray, w, h), s = Math.max(30, Math.round(w / 8)) >> 1;
    const out = new Uint8ClampedArray(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        out[y * w + x] = Math.min(255, gray[y * w + x] * 225 / (localMean(integral, w, h, x, y, s) + 1));
      }
    }
    return { gray: out, w, h };
  }

  // limiar adaptativo (Bradley): papel térmico com sombras e brilho irregular
  function adaptive(g) {
    const { gray, w, h } = g, integral = integralOf(gray, w, h);
    const s = Math.max(15, Math.round(w / 14)) >> 1, out = new Uint8ClampedArray(w * h), t = 0.13;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        out[y * w + x] = gray[y * w + x] < localMean(integral, w, h, x, y, s) * (1 - t) ? 0 : 255;
      }
    }
    return { gray: out, w, h };
  }

  function grayToCanvas(g) {
    const c = document.createElement('canvas');
    c.width = g.w; c.height = g.h;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(g.w, g.h), d = img.data;
    for (let i = 0, p = 0; i < g.gray.length; i++, p += 4) { d[p] = d[p + 1] = d[p + 2] = g.gray[i]; d[p + 3] = 255; }
    ctx.putImageData(img, 0, 0);
    return c;
  }

  async function bitmapFromFile(file) {
    if (window.createImageBitmap) {
      try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { /* tenta o método antigo */ }
    }
    return await new Promise((res, rej) => {
      const url = URL.createObjectURL(file), im = new Image();
      im.onload = () => { res(im); setTimeout(() => URL.revokeObjectURL(url), 5000); };
      im.onerror = () => rej(new Error('Não consegui abrir essa imagem.'));
      im.src = url;
    });
  }

  /* ---------- PDF ---------- */
  async function getPdfLib() {
    await loadScript('vendor/pdfjs/pdf.min.js');
    pdfjsLib.GlobalWorkerOptions.workerSrc = abs('vendor/pdfjs/pdf.worker.min.js');
    return pdfjsLib;
  }
  async function readPdf(file, status) {
    const lib = await getPdfLib();
    status('Abrindo PDF…');
    const doc = await lib.getDocument({ data: await file.arrayBuffer() }).promise;
    const pages = Math.min(doc.numPages, 3);
    let text = '';
    for (let p = 1; p <= pages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const rows = [];
      content.items.forEach(it => {
        if (!it.str || !it.str.trim()) return;
        const y = it.transform[5], x = it.transform[4];
        let row = rows.find(r => Math.abs(r.y - y) < 3);
        if (!row) { row = { y, items: [] }; rows.push(row); }
        row.items.push({ x, s: it.str });
      });
      rows.sort((a, b) => b.y - a.y);
      text += rows.map(r => r.items.sort((a, b) => a.x - b.x).map(i => i.s).join(' ')).join('\n') + '\n';
    }
    if (text.replace(/\s/g, '').length >= 40) return { text, canvas: null };
    // PDF escaneado (só imagem): desenha a 1ª página e usa OCR
    status('PDF sem texto: lendo como imagem…');
    const page = await doc.getPage(1);
    const vp0 = page.getViewport({ scale: 1 });
    const scale = Math.min(3, 2200 / Math.max(vp0.width, vp0.height));
    const vp = page.getViewport({ scale: Math.max(1.5, scale) });
    const c = document.createElement('canvas');
    c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    return { text: '', canvas: c };
  }

  /* ---------- fluxo principal ---------- */
  async function ocrCanvas(canvas, label, status, psm) {
    const w = await getWorker();
    await w.setParameters({ tessedit_pageseg_mode: String(psm || 6) });
    onProgress = m => {
      if (m.status === 'recognizing text') status(label + ' ' + Math.round((m.progress || 0) * 100) + '%');
    };
    const r = await w.recognize(canvas);
    return r.data.text || '';
  }

  async function read(file, status) {
    status = status || function () {};
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
    let baseCanvas = null, text = '', method = 'ocr';

    if (isPdf) {
      const r = await readPdf(file, status);
      if (r.text) {
        return { parsed: ReceiptParser.parseReceipt(r.text), text: r.text, method: 'pdf' };
      }
      baseCanvas = r.canvas;
    } else {
      status('Preparando imagem…');
      const bmp = await bitmapFromFile(file);
      baseCanvas = canvasFrom(bmp, bmp.width || bmp.naturalWidth, bmp.height || bmp.naturalHeight);
      if (bmp.close) bmp.close();
    }
    const g = toGray(baseCanvas);
    status('Carregando leitor (primeira vez demora um pouco)…');
    // várias tentativas, da mais leve para a mais pesada; para assim que o valor estiver seguro
    const passes = [
      { label: 'Lendo', psm: 6, make: () => g },
      { label: 'Refinando (sombras)', psm: 6, make: () => flatten(g) },
      { label: 'Refinando (contraste)', psm: 4, make: () => adaptive(flatten(g)) }
    ];
    let best = null, done = 0;
    for (const p of passes) {
      const t = await ocrCanvas(grayToCanvas(p.make()), p.label, status, p.psm);
      const parsed = ReceiptParser.parseReceipt(t);
      done++;
      if (!best || parsed.confidence > best.parsed.confidence || (parsed.amountStrong && !best.parsed.amountStrong)) best = { parsed, text: t };
      if (best.parsed.amountStrong && best.parsed.confidence >= 80) break;
    }
    text = best.text;
    const parsed = best.parsed, passCount = done;
    return { parsed, text, method, passes: passCount };
  }

  // baixa tudo o que o OCR precisa para funcionar sem internet
  async function warmup(status) {
    status = status || function () {};
    status('Baixando leitor de comprovantes…');
    await getWorker();
    status('Baixando leitor de PDF…');
    await getPdfLib();
  }

  window.Scanner = { read, warmup };
})();
