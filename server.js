// 태블릿 스티커 자동 판독 서버. 외부 패키지 없이 Node 18+ 기본 기능만 씀.
// 환경 변수: OPENAI_API_KEY 또는 ANTHROPIC_API_KEY (둘 중 하나 필수), ACCESS_CODE (교사용 비밀번호, 필수), MODEL (선택)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const OPENAI = process.env.OPENAI_API_KEY || '';
const ANTHROPIC = process.env.ANTHROPIC_API_KEY || '';
const KEY = OPENAI || ANTHROPIC;
const CODE = process.env.ACCESS_CODE || '';
const GAS_URL = process.env.APPS_SCRIPT_URL || '';
const GAS_SECRET = process.env.APPS_SCRIPT_SECRET || '';
const CAN_WRITE = !!(GAS_URL && GAS_SECRET && /^https:\/\/script\.google\.com\//.test(GAS_URL));
const EFFORT = process.env.REASONING_EFFORT || 'low';
const MODEL = process.env.MODEL || (OPENAI ? 'gpt-5.6-sol' : 'claude-sonnet-5-5');
const PAGE = fs.readFileSync(path.join(__dirname, 'public', 'index.html'));

const PROMPT = `사진은 중학교 학생용 태블릿의 뒷면입니다. 스티커에 적힌 값을 읽어 아래 형식의 JSON 객체 하나로만 답하세요.
{"name":"홍길동","deviceNo":"123456","deviceNo2":"123456","mgmtNo":"1-2-34-5-6-078-9-0123","unsure":[],"note":""}
(위 값은 형식 예시일 뿐입니다. 사진에 실제로 보이는 값만 쓰세요.)
- name: '학생용 태블릿' 스티커에 크게 적힌 학생 이름(한글).
- deviceNo: '기기 번호' 칸의 숫자 6자리.
- deviceNo2: '학생용 태블릿' 스티커 왼쪽 위 칸의 숫자 6자리. 없으면 "".
- mgmtNo: '경기도교육청의 소중한 자산입니다' 스티커의 '관리번호' 칸 값. 하이픈과 앞자리 0까지 보이는 그대로. IMEI, S/N, MAC, 전화번호와 헷갈리지 마세요.
- unsure: 한 글자라도 확실하지 않은 항목의 키("name","deviceNo","mgmtNo") 목록.
- note: 스티커가 없거나 가려졌거나, 이름이 여러 개이거나, 태블릿 뒷면이 아니면 짧게 한국어로. 문제가 없으면 "".
안 보이거나 읽을 수 없는 값은 ""로 두고 절대 짐작하지 마세요.`;

// IP당 1분에 60장까지
const hits = new Map();
function limited(ip) {
  const now = Date.now(), a = (hits.get(ip) || []).filter(t => now - t < 60000);
  a.push(now); hits.set(ip, a);
  if (hits.size > 5000) hits.clear();
  return a.length > 60;
}
function codeOk(given) {
  if (!CODE) return false;
  const a = crypto.createHash('sha256').update(String(given || '')).digest();
  const b = crypto.createHash('sha256').update(CODE).digest();
  return crypto.timingSafeEqual(a, b);
}
function send(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readBody(req, max) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > max) { reject(new Error('too_large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
function parseJson(text) {
  try { return JSON.parse(text); } catch (e) { }
  const m = String(text).match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch (e) { } }
  return null;
}

async function readSticker(image, type) {
  return OPENAI ? readOpenAI(image, type) : readClaude(image, type);
}
async function call(url, headers, body) {
  const t0 = Date.now();
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body), signal: AbortSignal.timeout(120000) });
  const j = await r.json().catch(() => ({}));
  console.log('api ' + r.status + ' ' + (body.model || '') + ' ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');
  if (!r.ok) { const e = new Error('api'); e.status = r.status; const er = (j && j.error) || {};
    e.detail = [er.type, er.code, String(er.message || '').slice(0, 300)].filter(Boolean).join(' | '); throw e; }
  return j;
}
function finish(text) {
  const o = parseJson(text);
  if (!o) { const e = new Error('parse'); e.status = 502; throw e; }
  return o;
}
// 계정에 따라 쓸 수 없는 모델이 있어서, 거부되면 다음 모델로 넘어감. 한 번 통한 모델은 기억해 둠.
const FALLBACK = [MODEL, 'gpt-5.6-sol', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-6.2-sol', 'gpt-5.5'].filter((m, i, a) => a.indexOf(m) === i);
let good = '';
async function readOpenAI(image, type) {
  const list = good ? [good] : FALLBACK;
  let last;
  for (const m of list) {
    try { const o = await readOpenAIWith(m, image, type); if (good !== m) { good = m; console.log('using model ' + m); } return o; }
    catch (e) { last = e; if (![400, 403, 404].includes(e.status) || !/model|access|permission|verif|not.?found|does not exist/i.test(e.detail || '')) throw e;
      console.error('model ' + m + ' refused: ' + e.status + ' ' + e.detail); }
  }
  throw last;
}
// 스티커 글자 읽기는 오래 생각할 필요가 없어서 추론 강도를 낮춤. 모델이 이 옵션을 거절하면 빼고 다시 보냄.
let effortOk = true;
async function readOpenAIWith(model, image, type) {
  if (effortOk && EFFORT !== 'default') {
    try { return await readOpenAIOnce(model, image, type, { reasoning: { effort: EFFORT } }); }
    catch (e) { if (e.status === 400 && /reasoning|effort/i.test(e.detail || '')) { effortOk = false; console.log('reasoning effort not supported, retrying without'); } else throw e; }
  }
  return readOpenAIOnce(model, image, type, {});
}
async function readOpenAIOnce(model, image, type, extra) {
  const j = await call('https://api.openai.com/v1/responses', { authorization: 'Bearer ' + OPENAI }, {
    model, max_output_tokens: 4000, ...extra,
    input: [{ role: 'user', content: [
      { type: 'input_text', text: PROMPT },
      { type: 'input_image', image_url: 'data:' + type + ';base64,' + image, detail: 'high' }
    ] }]
  });
  let text = typeof j.output_text === 'string' ? j.output_text : '';
  if (!text) for (const it of j.output || []) for (const c of it.content || []) if (c.type === 'output_text') text += c.text;
  return finish(text);
}
async function readClaude(image, type) {
  const j = await call('https://api.anthropic.com/v1/messages', { 'x-api-key': ANTHROPIC, 'anthropic-version': '2023-06-01' }, {
    model: MODEL, max_tokens: 400,
    messages: [{ role: 'user', content: [
      { type: 'image', source: { type: 'base64', media_type: type, data: image } },
      { type: 'text', text: PROMPT }
    ] }]
  });
  return finish((j.content || []).filter(b => b.type === 'text').map(b => b.text).join(''));
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache',
        'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
      return res.end(PAGE);
    }
    if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true });
    if (req.method === 'POST' && url.pathname === '/api/check') {
      if (limited(ip)) return send(res, 429, { error: 'rate_limited' });
      const b = parseJson(await readBody(req, 2000)) || {};
      if (!KEY || !CODE) return send(res, 503, { error: 'not_configured' });
      return codeOk(b.code) ? send(res, 200, { ok: true, canWrite: CAN_WRITE }) : send(res, 401, { error: 'bad_code' });
    }
    if (req.method === 'POST' && url.pathname === '/api/sheet') {
      if (!KEY || !CODE) return send(res, 503, { error: 'not_configured' });
      if (!codeOk(req.headers['x-access-code'])) return send(res, 401, { error: 'bad_code' });
      if (limited(ip)) return send(res, 429, { error: 'rate_limited' });
      const b = parseJson(await readBody(req, 4000)) || {};
      const m = String(b.link || '').match(/\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/);
      if (!m) return send(res, 400, { error: 'bad_link' });
      const tab = String(b.tab || '태블릿').slice(0, 100);
      const r = await fetch('https://docs.google.com/spreadsheets/d/' + m[1] + '/gviz/tq?tqx=out:csv&headers=1&sheet=' + encodeURIComponent(tab),
        { redirect: 'follow', signal: AbortSignal.timeout(20000) });
      const ct = r.headers.get('content-type') || '';
      if (!r.ok || ct.includes('text/html')) return send(res, 403, { error: 'not_public' });
      const csv = await r.text();
      if (csv.length > 2000000) return send(res, 413, { error: 'too_large' });
      return send(res, 200, { csv });
    }
    if (req.method === 'POST' && url.pathname === '/api/write') {
      if (!codeOk(req.headers['x-access-code'])) return send(res, 401, { error: 'bad_code' });
      if (!CAN_WRITE) return send(res, 503, { error: 'write_not_configured' });
      if (limited(ip)) return send(res, 429, { error: 'rate_limited' });
      const b = parseJson(await readBody(req, 100000)) || {};
      const m = String(b.link || '').match(/\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/);
      if (!m || !Array.isArray(b.rows) || !b.rows.length) return send(res, 400, { error: 'bad_request' });
      const c = b.cols || {};
      const payload = { secret: GAS_SECRET, sheetId: m[1], tab: String(b.tab || '태블릿').slice(0, 100),
        nameCol: Number(c.name) + 1, mdmCol: Number(c.mdm) + 1, mgtCol: Number(c.mgt) + 1,
        rows: b.rows.slice(0, 60).map(r => ({ row: Number(r.row), name: String(r.name || ''), mdm: String(r.mdm || ''), mgt: String(r.mgt || '') })) };
      const r = await fetch(GAS_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
        redirect: 'follow', signal: AbortSignal.timeout(60000) });
      const j = parseJson(await r.text());
      if (!j) { console.error('write failed: not json', r.status); return send(res, 502, { error: 'write_failed' }); }
      if (j.error) { console.error('write failed', j.error, j.message || ''); return send(res, j.error === 'no_tab' ? 400 : 502, { error: j.error === 'failed' && /permission|권한|access/i.test(j.message || '') ? 'no_permission' : j.error }); }
      return send(res, 200, { results: j.results || [] });
    }
    if (req.method === 'POST' && url.pathname === '/api/read') {
      if (!KEY || !CODE) return send(res, 503, { error: 'not_configured' });
      if (!codeOk(req.headers['x-access-code'])) return send(res, 401, { error: 'bad_code' });
      if (limited(ip)) return send(res, 429, { error: 'rate_limited' });
      const b = parseJson(await readBody(req, 8 * 1024 * 1024)) || {};
      const type = ['image/jpeg', 'image/png', 'image/webp'].includes(b.type) ? b.type : '';
      if (!type || typeof b.image !== 'string' || !b.image) return send(res, 400, { error: 'bad_image' });
      const o = await readSticker(b.image, type);
      return send(res, 200, { result: o });
    }
    send(res, 404, { error: 'not_found' });
  } catch (e) {
    if (e.message === 'too_large') return send(res, 413, { error: 'too_large' });
    const s = e.status === 429 || e.status === 529 ? 503 : e.status === 400 ? 400 : 502;
    console.error('read failed', e.status || '', e.detail || e.message);
    send(res, s, { error: s === 503 ? 'busy' : s === 400 ? 'bad_image' : 'read_failed' });
  }
}).listen(PORT, () => console.log('listening on ' + PORT + (KEY && CODE ? '' : ' (API 키 또는 ACCESS_CODE가 비어 있음)')));
