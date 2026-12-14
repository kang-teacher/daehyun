/**
 * 파일 읽기 도구. 모든 처리는 브라우저 안에서 한다. (원본 파일은 서버로 보내지 않는다)
 *  - 엑셀/CSV 표 읽기·쓰기 (SheetJS)
 *  - 작품 파일 글 뽑기: PDF(pdf.js), 워드 .docx(mammoth), 파워포인트 .pptx·한글 .hwpx(JSZip), 텍스트
 *  - 스캔 PDF·사진은 이미지로 바꿔 교사가 가린 뒤 보낸다.
 */

const CDN = 'https://cdn.jsdelivr.net/npm';
const LIBS = {
  xlsx: { src: `${CDN}/xlsx@0.18.5/dist/xlsx.full.min.js`, global: 'XLSX' },
  mammoth: { src: `${CDN}/mammoth@1.8.0/mammoth.browser.min.js`, global: 'mammoth' },
  jszip: { src: `${CDN}/jszip@3.10.1/dist/jszip.min.js`, global: 'JSZip' }
};
const PDFJS = `${CDN}/pdfjs-dist@4.10.38/build/pdf.min.mjs`;
const PDFJS_WORKER = `${CDN}/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs`;

const loading = {};
function loadLib(name) {
  const lib = LIBS[name];
  if (window[lib.global]) return Promise.resolve(window[lib.global]);
  loading[name] ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = lib.src;
    s.onload = () => resolve(window[lib.global]);
    s.onerror = () => { loading[name] = null; reject(new Error('파일 처리 도구를 불러오지 못했습니다. 인터넷 연결을 확인해 주세요.')); };
    document.head.appendChild(s);
  });
  return loading[name];
}

let pdfPromise;
async function loadPdf() {
  pdfPromise ||= import(PDFJS).then((m) => { m.GlobalWorkerOptions.workerSrc = PDFJS_WORKER; return m; })
    .catch((e) => { pdfPromise = null; throw new Error('PDF 도구를 불러오지 못했습니다. ' + e.message); });
  return pdfPromise;
}

export const loadXlsx = () => loadLib('xlsx');
export const ext = (name) => (String(name).match(/\.([^.]+)$/)?.[1] || '').toLowerCase();

// ───────── 표 ─────────
export function parseDelimited(text) {
  const delim = text.includes('\t') ? '\t' : ',';
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"' && cell === '') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => String(x).trim()));
}

/** 엑셀·CSV 파일을 읽어 { sheets: [{ name, rows: string[][] }], wb } 로 돌려준다. */
export async function readTableFile(file) {
  const e = ext(file.name);
  if (e === 'csv' || e === 'tsv' || e === 'txt') {
    const buf = await file.arrayBuffer();
    let text = new TextDecoder('utf-8').decode(buf);
    if (text.includes('�')) text = new TextDecoder('euc-kr').decode(buf);
    return { sheets: [{ name: file.name, rows: parseDelimited(text.replace(/^﻿/, '')) }], wb: null };
  }
  const XLSX = await loadXlsx();
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const sheets = wb.SheetNames.filter((n) => !n.startsWith('_saegim')).map((name) => ({
    name,
    rows: XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '', raw: false })
      .map((r) => r.map((x) => String(x ?? '').trim()))
      .filter((r) => r.some(Boolean))
  }));
  return { sheets, wb };
}

/** 새김 작업 파일이면 숨은 시트에서 작업표 전체를 꺼낸다. */
export async function readSaegimData(wb) {
  if (!wb || !wb.Sheets._saegim) return null;
  const XLSX = await loadXlsx();
  const rows = XLSX.utils.sheet_to_json(wb.Sheets._saegim, { header: 1, defval: '' });
  try { return JSON.parse(rows.map((r) => r[0]).join('')); } catch { return null; }
}

/**
 * xlsx 파일로 저장한다.
 * @param {string} filename 확장자 없이
 * @param {Array<{name: string, rows: any[][], widths?: number[]}>} sheets
 * @param {object} [data] 숨은 시트에 넣을 복원용 데이터
 */
export async function writeXlsx(filename, sheets, data) {
  const XLSX = await loadXlsx();
  const wb = XLSX.utils.book_new();
  sheets.forEach((s) => {
    const ws = XLSX.utils.aoa_to_sheet(s.rows);
    if (s.widths) ws['!cols'] = s.widths.map((w) => ({ wch: w }));
    XLSX.utils.book_append_sheet(wb, ws, s.name.slice(0, 31));
  });
  if (data) {
    const json = JSON.stringify(data);
    const chunks = [];
    for (let i = 0; i < json.length; i += 30000) chunks.push([json.slice(i, i + 30000)]);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(chunks), '_saegim');
    wb.Workbook = { Sheets: wb.SheetNames.map((n) => ({ name: n, Hidden: n === '_saegim' ? 1 : 0 })) };
  }
  XLSX.writeFile(wb, filename.replace(/[\\/:*?"<>|]/g, '_') + '.xlsx');
}

// ───────── 작품 파일 ─────────
export const WORK_ACCEPT = '.pdf,.docx,.pptx,.hwpx,.txt,.md,.csv,.xlsx,.jpg,.jpeg,.png,.webp,.gif,.hwp';
const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'webp', 'gif'];

const xmlText = (xml, tag) => {
  const re = new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`, 'g');
  const out = [];
  let m;
  while ((m = re.exec(xml))) out.push(m[1]);
  return out.join(' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
};
const byNumber = (a, b) => Number(a.match(/(\d+)\.xml$/)?.[1] || 0) - Number(b.match(/(\d+)\.xml$/)?.[1] || 0);

async function zipText(file, folderRe, tag, sep) {
  const JSZip = await loadLib('jszip');
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const names = Object.keys(zip.files).filter((n) => folderRe.test(n)).sort(byNumber);
  const parts = [];
  for (const n of names) parts.push(xmlText(await zip.files[n].async('string'), tag));
  return parts.filter((p) => p.trim()).map((p, i) => sep(i) + p.trim()).join('\n');
}

function readAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

async function pdfExtract(file) {
  const pdfjs = await loadPdf();
  const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  const pages = Math.min(doc.numPages, 40);
  const texts = [];
  for (let i = 1; i <= pages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    texts.push(tc.items.map((it) => it.str + (it.hasEOL ? '\n' : '')).join('').trim());
  }
  const total = texts.join('').replace(/\s/g, '').length;
  if (total >= 40 * pages) return { kind: 'text', text: texts.map((t, i) => `[${i + 1}쪽] ${t}`).join('\n\n') };
  // 글자가 거의 없으면 스캔본으로 보고 앞 4쪽을 그림으로 바꾼다.
  const images = [];
  for (let i = 1; i <= Math.min(doc.numPages, 4); i++) {
    const page = await doc.getPage(i);
    const vp0 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: Math.min(2, 1400 / vp0.width) });
    const canvas = document.createElement('canvas');
    canvas.width = vp.width; canvas.height = vp.height;
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
    images.push(canvas.toDataURL('image/jpeg', 0.85));
  }
  return { kind: 'images', images, note: '글자를 읽을 수 없는 PDF라 앞 4쪽을 그림으로 바꿨어요.' };
}

/**
 * 작품 파일에서 글이나 그림을 뽑는다.
 * @returns {Promise<{kind: 'text', text: string} | {kind: 'images', images: string[], note?: string}>}
 */
export async function extractWork(file) {
  const e = ext(file.name);
  if (e === 'hwp') throw new Error('옛 한글(.hwp) 파일은 읽을 수 없어요. 한글에서 PDF나 .hwpx로 저장해 올려 주세요.');
  if (IMAGE_EXT.includes(e)) return { kind: 'images', images: [await readAsDataURL(file)] };
  if (e === 'pdf') return pdfExtract(file);
  if (e === 'docx') {
    const mammoth = await loadLib('mammoth');
    const r = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
    return { kind: 'text', text: r.value.trim() };
  }
  if (e === 'pptx') return { kind: 'text', text: await zipText(file, /^ppt\/slides\/slide\d+\.xml$/, 'a:t', (i) => `[슬라이드 ${i + 1}] `) };
  if (e === 'hwpx') return { kind: 'text', text: await zipText(file, /^Contents\/section\d+\.xml$/, 'hp:t', () => '') };
  if (e === 'xlsx') {
    const { sheets } = await readTableFile(file);
    return { kind: 'text', text: sheets.map((s) => s.rows.map((r) => r.join(' | ')).join('\n')).join('\n\n') };
  }
  if (['txt', 'md', 'csv'].includes(e)) return { kind: 'text', text: (await file.text()).trim() };
  throw new Error(`.${e} 파일은 지원하지 않아요. PDF, 워드, 파워포인트, 한글(.hwpx), 사진 파일을 올려 주세요.`);
}

/** 이미지를 줄여 JPEG base64로 만든다. (서버 전송 크기 제한 때문) */
export function toJpegPayload(src, maxW = 1400, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxW / img.width, 2000 / img.height);
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      resolve({ mediaType: 'image/jpeg', data: c.toDataURL('image/jpeg', quality).split(',')[1] });
    };
    img.onerror = () => reject(new Error('그림을 읽지 못했습니다.'));
    img.src = src;
  });
}

/** 파일 이름으로 학생 줄을 찾는다. (예: 05_홍길동_보고서.pdf, 20305 보고서.pdf) */
export function matchStudent(fileName, rows) {
  const base = String(fileName).replace(/\.[^.]+$/, '');
  const named = rows.filter((r) => r.name && r.name.length >= 2 && base.includes(r.name));
  if (named.length) return named.sort((a, b) => b.name.length - a.name.length)[0];
  const nums = base.match(/\d+/g) || [];
  for (const n of nums) {
    const cands = [Number(n)];
    if (n.length >= 4) cands.push(Number(n.slice(-2)));
    for (const c of cands) {
      const hit = rows.filter((r) => r.no !== '' && Number(r.no) === c);
      if (hit.length === 1) return hit[0];
    }
  }
  return null;
}
