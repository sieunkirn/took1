// 전체 흐름 통합 테스트 (Playwright + Chromium 가짜 카메라)
// 실행: npm run e2e          서버(API) 모드
//       npm run e2e:static   정적 빌드(dist/static, 서버 API 없음) 모드
// SHOTS=<dir> 를 지정하면 스크린샷 저장
import './use-virtual-data.js'; // 가상 제품 데이터(바코드 있음)로 고정 (다른 import 보다 먼저)
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server.js';
import { allProducts } from '../src/lib/repository.js';
import { recommendByColor, recommendByTexture } from '../src/lib/recommend.js';
import { lookHex } from '../src/lib/color.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const STATIC = process.env.MODE === 'static';

// 정적 모드: dist/static 을 API 없이 제공. 문서 골격이 없는 Artifact용 index.html만 감싼다.
function staticServer() {
  const dir = fileURLToPath(new URL('../dist/static/', import.meta.url));
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.mp4': 'video/mp4' };
  return createServer(async (req, res) => {
    let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (path === '/') path = '/index.html';
    try {
      let body = await readFile(join(dir, path));
      if (path === '/index.html' && !/^\s*<!doctype html\b/i.test(body.toString('utf8'))) {
        body = '<!doctype html><html><head><meta charset=utf8><meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover"></head><body>' + body + '</body></html>';
      }
      res.writeHead(200, { 'Content-Type': types[extname(path)] || 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
}

const server = (STATIC ? staticServer() : createApp()).listen(0);
await new Promise((r) => server.once('listening', r));
const BASE = `http://localhost:${server.address().port}`;
const SHOTS = process.env.SHOTS;
const results = [];
const apiRequests = [];
// 페이지 이동 대기: 서버 모드는 쿼리 포함, 정적 모드는 쿼리 없이 이동한다
const at = (file) => new RegExp('/' + file.replace('.', '\\.') + '(\\?.*)?$');
const consoleErrors = [];

// ONLY=<이름 일부> 를 주면 그 단계만 돌린다 (예: ONLY=거울 npm run e2e)
async function step(name, fn) {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
  try {
    await fn();
    results.push(['PASS', name]);
  } catch (e) {
    // 어느 줄에서 실패했는지 (e2e.mjs:줄번호)
    const line = (e.stack || '').match(/e2e\.mjs:(\d+)/)?.[1];
    results.push(['FAIL', name, e.message.split('\n')[0] + (line ? ` (e2e.mjs:${line})` : '')]);
  }
}

function watch(page, label) {
  page.on('request', (r) => { if (r.url().includes('/api/')) apiRequests.push(r.url()); });
  page.on('console', (m) => {
    // MediaPipe WASM 은 정보성 로그(INFO: ...)를 console.error 로 출력하므로 제외한다
    if (m.type() === 'error' && !m.text().startsWith('INFO:')) {
      const { url } = m.location();
      // 설치된 Chrome은 페이지에서 지정하지 않은 기본 파비콘도 요청한다.
      if (url === BASE + '/favicon.ico') return;
      consoleErrors.push(`${label}: ${m.text()}${url ? ` (${url})` : ''}`);
    }
  });
  page.on('pageerror', (e) => consoleErrors.push(`${label}: ${e.message}`));
}

// 화면의 모든 요소 계산 스타일에서 유채색(r,g,b 가 서로 다른 값)이 있는지 검사 (CLAUDE.md 무채색 규칙)
async function assertAchromatic(page) {
  const bad = await page.evaluate(() => {
    const props = ['color', 'backgroundColor', 'borderTopColor', 'borderRightColor', 'borderBottomColor',
      'borderLeftColor', 'outlineColor', 'accentColor', 'caretColor', 'textDecorationColor', 'fill', 'stroke'];
    const out = [];
    const chroma = (v) => {
      const m = v && v.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/);
      if (!m) return false;
      if (m[4] !== undefined && Number(m[4]) === 0) return false;
      return Math.max(+m[1], +m[2], +m[3]) - Math.min(+m[1], +m[2], +m[3]) > 2;
    };
    // CLAUDE.md 의 실제 색 예외: 립 매핑 영상·프리셋, 색 견본, 제품 사진, 팔레트의 물감·섞는 칸·조제한 색·레시피,
    // TOOK_prototype 디자인 화면 전체(홈·Find Your Color 의 .tui-stage, 같은 무드의 .tui-mood, 2026-11-16)
    const colorDemo = (el) => el.closest('.tui-stage, .tui-mood, #swatches, #match-swatches, .stage, .color-dot, .card-img, .paints, .mix-wrap, .result-swatch, .recipe-bar, .fly-drop, #demo-lips, .mirror-standby');
    for (const el of document.querySelectorAll('*')) {
      if (colorDemo(el)) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none') continue;
      for (const p of props) if (chroma(cs[p])) out.push(`${el.tagName}#${el.id}.${el.className} ${p}=${cs[p]}`);
    }
    // 캔버스 픽셀도 무채색인지 확인
    for (const c of document.querySelectorAll('canvas')) {
      if (!c.width || c.classList.contains('hidden') || colorDemo(c)) continue;
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      for (let i = 0; i < d.length; i += 4 * 37) {
        if (Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]) > 3) { out.push('canvas#' + c.id + ' 유채색 픽셀'); break; }
      }
    }
    return out.slice(0, 5);
  });
  assert.deepEqual(bad, [], '유채색 발견: ' + bad.join(' | '));
}

const browser = await chromium.launch({
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});
// 키오스크는 세로로 세운 화면(800×1280)이 기준이다
const KIOSK = { width: 800, height: 1280 };
const ctx = await browser.newContext({ viewport: KIOSK });
async function stubStaticBasket(context) {
  if (!STATIC) return;
  // 정적 키오스크 흐름을 검증할 때 실제 카드 서버를 깨우거나 네트워크를 기다리지 않는다.
  await context.route('https://took-y6rn.onrender.com/api/basket**', (route) => route.fulfill({
    json: { items: [], sent: null }, headers: { 'Access-Control-Allow-Origin': '*' },
  }));
}
await stubStaticBasket(ctx);
await ctx.grantPermissions(['camera'], { origin: BASE });
const page = await ctx.newPage();
watch(page, 'main');
const shot = (n) => SHOTS && page.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true });

async function assertTypeface(page, selector, family, weight, size) {
  const style = await page.locator(selector).first().evaluate(async (node) => {
    await document.fonts.ready;
    const computed = getComputedStyle(node);
    return { weight: computed.fontWeight, size: computed.fontSize };
  });
  assert.deepEqual(style, { weight, size }, selector);
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    const { root } = await cdp.send('DOM.getDocument');
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
    const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
    assert.ok(fonts.some((font) => font.isCustomFont && font.familyName.includes(family)),
      `${selector}: ${family} 대신 ${fonts.map((font) => font.familyName).join(', ')} 렌더링`);
  } finally { await cdp.detach(); }
}
// 저장한 상태(고른 색·대화)를 비우고 그 화면을 새로 연다. 화면 스크립트가 없는 주소에서 비워야, 떠나는 화면이 상태를 다시 써넣지 못한다.
await step('전체화면: 모든 HTML 화면에 전체화면 유지 스크립트 포함', async () => {
  for (const path of ['/', '/calib.html', '/kiosk.html', '/palette.html']) {
    await page.goto(BASE + path);
    assert.equal(await page.locator('script[src="js/fullscreen-keep.js"]').count(), 1, path);
  }
});
await step('스크롤바: 표시만 숨기고 스크롤 동작은 유지', async () => {
  await page.goto(BASE + '/palette.html');
  const styles = await page.evaluate(() => ({
    scrollbarWidth: getComputedStyle(document.documentElement).scrollbarWidth,
    webkitScrollbarDisplay: getComputedStyle(document.documentElement, '::-webkit-scrollbar').display,
  }));
  assert.equal(styles.scrollbarWidth, 'none');
  assert.equal(styles.webkitScrollbarDisplay, 'none');
});

// 홈·팔레트는 2026-11-16 TOOK_prototype 디자인(컬러)으로 바뀌어 무채색 검사를 하지 않는다
// 로고와 안내를 표시하면서 영상이 반복된다. 4번 버튼 화면은 ?step=4 로만 보인다.
await step('홈: 무음 영상 반복 재생과 터치 효과, ?step=4 버튼 2개 → 거울·NFC', async () => {
  await page.goto(BASE + '/');
  assert.equal(await page.getAttribute('#stage', 'data-step'), '3');
  assert.equal(await page.locator('.hs-pointer-ripple').evaluate((el) => getComputedStyle(el).visibility), 'hidden', '첫 장면에는 터치 원이 보이지 않음');
  const home = page.locator('#stage');
  let bounds = await home.boundingBox();
  await page.mouse.move(bounds.x + bounds.width * 0.25, bounds.y + bounds.height * 0.4);
  await page.mouse.down();
  assert.equal(await home.locator('.hs-pointer-ripple').evaluate((el) => getComputedStyle(el).visibility), 'visible', '처음부터 터치한 위치에 원이 나타남');
  await page.mouse.up();
  await page.waitForURL(at('palette.html'));

  await page.goto(BASE + '/index.html?step=3');
  assert.equal(await page.getAttribute('#stage', 'data-step'), '3');
  await assertTypeface(page, '.hs-tap', 'Inter', '500', '32px');
  assert.equal(await home.locator('.hs-pointer-ripple').evaluate((el) => getComputedStyle(el).visibility), 'hidden', '탭 안내 중에는 터치 원이 보이지 않음');
  await shot('01-home');
  bounds = await home.boundingBox();
  await page.mouse.move(bounds.x + bounds.width * 0.25, bounds.y + bounds.height * 0.4);
  await page.mouse.down();
  const touch = await home.evaluate((el) => ({
    x: Number.parseFloat(el.style.getPropertyValue('--touch-x')),
    y: Number.parseFloat(el.style.getPropertyValue('--touch-y')),
    active: el.querySelector('.hs-pointer-ripple').classList.contains('is-active'),
    visible: getComputedStyle(el.querySelector('.hs-pointer-ripple')).visibility,
  }));
  assert.ok(Math.abs(touch.x - 225) < 1, `터치 링 X 좌표: ${touch.x}`);
  assert.ok(Math.abs(touch.y - 576) < 1, `터치 링 Y 좌표: ${touch.y}`);
  assert.equal(touch.active, true, '터치 링 표시');
  assert.equal(touch.visible, 'visible', '터치 후 원 표시');
  await page.mouse.up();
  await page.waitForURL(at('palette.html'));
  // 영상은 900×1440 무대를 채우고 로고와 문구가 표시된 상태에서 계속 반복된다.
  await page.goto(BASE + '/');
  const introVideos = page.locator('#stage video');
  assert.equal(await introVideos.count(), 1);
  assert.deepEqual(await introVideos.evaluate((video) => ({
    loop: video.loop,
    muted: video.muted,
    fit: getComputedStyle(video).objectFit,
    filter: getComputedStyle(video.parentElement).filter,
  })), { loop: true, muted: true, fit: 'cover', filter: 'none' });
  assert.equal(await home.locator('.hs-dim').count(), 0);
  const introBounds = await introVideos.boundingBox();
  const stageBounds = await home.boundingBox();
  for (const edge of ['x', 'y', 'width', 'height']) {
    assert.ok(Math.abs(introBounds[edge] - stageBounds[edge]) < 1);
  }
  assert.ok(Math.abs(introBounds.width / introBounds.height - 900 / 1440) < 0.001);
  await page.waitForFunction(() => document.querySelector('#stage video').currentTime > 3);
  assert.deepEqual(await home.locator('.hs-logo, .hs-tap').evaluateAll(
    (elements) => elements.map((element) => getComputedStyle(element).opacity),
  ), ['1', '1']);
  await page.waitForFunction(() => {
    const video = document.querySelector('#stage video');
    return !video.paused && video.currentTime > 0 && video.currentTime < 2;
  }, null, { timeout: 7000 });
  await page.click('#stage');
  await page.waitForURL(at('palette.html'));
  await page.goto(BASE + '/index.html?step=4');
  await page.waitForTimeout(700); // 버튼이 나타나는 동안 (350ms 막아 둠)
  assert.equal(await page.locator('.hs-mb').count(), 2, '버튼 2개');
  await page.click('.hs-mb-mirror');
  await page.waitForURL(at('palette.html'));
  await page.goto(BASE + '/index.html?step=4');
  await page.waitForTimeout(700);
  await page.click('.hs-mb-nfc');
  await page.waitForURL(at('palette.html'));
  // 2026-11-22: NFC 버튼 → 거울 가운데 세로 안내 모달 (js/nfc-window.js)
  await page.waitForFunction(() => { const m = document.getElementById('nfc-modal'); return m && !m.hidden && m.dataset.state === 'wait'; }, null, { timeout: 3000 });
});

const extensionCardInputs = ['4C A5 14 E9', '9C 11 8F E9'];

async function sendReaderKeys(pg, input, withEnter) {
  await pg.evaluate(({ input, withEnter }) => {
    const keys = [...input];
    if (withEnter) keys.push('Enter');
    for (const key of keys) {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    }
  }, { input, withEnter });
}

await step('홈 NFC: 두 3분 연장 카드의 공백 입력에도 홈 유지', async () => {
  for (const input of extensionCardInputs) {
    for (const withEnter of [true, false]) {
      await page.goto(BASE + '/index.html?step=3');
      await page.waitForFunction(() => typeof window.tookNfc === 'function');
      await sendReaderKeys(page, input, withEnter);
      assert.equal(await page.locator('#stage.hs-leaving').count(), 0, input);
      if (!withEnter) await page.waitForTimeout(350); // Enter 없는 리더기 입력을 확정할 때까지 기다린다.
      assert.match(page.url(), at('index.html'));
    }
  }

  await page.keyboard.press('Space');
  await page.waitForURL(at('palette.html'));
});

// ---------- 팔레트 = Find Your Color (홈에서 바로 들어오는 주 화면) ----------
await step('팔레트: 원형 다이얼 돌리기 → 칸 톡 누르기 → 질감 동그라미 밀기·톡 → matte 알약 → 로고 버튼 → 바로 추천 제품 → 입술에 발라보기', async () => {
  await page.goto(BASE + '/palette.html');
  assert.equal(await page.getAttribute('#stage', 'data-mode'), 'arc');
  await assertTypeface(page, '.fc-title', 'Inter', '600', '28px');
  await assertTypeface(page, '.fc-sub', 'Pretendard', '300', '20px');
  assert.equal(await page.locator('.fc-sw').count(), 5, '질감 동그라미 5개 (matte·glossy·satin·sheer·shimmer)');
  // 팔레트 색은 모두 실제 제품 또는 호수 데이터에 있는 색
  const catalogs = await Promise.all(['products.oliveyoung.json', 'products.shades.json'].map(async (file) =>
    JSON.parse(await readFile(new URL(`../src/data/${file}`, import.meta.url), 'utf8'))));
  const dbHex = new Set(catalogs.flat().map((p) => p.color_hex.toUpperCase()));
  const famStops = await page.evaluate(() => window.tookFind.FAMILIES.flatMap((f) => f.stops));
  assert.deepEqual(famStops.filter((h) => !dbHex.has(h)), [], '립 DB 에 없는 팔레트 색');
  // 무대(900×1440) 좌표 → 화면 좌표 (창 크기에 맞게 줄어 있다)
  const box = await page.locator('#stage').boundingBox();
  const sp = (x, y) => [box.x + (x * box.width) / 900, box.y + (y * box.height) / 1440];
  const seg = () => page.evaluate(() => Math.round((-window.tookFind.rot() / window.tookFind.SEG) * 1e6) / 1e6); // 손잡이 아래 칸 번호 (부동소수 오차 정리)
  const chosen = () => page.evaluate(() => window.tookFind.chosen());
  // 칸에 "다 멈췄는지" (2026-11-29 QA): 1e-6 이면 돌기 마지막 직전 장면(9.9999994칸)도 통과해서 다이얼이 아직 도는 중에 다음 확인으로 넘어갔다
  const settle = (to) => page.waitForFunction((s) => Math.abs(-window.tookFind.rot() / window.tookFind.SEG - s) < 1e-9, to, { timeout: 3000 }).catch(() => {});
  // 다이얼을 오른쪽으로 끌면 색 띠가 손가락을 따라 돌고(손잡이는 제자리) 놓으면 칸에 멈춘다
  const s0 = await seg();
  const c0 = await chosen();
  // 링 위(가운데 451.08,1538.88 에서 반지름 ~414)를 잡는다. 링 안쪽 흰 점 줄은 농도 바
  await page.mouse.move(...sp(300, 1154));
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(...sp(300 + i * 12, 1154));
  await page.mouse.up();
  await page.waitForTimeout(900); // 손가락 속도만큼 조금 더 돌다 칸에 멈출 때까지
  assert.equal(await page.getAttribute('#stage', 'data-mode'), 'arc', '5~9번 상태는 없다: 끌어도 4번 그대로');
  const s1 = await seg();
  assert.ok(s1 < s0 && Number.isInteger(s1), `오른쪽으로 끌면 왼쪽 칸이 손잡이 아래로 오고 칸에 멈춘다 (${s0} → ${s1})`);
  await shot('02-palette-dial');
  const turned = await chosen();
  assert.notEqual(turned, c0, '다이얼을 돌리면 색이 바뀐다');
  await page.waitForFunction((h) => window.tookLipHex === h, turned);
  assert.ok(famStops.includes(turned), '다이얼을 놓으면 DB 색 칸에 멈춘다');
  // 손잡이 오른쪽 2칸 자리를 톡 누르면 그 칸이 손잡이 아래로 돌아온다
  const a = (2 * (360 / 28) * Math.PI) / 180;
  await page.mouse.click(...sp(451.08 + 414 * Math.sin(a), 1538.88 - 414 * Math.cos(a)));
  await settle(s1 + 2);
  assert.equal(await seg(), s1 + 2, `누른 칸이 손잡이 아래로 온다 (${await seg()})`);
  const picked = await chosen();
  assert.equal(picked, await page.evaluate(() => window.tookFind.segHex(-window.tookFind.rot() / window.tookFind.SEG)),
    `고른 색 ${picked} = 손잡이 아래 칸 색 ${await page.evaluate(() => window.tookFind.segHex(-window.tookFind.rot() / window.tookFind.SEG))} (sel ${await page.evaluate(() => JSON.stringify(window.tookFind.sel))}, rot ${await page.evaluate(() => window.tookFind.rot() / window.tookFind.SEG)}, exact ${await page.evaluate(() => window.tookFind.sel.exact)})`);
  await page.waitForFunction((h) => window.tookLipHex === h, picked);
  // 농도 바 (2026-11-20): 링 안쪽 흰 점 줄을 끌면 농도(0~100)가 바뀌고 색 칸은 그대로
  const dose = () => page.textContent('#fc-dose');
  const dotAt = (deg) => { const t = ((deg - 90) * Math.PI) / 180; return sp(450 + 373 * Math.cos(t), 1585.92 + 373 * Math.sin(t)); };
  await page.mouse.move(...dotAt(0));
  await page.mouse.down();
  assert.equal(await dose(), '50', '가운데 점 = 농도 50');
  await page.mouse.move(...dotAt(46.35), { steps: 4 });
  assert.equal(await dose(), '100', '오른쪽 끝 점 = 농도 100');
  await page.mouse.move(...dotAt(-23.2), { steps: 4 });
  await page.mouse.up();
  assert.equal(await dose(), '25');
  assert.equal(await seg(), s1 + 2, '농도를 바꿔도 색 다이얼은 그대로');
  assert.equal(await chosen(), picked);
  // 질감 동그라미: 가운데(matte)에서 왼쪽으로 밀면 다음 질감, 옆 동그라미를 톡 누르면 그게 가운데로. 다이얼은 그대로
  const texName = () => page.textContent('#fc-tex-name');
  await page.evaluate(() => window.tookFind.setTexture('matte'));
  await page.waitForTimeout(400);
  assert.equal(await texName(), 'matte');
  await page.mouse.move(...sp(450, 949));
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(...sp(450 - i * 13, 949));
  await page.waitForTimeout(150);
  await page.mouse.up();
  assert.equal(await page.evaluate(() => window.tookFind.sel.texture), 'glossy', '동그라미 줄을 옆으로 밀면 질감이 바뀐다');
  assert.equal(await texName(), 'glossy', 'matte 알약에 지금 질감 이름');
  assert.equal(await seg(), s1 + 2, '질감 동그라미를 밀어도 다이얼은 그대로');
  await page.waitForTimeout(400);
  await page.mouse.click(...sp(601, 949)); // 오른쪽 이웃 = satin
  assert.equal(await page.evaluate(() => window.tookFind.sel.texture), 'satin');
  await page.click('#fc-tex'); // 알약은 예전 그대로 누르면 다음 질감
  assert.equal(await page.evaluate(() => window.tookFind.sel.texture), 'sheer');
  assert.equal(await page.getAttribute('.fc-sw[data-tex="sheer"]', 'aria-pressed'), 'true');
  // 로고 버튼 → 농도·'제품 찾기' 단계 없이 바로 추천 제품
  await page.click('#fc-sbtn');
  assert.equal(await page.getAttribute('#stage', 'data-mode'), 'recs');
  assert.equal(await page.locator('#find, #intensity:visible').count(), 0, '시트에 농도·제품 찾기 버튼은 없다');
  await page.waitForSelector('#rec-list .card[data-product-id]');
  const ids = await page.$$eval('#rec-list .card', (cs) => cs.map((c) => c.dataset.productId));
  // 추천은 농도를 반영한 '입술에 보이는 색'으로 찾는다 (2026-11-26, palette.js lookHex). 위에서 농도를 25 로 바꿨다
  const lookAt = lookHex(picked, Number(await dose()));
  // 정적 모드(앱과 같은 방식)는 브라우저가 실제 올리브영 데이터로 계산하므로, 기대값도 그 페이지 안의 같은 데이터로 계산한다
  const recs = STATIC
    ? await page.evaluate(async (h) => (await import('/lib/recommend.js')).recommendByTexture(h, 'sheer', { limit: 20 }).products.map(({ id, color_hex }) => ({ id, color_hex })), lookAt)
    : recommendByTexture(lookAt, 'sheer', { limit: 20 }).products;
  const expect = recs.map((p) => p.id); // 지금 질감(sheer) 제품 먼저
  assert.deepEqual(ids, expect, `고른 색 ${picked}·농도 ${await dose()}(${lookAt})·sheer 의 추천 순서 (화면: ${ids.join(' ')} / 기대: ${expect.join(' ')})`);
  const brandSelector = '#rec-list .card-tap dd:first-of-type';
  await assertTypeface(page, brandSelector, 'Noto Sans KR', '500', '13px');
  const brandStyle = await page.locator(brandSelector).first().evaluate((node) => {
    const { color, opacity, lineHeight, letterSpacing } = getComputedStyle(node);
    return { color, opacity, lineHeight, letterSpacing: letterSpacing === 'normal' ? '0px' : letterSpacing };
  });
  assert.deepEqual(brandStyle, { color: 'rgb(138, 138, 142)', opacity: '1', lineHeight: '16px', letterSpacing: '0px' });
  await assertTypeface(page, '#rec-list .card-tap .more-detail > span', 'Noto Sans KR', '500', '13px');
  const rowHeights = await page.locator('#rec-list .card-tap').first().evaluate((card) =>
    ['dd:nth-of-type(2)', 'dd:nth-of-type(3)', '.more-detail'].map((selector) => card.querySelector(selector).offsetHeight));
  assert.deepEqual(rowHeights, [20, 23, 26]);
  await shot('03-palette-recommend');
  // 카드를 누르면 그 제품 색을 입술에 바르고 '자세히 보기' 검정 화면이 열린다 ('입술에 발라보기' 버튼은 2026-11-28 뺐다)
  const firstHex = recs[0].color_hex;
  await page.click('#rec-list .card >> nth=0');
  await page.waitForSelector('section.fd:not([hidden])');
  await page.waitForFunction((h) => (window.tookLipHex || '').toUpperCase() === h.toUpperCase(), firstHex);
  await page.waitForSelector('section.fd .fd-body'); // 상세 내용 (가상 데이터 제품은 호수 목록이 없을 수 있다)
  await assertTypeface(page, 'section.fd .fd-name', 'Pretendard', '700', '40px');
  await shot('04-palette-detail');
  await page.click('section.fd .fd-close');
  await page.waitForSelector('section.fd', { state: 'hidden' });
  await page.click('#fc-sbtn');
  assert.equal(await page.getAttribute('#stage', 'data-mode'), 'arc');
});

// 세로 키오스크(갤럭시탭 세로 800×1280, 조금 낮은 820×1180): 주 화면은 스크롤 없이 한 화면에 들어온다
await step('세로 키오스크: 홈/팔레트가 스크롤 없이 한 화면, 주요 요소가 화면 안에 표시', async () => {
  const pg = await ctx.newPage();
  watch(pg, 'kiosk');
  for (const vp of [KIOSK, { width: 820, height: 1180 }]) {
    await pg.setViewportSize(vp);
    for (const [path, ids] of [
      ['/', ['#stage']],
      ['/palette.html', ['.fc-camarea', '.fc-wheel', '#fc-swatches', '#fc-sbtn', '.fc-logo']],
    ]) {
      await pg.goto(BASE + path);
      await pg.waitForLoadState('networkidle');
      const over = await pg.evaluate(() => ({
        x: document.documentElement.scrollWidth - innerWidth,
        y: document.documentElement.scrollHeight - innerHeight,
      }));
      assert.ok(over.x <= 0 && over.y <= 0, `${vp.width}×${vp.height} ${path} 넘침 x=${over.x} y=${over.y}`);
      for (const id of ids) {
        const box = await pg.locator(id).first().boundingBox();
        assert.ok(box && box.width > 0 && box.y >= 0 && box.y + Math.min(box.height, 44) <= vp.height && box.x + box.width <= vp.width,
          `${vp.width}×${vp.height} ${path} ${id} 화면 밖: ${JSON.stringify(box)}`);
      }
      await assertAchromatic(pg);
    }
  }
  if (SHOTS) {
    await pg.setViewportSize(KIOSK);
    for (const [n, path] of [['kiosk-1-home', '/'], ['kiosk-2-palette', '/palette.html']]) {
      await pg.goto(BASE + path);
      await pg.waitForLoadState('networkidle');
      await pg.screenshot({ path: `${SHOTS}/${n}.png` });
    }
  }
  await pg.close();
});

await step('그 밖의 화면 크기(가로 태블릿·PC): 가로 스크롤 없음', async () => {
  for (const vp of [{ width: 1180, height: 820 }, { width: 1440, height: 900 }, { width: 1920, height: 1080 }]) {
    await page.setViewportSize(vp);
    for (const path of ['/', '/palette.html']) {
      await page.goto(BASE + path);
      await page.waitForLoadState('networkidle');
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(over <= 0, `${vp.width}px ${path} 가로 넘침 ${over}px`);
      await assertAchromatic(page);
    }
  }
  await page.setViewportSize(KIOSK);
});

// ---------- 손님 흐름 (2026-11-29 QA 추가) ----------
// 각 단계는 새 탭(새 sessionStorage = 새 손님)에서 연다
async function freshTab(label, { lang, idleSeconds } = {}, context = ctx) {
  const pg = await context.newPage();
  watch(pg, label);
  await pg.addInitScript(({ lang, idleSeconds }) => {
    try {
      if (lang && !sessionStorage.getItem('took.__langSet')) { sessionStorage.setItem('took.lang', lang); sessionStorage.setItem('took.__langSet', '1'); }
      if (idleSeconds) localStorage.setItem('took.idleSeconds', String(idleSeconds)); else localStorage.removeItem('took.idleSeconds');
    } catch { /* noop */ }
  }, { lang, idleSeconds });
  return pg;
}

await step('거울 NFC: 두 3분 연장 카드가 자동 종료 안내를 미룸', async () => {
  for (const [index, input] of extensionCardInputs.entries()) {
    // Playwright 시계는 컨텍스트 전체에 적용된다. 다른 화면의 타이머와 카메라 추적에 영향을 주지 않게 한다.
    const clockContext = await browser.newContext({ viewport: KIOSK });
    try {
      await stubStaticBasket(clockContext);
      await clockContext.addInitScript(() => {
        navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('이 테스트는 카메라를 쓰지 않습니다.', 'NotAllowedError'); };
      });
      const pg = await freshTab('extend-idle', { idleSeconds: 10 }, clockContext);
      const start = new Date('2026-12-17T00:00:00Z');
      await pg.clock.install({ time: start });
      await pg.clock.pauseAt(new Date(start.getTime() + 1000));
      await pg.goto(BASE + '/palette.html');
      await pg.waitForFunction(() => typeof window.tookNfc === 'function', null, { polling: 50 });
      await sendReaderKeys(pg, input, index === 0);
      if (index === 1) await pg.clock.fastForward(300);
      assert.equal(await pg.locator('#fc-sbtn.nfc-confirmed').count(), 1, input);

      await pg.clock.fastForward(30_000);
      await pg.evaluate(() => document.body.dispatchEvent(new Event('wheel', { bubbles: true })));
      await pg.clock.fastForward(149_999);
      assert.equal(await pg.locator('.idle-overlay').count(), 0, input);
      await pg.clock.fastForward(1);
      assert.equal(await pg.locator('.idle-overlay').count(), 1, input);
    } finally { await clockContext.close(); }
  }
});

await step('거울 첫 화면: 맨입술 시작, 다이얼로 색 적용, 이전 시간 표시 설정 무시', async () => {
  const bareContext = await browser.newContext({ viewport: KIOSK });
  try {
    await stubStaticBasket(bareContext);
    await bareContext.grantPermissions(['camera'], { origin: BASE });
    const pg = await freshTab('bare', {}, bareContext);
    await pg.addInitScript(() => localStorage.setItem('took.perf', '1'));
    await pg.goto(BASE + '/palette.html');
    await pg.waitForFunction(() => window.tookFind && 'tookLipHex' in window);
    await pg.waitForTimeout(800);
    assert.equal(await pg.locator('.perf-meter').count(), 0, '이전 설정이 남아 있어도 시간 표시가 나타나지 않는다');
    assert.equal(await pg.evaluate(() => window.tookLipHex), null, '처음에는 아무 색도 입히지 않는다');
    await pg.evaluate(() => window.tookFind.spinTo(window.tookFind.rot() - 2 * window.tookFind.SEG, 0));
    await pg.waitForFunction(() => /^#[0-9A-F]{6}$/i.test(window.tookLipHex || ''), null, { timeout: 3000 });
  } finally { await bareContext.close(); }
});

// NFC 시험 태그(TEST0001~)는 실제 올리브영 제품에 붙어 있어 실데이터를 쓰는 정적 모드(= 부스 앱과 같은 방식)에서만 돈다
if (STATIC) {
  await step('제품 상세: 클리오 누끼 사진을 상세에만 표시하고 호수를 바꿔도 유지', async () => {
    const pg = await freshTab('detail-cutout', { lang: 'ko' });
    try {
      await pg.addInitScript(() => sessionStorage.setItem('took.fcSel', JSON.stringify({ exact: '#E38269', texture: 'matte' })));
      await pg.goto(BASE + '/palette.html?mode=recs');
      const card = pg.locator('#rec-list [data-product-id="OY-A000000224939-100"]');
      const thumbnail = card.locator('img.card-img');
      const originalPhoto = 'images/lip-tints/A000000224939.jpg';
      assert.equal(await thumbnail.getAttribute('src'), originalPhoto);
      await card.click();

      const detail = pg.locator('section.fd:not([hidden])');
      const photo = detail.locator('.fd-img');
      const cutout = 'images/product-detail/A000000224939.png';
      assert.equal(await photo.getAttribute('src'), cutout);
      assert.equal(await photo.evaluate(async (img) => {
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d');
        context.drawImage(img, 0, 0);
        return context.getImageData(0, 0, 1, 1).data[3];
      }), 0, '제품 사진 바깥쪽은 투명하다');

      const nextShade = detail.locator('[data-id="OY-A000000224939-101"]');
      await nextShade.click();
      assert.equal(await nextShade.getAttribute('aria-selected'), 'true');
      assert.equal(await photo.getAttribute('src'), cutout);
      await detail.locator('.fd-close').click();
      await detail.waitFor({ state: 'hidden' });
      assert.equal(await thumbnail.getAttribute('src'), originalPhoto);
    } finally { await pg.close(); }
  });

  await step('제품 상세: 중국어·일본어에서 매장 품절 안내가 번역되어 표시', async () => {
    for (const [lang, message] of [['zh', '本店已售罄'], ['ja', 'この店舗では品切れです']]) {
      const pg = await freshTab(`detail-sold-out-${lang}`, { lang });
      try {
        await pg.addInitScript(() => sessionStorage.setItem('took.fcSel', JSON.stringify({ exact: '#D17082', texture: 'glossy' })));
        await pg.goto(BASE + '/palette.html?mode=recs');
        await pg.locator('#rec-list [data-product-id="OY-A000000232483-313"]').click();
        const soldOut = pg.locator('section.fd .fd-unavailable');
        await soldOut.waitFor({ state: 'visible' });
        assert.equal(await soldOut.textContent(), message, lang);
      } finally { await pg.close(); }
    }
  });

  await step('제품 상세: 라카 호수 20개를 가로로 밀어 고르고 닫은 뒤에도 선택을 유지', async () => {
    const pg = await freshTab('detail-many', { lang: 'ko' });
    try {
      await pg.addInitScript(() => sessionStorage.setItem('took.fcSel', JSON.stringify({ exact: '#D17082', texture: 'glossy' })));
      await pg.goto(BASE + '/palette.html?mode=recs');
      const card = pg.locator('#rec-list [data-product-id="OY-A000000232483-313"]');
      const detail = pg.locator('section.fd');
      const grid = detail.getByRole('listbox', { name: '호수' });
      const chips = detail.locator('.fd-chip');
      const lastShade = detail.locator('[data-id="OY-A000000232483-320"]');
      await card.click();
      await detail.locator('[data-id="OY-A000000232483-313"][aria-selected="true"]').waitFor();
      assert.equal(await detail.locator('.fd-here[data-sold-out] > strong').textContent(), '0개');
      assert.equal(await detail.locator('.fd-unavailable').textContent(), '이 매장은 품절이에요');
      assert.match(await detail.locator('.fd-unavailable img').getAttribute('src'), /detail-sold-out\.svg$/);
      assert.deepEqual(await detail.locator('.fd-near-r').evaluateAll((rows) => rows.map((row) => [
        row.querySelector('strong').textContent, row.querySelector('.fd-near-name span').textContent, row.querySelector('b').textContent,
      ])), [
        ['올리브영 중앙로점', '도보 10분', '3개'],
        ['올리브영 터미널점', '도보 25분', '5개'],
        ['올리브영 대학로점', '도보 34분', '8개'],
      ]);
      await detail.evaluate(async (node) => {
        const animations = node.getAnimations({ subtree: true }).filter((item) => item.effect.getTiming().iterations === 1);
        await Promise.allSettled(animations.map((item) => item.finished));
        await node.querySelector('.fd-img').decode();
      });
      const layout = () => detail.locator('.fd-body').evaluate((body) => {
        const viewport = body.getBoundingClientRect();
        const photo = body.querySelector('.fd-img').getBoundingClientRect();
        const stock = body.querySelector('.fd-stock-panel').getBoundingClientRect();
        return { scroll: body.scrollTop, photoVisible: photo.top >= viewport.top && photo.bottom <= viewport.bottom,
          stockVisible: stock.top >= viewport.top && stock.bottom <= viewport.bottom };
      });
      const fits = { scroll: 0, photoVisible: true, stockVisible: true };
      assert.deepEqual(await layout(), fits);
      assert.equal(await detail.getByRole('button', { name: /전체 호수/ }).count(), 0);
      assert.equal(await chips.count(), 20);
      assert.deepEqual(await grid.evaluate((node) => ({
        overflow: node.scrollWidth > node.clientWidth,
        scrollbar: getComputedStyle(node).scrollbarWidth,
        webkitScrollbar: getComputedStyle(node, '::-webkit-scrollbar').display,
      })), { overflow: true, scrollbar: 'none', webkitScrollbar: 'none' });
      await pg.evaluate(() => document.fonts.ready);
      const stockLayout = () => detail.locator('.fd-stock-panel').evaluate(async (panel) => {
        await panel.querySelector('.fd-here > span img').decode();
        const bounds = panel.getBoundingClientRect();
        const elements = panel.querySelectorAll('.fd-stock-header, .fd-here > strong, .fd-here > span, .fd-here > span img, .fd-near-r:first-child');
        return { height: bounds.height, font: getComputedStyle(panel).fontFamily, positions: Array.from(elements, (element) => {
          const { left, top } = element.getBoundingClientRect();
          return [left - bounds.left, top - bounds.top];
        }) };
      });
      const soldOutLayout = await stockLayout();
      const nextShade = detail.locator('[data-id="OY-A000000232483-314"]');
      await nextShade.click();
      assert.equal(await nextShade.getAttribute('aria-selected'), 'true');
      assert.equal(await detail.locator('.fd-here > strong').textContent(), '8개');
      assert.equal(await detail.locator('.fd-available').textContent(), '구매 가능');
      assert.match(await detail.locator('.fd-available img').getAttribute('src'), /detail-selected\.svg$/);
      assert.deepEqual(await stockLayout(), soldOutLayout);
      const beforeDrag = await grid.evaluate((node) => node.scrollLeft);
      const bounds = await grid.boundingBox();
      await pg.mouse.move(bounds.x + bounds.width * 0.85, bounds.y + bounds.height / 2);
      await pg.mouse.down();
      await pg.mouse.move(bounds.x + bounds.width * 0.15, bounds.y + bounds.height / 2, { steps: 12 });
      assert.ok(await grid.evaluate((node) => node.scrollLeft) > beforeDrag);
      await pg.mouse.up();
      assert.equal(await nextShade.getAttribute('aria-selected'), 'true');
      await pg.waitForFunction(() => !document.querySelector('.fd-grid.drag-scrolling'));
      await lastShade.click();
      assert.equal(await lastShade.getAttribute('aria-selected'), 'true');
      assert.equal(await detail.locator('.fd-here[data-sold-out] > strong').textContent(), '0개');
      assert.deepEqual(await layout(), fits);
      if (SHOTS) await pg.screenshot({ path: `${SHOTS}/05-detail-many-shades.png` });
      await detail.locator('.fd-close').click();
      await detail.waitFor({ state: 'hidden' });
      assert.match(await card.locator('.cur-shade-name').textContent(), /320/);
      await card.click();
      await lastShade.waitFor();
      assert.equal(await lastShade.getAttribute('aria-selected'), 'true');
      const selectedVisible = await lastShade.evaluate((node) => {
        const chip = node.getBoundingClientRect();
        const scroll = node.closest('.fd-grid').getBoundingClientRect();
        return chip.left >= scroll.left && chip.right <= scroll.right + 1;
      });
      assert.equal(selectedVisible, true);
    } finally { await pg.close(); }
  });

  await step('부스 NFC: 테스트 버튼 없이 페리페라 리더기 입력으로 08호 누끼 상세 열기', async () => {
    const pg = await freshTab('booth-nfc', { lang: 'ko' });
    try {
      await pg.goto(BASE + '/palette.html');
      await pg.click('#fc-sbtn');
      assert.equal(await pg.locator('#fc-nfc-test').count(), 0);
      // 키보드 모드 리더기가 포장 바코드와 Enter를 빠르게 보내는 흐름을 재현한다.
      await pg.evaluate(() => {
        for (const key of [...'8809644495102', 'Enter']) {
          document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        }
      });
      await pg.locator('#nfc-modal[data-state="hit"]:not([hidden])').waitFor({ timeout: 8000 });
      await pg.getByRole('button', { name: '제품 정보 보기' }).click();
      const detail = pg.locator('section.fd:not([hidden])');
      const selected = detail.locator('[data-id="OY-A000000128184-08"][aria-selected="true"]');
      const photo = detail.locator('.fd-img');
      const verifyPeripera = async () => {
        await selected.waitFor();
        assert.equal(await detail.locator('.fd-name').textContent(), '잉크 더 벨벳');
        assert.equal(await photo.getAttribute('src'), 'images/product-flow/detail-peripera-08.png');
        assert.ok(await photo.evaluate(async (img) => { await img.decode(); return img.naturalWidth > 0; }));
        assert.equal(await detail.locator('.fd-here strong').textContent(), '4개');
        assert.equal(await detail.locator('.fd-available').textContent(), '구매 가능');
        assert.deepEqual(await detail.locator('.fd-near-r').evaluateAll((rows) => rows.map((row) =>
          [row.querySelector('strong').textContent, row.querySelector('b').textContent])), [
          ['올리브영 역앞점', '7개'],
          ['올리브영 중앙로점', '2개'],
          ['올리브영 시청점', '9개'],
        ]);
        await pg.waitForFunction(() => window.tookLipHex === '#DF0A38');
      };
      await verifyPeripera();
      await pg.waitForFunction(() => getComputedStyle(document.querySelector('.fd-body')).opacity === '1');
      const shadeGrid = await detail.locator('.fd-grid').evaluate((grid) => {
        const [first, second] = grid.children;
        const swatch = first.querySelector('i');
        const { backgroundClip, paddingLeft } = getComputedStyle(swatch);
        return [grid.offsetWidth, grid.offsetHeight, swatch.offsetWidth, swatch.offsetHeight,
          second.offsetLeft - first.offsetLeft, backgroundClip, paddingLeft];
      });
      assert.deepEqual(shadeGrid, [774, 143, 96, 96, 113, 'content-box', '6px']);
      await assertTypeface(pg, '.fd-chip[aria-selected="true"] .fd-shade-label > strong', 'Noto Sans KR', '700', '17px');
      await assertTypeface(pg, '.fd-chip[aria-selected="true"] .fd-shade-label > span', 'Noto Sans KR', '500', '14px');
      if (SHOTS) await pg.screenshot({ path: `${SHOTS}/06-booth-peripera.png` });
      const boothShades = await detail.locator('.fd-chip[data-id]').evaluateAll((chips) =>
        chips.map((chip) => chip.dataset.id));
      assert.equal(boothShades.length, 7);
      for (const id of boothShades) {
        await detail.locator(`[data-id="${id}"]`).click();
        assert.match(await detail.locator('.fd-here strong').textContent(), /^[1-9]\d*개$/);
      }
      await detail.locator('.fd-close').click();
      await detail.waitFor({ state: 'hidden' });
      const recs = pg.locator('#rec-list .card[data-product-id]');
      await recs.nth(1).waitFor();
      assert.equal(await recs.first().getAttribute('data-product-id'), 'OY-A000000128184-08');
      assert.equal(await pg.locator('#rec-list [data-product-id^="OY-A000000128184"]').count(), 1);
      assert.equal(await pg.locator('#fc-nfc-test').count(), 0);
    } finally { await pg.close(); }
  });

  await step('NFC 태그: 시험 태그 → 인식했어요 → 입술에 바로 → 자세히 보기(호수) → 호수 바꾸기 → 닫으면 비슷한 립 목록, 등록 안 된 태그는 지어내지 않음', async () => {
    const pg = await freshTab('nfc');
    try {
      await pg.goto(BASE + '/palette.html');
      await pg.waitForFunction(() => typeof window.tookNfc === 'function' && 'tookLipHex' in window);
      await pg.waitForTimeout(500);
      assert.equal(await pg.evaluate(() => window.tookLipHex), null, '태그 전에는 맨입술');
      await pg.evaluate(() => window.tookNfc('TEST0001'));
      await pg.waitForSelector('#nfc-modal[data-state="hit"]:not([hidden])', { timeout: 8000 });
      await pg.waitForFunction(() => !!window.tookLipHex, null, { timeout: 3000 }); // 인식하는 순간 입술에
      await pg.waitForSelector('section.fd:not([hidden]) .fd-chip', { timeout: 10000 }); // 2.2초 뒤 자세히 보기 + 실제 호수
      const before = await pg.evaluate(() => window.tookLipHex);
      const chips = pg.locator('section.fd .fd-chip');
      assert.ok((await chips.count()) > 1, '호수가 여러 개');
      await chips.nth(1).click();
      await pg.waitForFunction((b) => window.tookLipHex && window.tookLipHex !== b, before, { timeout: 3000 }).catch(async () => {
        // 첫 호수를 바르고 있었다면 두 번째 호수 색이 같을 수도 있어 다른 칸으로 한 번 더
        await chips.nth(2).click();
        await pg.waitForFunction((b) => window.tookLipHex !== b, before, { timeout: 3000 });
      });
      await pg.click('section.fd .fd-close');
      await pg.waitForSelector('section.fd', { state: 'hidden' });
      assert.equal(await pg.getAttribute('#stage', 'data-mode'), 'recs', '닫으면 이 색과 비슷한 립 목록');
      await pg.waitForSelector('#rec-list .card[data-product-id]', { timeout: 8000 });
      // 등록 안 된 태그: 제품을 지어내지 않는다 (입술 색 그대로, 상세 안 열림)
      const worn = await pg.evaluate(() => window.tookLipHex);
      await pg.evaluate(() => window.tookNfc('ZZZZ99999999'));
      await pg.waitForFunction(() => document.querySelector('#nfc-modal[data-state="unknown"]:not([hidden]), #nw[data-state="unknown"]:not([hidden])'), null, { timeout: 8000 });
      assert.equal(await pg.evaluate(() => window.tookLipHex), worn, '모르는 태그는 입술 색을 바꾸지 않는다');
      assert.equal(await pg.locator('section.fd:not([hidden])').count(), 0, '모르는 태그로 상세가 열리지 않는다');
    } finally { await pg.close(); }
  });
}

await step('자동꺼짐: 조작이 없으면 See You Soon 안내 → 누르면 계속 / 0초면 고른 색을 지우고 처음 화면', async () => {
  const pg = await freshTab('idle', { idleSeconds: 10 }); // 10초 = 기기별로 줄일 수 있는 가장 짧은 값
  try {
    await pg.goto(BASE + '/palette.html');
    await pg.waitForFunction(() => window.tookFind);
    await pg.evaluate(() => window.tookFind.spinTo(window.tookFind.rot() - 2 * window.tookFind.SEG, 0)); // 손님이 색을 골랐다
    await pg.waitForFunction(() => !!sessionStorage.getItem('took.fcSel'));
    await pg.waitForSelector('.idle-overlay', { timeout: 14000 });
    await assertTypeface(pg, '.idle-num', 'Inter', '200', '160px');
    await assertTypeface(pg, '.idle-keep', 'Noto Sans KR', '700', '26px');
    await pg.mouse.click(400, 640); // 아무 곳이나 누르면 계속
    await pg.waitForSelector('.idle-overlay', { state: 'detached', timeout: 3000 });
    assert.ok(await pg.evaluate(() => !!sessionStorage.getItem('took.fcSel')), '계속 쓰면 고른 색이 남는다');
    await pg.waitForSelector('.idle-overlay', { timeout: 14000 }); // 다시 가만히 → 안내 → 10초 뒤 초기화
    await pg.waitForURL(/\/(index\.html)?(\?.*)?$/, { timeout: 14000 });
    assert.equal(await pg.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('took.') && k !== 'took.__langSet').join(',')), '', '고른 색·언어를 모두 지운다');
  } finally { await pg.close(); }
});

await step('네 언어(한·영·중·일): 거울 화면 문구가 그 언어로 바뀌고 키 이름이 그대로 보이지 않음, 가로 넘침 없음', async () => {
  const subs = {};
  for (const lang of ['ko', 'en', 'zh', 'ja']) {
    const pg = await freshTab('lang-' + lang, { lang });
    try {
      await pg.goto(BASE + '/palette.html');
      await pg.waitForFunction(() => window.tookFind);
      assert.equal(await pg.evaluate(() => document.documentElement.lang), lang === 'zh' ? 'zh-CN' : lang, `${lang}: <html lang>`);
      subs[lang] = (await pg.textContent('.fc-sub')).trim();
      // 시트를 열어 추천 카드 문구까지
      await pg.click('#fc-sbtn');
      await pg.waitForSelector('#rec-list .card[data-product-id]', { timeout: 8000 });
      const text = await pg.evaluate(() => document.body.innerText);
      const rawKeys = text.match(/\b(?:fc|pal|lip|card|st|tg|nw|idle|nav|texture|lang|bk)\.[a-zA-Z]{2,}\b/g) || [];
      assert.deepEqual(rawKeys, [], `${lang}: 번역 없이 키 이름이 보인다`);
      const overX = await pg.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(overX <= 0, `${lang}: 가로 넘침 ${overX}px`);
      if (SHOTS) await pg.screenshot({ path: `${SHOTS}/lang-${lang}-recs.png` });
    } finally { await pg.close(); }
  }
  assert.equal(new Set(Object.values(subs)).size, 4, '네 언어의 부제목이 서로 달라야 한다: ' + JSON.stringify(subs));
});

await step('관리자: 시작 화면을 5초 길게 누르면 관리자 화면, 짧게 누르면 안 열림', async () => {
  // 길게 누르기는 진짜 손가락 터치(touchstart)로만 잰다 (touch-calib.js longPress). 그래서 터치 화면 탭에서 CDP 로 손가락을 댄다
  const tctx = await browser.newContext({ viewport: KIOSK, hasTouch: true });
  await stubStaticBasket(tctx);
  const pg = await tctx.newPage();
  watch(pg, 'admin');
  const cdp = await tctx.newCDPSession(pg);
  const touch = (type) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: 400, y: 300 }] });
  try {
    await pg.goto(BASE + '/');
    await pg.waitForTimeout(600);
    await touch('touchStart');
    await pg.waitForTimeout(1500);
    await touch('touchEnd');
    await pg.waitForTimeout(800);
    assert.ok(!/admin/.test(pg.url()), '1.5초는 안 열린다');
    await pg.goto(BASE + '/');
    await pg.waitForTimeout(600);
    await touch('touchStart');
    await pg.waitForURL(/admin(\.html)?/, { timeout: 8000 });
    await touch('touchEnd').catch(() => {});
  } finally { await tctx.close(); }
});

if (STATIC) {
  await step('정적 모드: 서버 API 요청 없음', async () => {
    // 카드 담기 서버(Render) 깨우기 요청(basket.js keepAwake, PING0000)은 원래 있는 요청이라 뺀다. 그 밖의 /api/ 요청은 없어야 한다
    const own = apiRequests.filter((u) => !u.startsWith('https://took-y6rn.onrender.com/api/basket'));
    assert.deepEqual(own, [], '서버 API 요청: ' + own.join(' '));
  });
}

await step('콘솔 오류 없음', async () => {
  assert.deepEqual(consoleErrors, []);
});

await browser.close();
server.close();

for (const r of results) console.log(r.join("  "));
if (consoleErrors.length) console.log("콘솔 오류:\n" + consoleErrors.join("\n"));
const failed = results.filter((r) => r[0] === 'FAIL').length;
console.log(`\n[${STATIC ? '정적 모드' : '서버 모드'}] ${results.length - failed}/${results.length} 통과`);
process.exit(failed ? 1 : 0);
