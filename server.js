// took(툭) 개발 서버: 정적 파일 + 제품 API (Node 내장 모듈만 사용)
import { createServer } from 'node:http';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer as createHttpsServer } from 'node:https';
import { readFileSync, existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { readFile, stat } from 'node:fs/promises';
import { join, extname, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allProducts, allDemoProducts, shadesOf, findById, findByBarcode, normalizeBarcode } from './src/lib/repository.js';
import { recommendByColor, recommendByTexture } from './src/lib/recommend.js';
import { normalizeHex } from './src/lib/color.js';
import { BROWSER_LIBS } from './src/lib/browser-libs.js';
import { setRealOnlyGetter } from './src/lib/catalog.js';
import { createBasketStore, normalizeCard, validCard } from './src/lib/basket-store.js';
import { createBoothHandler } from './src/lib/booth.js';

const root = dirname(fileURLToPath(import.meta.url));
// .env (서버 전용 설정). 없으면 기본값
if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));
const PUBLIC = join(root, 'public');
const SHARED_LIB = join(root, 'src/lib'); // 브라우저에서 /lib/color.js 등으로 재사용
const BROWSER_LIB_SET = new Set(BROWSER_LIBS);

// 실데이터만 보기 (2026-11-20): 화면이 'X-Took-Real-Only: 1' 을 보내면 그 요청에서 시연용 제품·호수를 뺀다 (public/js/demo.js).
// 서버 전체로 켜려면 환경변수 TOOK_REAL_ONLY=1. 요청마다 따로 기억해서(AsyncLocalStorage) 동시에 온 요청끼리 섞이지 않는다
const realOnlyScope = new AsyncLocalStorage();
setRealOnlyGetter(() => realOnlyScope.getStore() ?? process.env.TOOK_REAL_ONLY === '1');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
  '.svg': 'image/svg+xml', // 아바타 테스트 그림 (samples/)
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 1e5) throw new Error('요청 본문이 너무 큽니다.');
  }
  return data ? JSON.parse(data) : {};
}

// 카드 담기 (2026-11-23, src/lib/basket-store.js): 휴대폰 담기 화면이 쌓고 거울이 가져간다.
// 거울·휴대폰 화면이 Vercel·앱(정적)에서 열려도 이 서버(Render)로 요청하므로 /api/basket 만 다른 주소의 요청을 허용한다(CORS)
const baskets = createBasketStore({ file: process.env.TOOK_BASKET_FILE ?? join(root, '.baskets.json') });
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Took-Real-Only',
  'Access-Control-Max-Age': '86400',
};
// 담은 제품 ID → 제품 (지금 데이터에 없는 ID 는 빼고, 지어내지 않는다)
const basketView = (b) => ({ card: b.card, updated: b.updated, items: b.items.map((id) => findById(id)).filter(Boolean) });

// 거울에 보내기 (2026-11-23): 휴대폰 담기 화면의 버튼. 거울(키오스크)은 한 대라고 보고 자리 하나만 둔다.
// mode 'tap' = 20초 안에 휴대폰을 거울 리더기에 대면(휴대폰 번호는 댈 때마다 바뀌어 알 수 없으므로 '방금 누른 카드'로 본다) 그 카드를 띄운다
// mode 'now' = 찍지 않고 거울에 바로 띄운다 (거울이 3초마다 확인)
const SEND_MS = 25000;
let sent = null; // { id, card, mode, at }
const sentNow = () => (sent && Date.now() - sent.at < SEND_MS ? sent : null);

async function handleSend(req, res, url) {
  if (req.method === 'GET') return sendJson(res, 200, { sent: sentNow() });
  if (req.method === 'POST') {
    const body = await readBody(req);
    const card = baskets.match(body.card);
    if (!card) return sendJson(res, 404, { error: '담은 립이 없는 카드입니다.' });
    sent = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), card, mode: body.mode === 'now' ? 'now' : 'tap', at: Date.now() };
    return sendJson(res, 200, { sent });
  }
  if (req.method === 'DELETE') {
    if (sent && sent.id === url.searchParams.get('id')) sent = null;
    return sendJson(res, 200, { sent: sentNow() });
  }
  return sendJson(res, 405, { error: '지원하지 않는 요청입니다.' });
}

async function handleBasket(req, res, url) {
  for (const [k, v] of Object.entries(CORS)) res.setHeader(k, v);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const q = url.searchParams;
  if (url.pathname === '/api/basket/send') return handleSend(req, res, url);
  if (req.method === 'GET') {
    const card = normalizeCard(q.get('card'));
    if (!validCard(card)) return sendJson(res, 400, { error: 'card 파라미터(카드 번호)가 필요합니다.' });
    return sendJson(res, 200, basketView(baskets.get(card)));
  }
  if (req.method === 'POST') {
    const body = await readBody(req);
    const card = normalizeCard(body.card);
    if (!validCard(card)) return sendJson(res, 400, { error: '카드 번호가 올바르지 않습니다.' });
    const p = findById(String(body.id || ''));
    if (!p) return sendJson(res, 404, { error: '제품을 찾을 수 없습니다.' });
    return sendJson(res, 200, basketView(baskets.add(card, p.id)));
  }
  if (req.method === 'DELETE') {
    const card = normalizeCard(q.get('card'));
    if (!validCard(card)) return sendJson(res, 400, { error: 'card 파라미터(카드 번호)가 필요합니다.' });
    return sendJson(res, 200, basketView(baskets.remove(card, q.get('id') || null)));
  }
  return sendJson(res, 405, { error: '지원하지 않는 요청입니다.' });
}

const handleBooth = createBoothHandler({ sendJson, readBody, findById });

async function handleApi(req, res, url) {
  const path = url.pathname;
  const q = url.searchParams;
  if (path === '/api/booth') return handleBooth(req, res, url);
  if (path === '/api/basket' || path === '/api/basket/send') return handleBasket(req, res, url);

  // 가격 범위 (거울 퀵 추천의 가격 드래그 바, 2026-11-21)
  if (req.method === 'GET' && path === '/api/products') {
    const finish = q.get('finish');
    return sendJson(res, 200, { products: allProducts().filter((p) => !finish || p.finish === finish) });
  }
  // 호수 안내·바코드 찾기가 쓰는 시연용 호수 데이터 (테스트 데이터)
  if (req.method === 'GET' && path === '/api/demo-products') return sendJson(res, 200, { products: allDemoProducts() });
  // 한 제품의 호수 전체 (호수 안내 shades.html). id 는 제품·호수·시연용 제품 어느 것이든 된다
  if (req.method === 'GET' && path === '/api/shades') {
    const p = findById(q.get('id') || '');
    return p ? sendJson(res, 200, { product: p, shades: shadesOf(p) }) : sendJson(res, 404, { error: '제품을 찾을 수 없습니다.' });
  }
  let m = path.match(/^\/api\/products\/barcode\/([^/]*)$/);
  if (req.method === 'GET' && m) {
    const code = normalizeBarcode(decodeURIComponent(m[1]));
    if (!/^\d{8,14}$/.test(code)) return sendJson(res, 400, { error: '바코드는 8~14자리 숫자여야 합니다.', barcode: code });
    const p = findByBarcode(code);
    // 미등록 바코드도 정상적인 검색 결과(결과 없음)로 응답한다
    return sendJson(res, 200, { found: !!p, product: p, barcode: code });
  }
  m = path.match(/^\/api\/products\/([^/]+)$/);
  if (req.method === 'GET' && m) {
    const p = findById(decodeURIComponent(m[1]));
    return p ? sendJson(res, 200, { product: p }) : sendJson(res, 404, { error: '제품을 찾을 수 없습니다.' });
  }
  if (req.method === 'GET' && path === '/api/recommend') {
    const hex = normalizeHex(q.get('hex') || '');
    if (!hex) return sendJson(res, 400, { error: 'hex 파라미터(예: #B3122E)가 필요합니다.' });
    const limit = Math.min(30, Math.max(1, Number(q.get('limit')) || 10));
    const excludeIds = (q.get('exclude') || '').split(',').filter(Boolean);
    // texture = 거울에서 고른 질감 (그 질감 제품 먼저, 모자라면 비슷한 색 다른 질감으로 채움)
    if (q.get('texture')) return sendJson(res, 200, { hex, texture: q.get('texture'), ...recommendByTexture(hex, q.get('texture'), { limit, excludeIds }) });
    const products = recommendByColor(hex, { finish: q.get('finish') || null, maxPrice: Number(q.get('maxPrice')) || null, limit, excludeIds });
    return sendJson(res, 200, { hex, products });
  }
  return sendJson(res, 404, { error: '알 수 없는 API 입니다.' });
}

async function serveStatic(res, pathname, range) {
  let file;
  if (pathname.startsWith('/lib/')) {
    const name = pathname.slice(5);
    if (!BROWSER_LIB_SET.has(name)) return notFound(res);
    file = join(SHARED_LIB, name);
  } else {
    const rel = normalize(decodeURIComponent(pathname === '/' ? '/index.html' : pathname));
    file = join(PUBLIC, rel);
    if (!file.startsWith(PUBLIC)) return notFound(res);
  }
  try {
    const s = await stat(file);
    if (!s.isFile()) return notFound(res);
    const type = MIME[extname(file)] || 'application/octet-stream';
    // 영상 재생과 탐색을 위한 바이트 범위 요청.
    const m = /^bytes=(\d*)-(\d*)$/.exec(range || '');
    if (m && (m[1] || m[2])) {
      const start = m[1] ? Number(m[1]) : Math.max(0, s.size - Number(m[2]));
      const end = m[1] && m[2] ? Math.min(Number(m[2]), s.size - 1) : s.size - 1;
      if (start > end || start >= s.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${s.size}` });
        return res.end();
      }
      const buf = (await readFile(file)).subarray(start, end + 1);
      res.writeHead(206, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${s.size}`, 'Content-Length': buf.length });
      return res.end(buf);
    }
    res.writeHead(200, { 'Content-Type': type, 'Accept-Ranges': 'bytes' });
    res.end(await readFile(file));
  } catch {
    notFound(res);
  }
}

function notFound(res) {
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found');
}

async function handler(req, res) {
  {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname.startsWith('/api/')) {
        const realOnly = req.headers['x-took-real-only'] === '1' || process.env.TOOK_REAL_ONLY === '1';
        await realOnlyScope.run(realOnly, () => handleApi(req, res, url));
      }
      else await serveStatic(res, url.pathname, req.headers.range);
    } catch (e) {
      sendJson(res, 500, { error: e.message });
    }
  }
}

export function createApp() {
  return createServer(handler);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 3000;
  // HTTPS: iPad Safari 는 HTTPS 에서만 카메라를 허용한다. certs/ 에 인증서가 있으면(npm run cert) HTTPS 로 실행
  const keyFile = process.env.HTTPS_KEY || join(root, 'certs/key.pem');
  const certFile = process.env.HTTPS_CERT || join(root, 'certs/cert.pem');
  const useHttps = process.env.HTTPS !== '0' && existsSync(keyFile) && existsSync(certFile);
  const server = useHttps
    ? createHttpsServer({ key: readFileSync(keyFile), cert: readFileSync(certFile) }, handler)
    : createApp();
  const scheme = useHttps ? 'https' : 'http';
  server.listen(port, '0.0.0.0', () => {
    console.log(`took(툭) 서버 실행: ${scheme}://localhost:${port}`);
    for (const list of Object.values(networkInterfaces())) {
      for (const a of list || []) {
        if (a.family === 'IPv4' && !a.internal) console.log(`  같은 Wi-Fi 의 iPad 에서 접속: ${scheme}://${a.address}:${port}`);
      }
    }
    if (!useHttps) console.log('  ※ http 로 접속한 iPad 에서는 카메라가 차단됩니다. 카메라가 필요하면 npm run cert 후 다시 실행하세요.');
  });
}
