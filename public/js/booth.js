import { BOOTH_URL, boothKey, boothRequest, receiveBooth, selectBooth } from './booth-receiver.js';
import { connectBooth } from './booth-live.js';

const byId = (id) => document.getElementById(id);
const apk = location.origin === 'https://appassets.androidplatform.net';
const tablet = apk || new URLSearchParams(location.search).get('screen') === 'tablet';
const api = apk ? new URL('api/booth', BOOTH_URL).href : 'api/booth';
const cutoutOf = (product) => `images/product-detail/${product.id.replace(/^OY-/, '')}.png`;
const priceText = (price) => Number.isFinite(price) ? price.toLocaleString('ko-KR') + '원' : '';
const options = byId('options');
const status = byId('status');
const code = tablet ? '' : location.hash.slice(1);
const operator = /^[a-f0-9]{12}$/.test(code);
let shown = 0;
let expected = 0;
let rendered = null;
let busy = false;
let sending = false;
let live;

function showProduct(product) {
  byId('waiting').hidden = Boolean(product);
  byId('card').hidden = !product;
  if (!product) return;
  const photo = byId('photo');
  const image = cutoutOf(product);
  photo.hidden = !image;
  if (image) photo.src = image;
  byId('brand').textContent = product.brand;
  byId('name').textContent = product.name;
  byId('details').textContent = priceText(product.price);
  byId('close-detail').focus({ preventScroll: true });
}

function updateControls(state) {
  if (state.online && rendered?.online && (
    state.revision < rendered.revision
    || (state.revision === rendered.revision && state.shown < rendered.shown)
  )) return;
  rendered = state;
  if (!options.childElementCount) {
    state.products.forEach((product, index) => {
      if (!product) return;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'product';
      button.dataset.slot = index + 1;
      button.setAttribute('aria-label', `${index + 1}번 ${product.name}`);
      const image = document.createElement('img');
      image.alt = '';
      image.src = `images/booth-products/${product.id.replace(/^OY-/, '')}.png`;
      const number = document.createElement('span');
      number.className = 'product-number';
      number.textContent = `${index + 1}번`;
      button.append(image, number);
      options.append(button);
    });
  }
  for (const button of options.children) {
    button.setAttribute('aria-disabled', String(!state.online));
    button.setAttribute('aria-pressed', String(Number(button.dataset.slot) === state.slot));
  }
  options.hidden = false;
  showConnection(state.online);
}

function showConnection(online, help = '') {
  const message = online ? '● 태블릿 연결됨' : '○ 태블릿 연결 대기 중';
  if (status.textContent !== message) status.textContent = message;
  status.dataset.online = String(online);
  const retry = byId('retry-connection');
  const hint = byId('connection-help');
  retry.hidden = online;
  hint.hidden = online || !help;
  if (!online && hint.textContent !== help) hint.textContent = help;
}

async function poll(manual = false) {
  if (!code || busy || sending || (!manual && live?.ready) || document.hidden) return;
  busy = true;
  const retry = byId('retry-connection');
  if (manual) retry.disabled = true;
  try {
    const state = await boothRequest(api, { code });
    if (!sending && (manual || !live?.ready) && (!state.online || state.revision >= expected)) updateControls(state);
  } catch (error) {
    if (!sending && (manual || !live?.ready)) {
      showConnection(false, '이 휴대폰의 인터넷 연결을 확인한 뒤 다시 시도해 주세요.');
      for (const button of options.children) button.setAttribute('aria-disabled', 'true');
    }
  } finally {
    busy = false;
    retry.disabled = false;
  }
}

document.body.dataset.mode = tablet ? 'tablet' : operator ? 'operator' : 'phone';
byId(tablet ? 'tablet-link' : 'phone-link').setAttribute('aria-current', 'page');
byId('title').hidden = !tablet;
if (tablet) byId('title').textContent = '제품 표시';
if (apk) {
  byId('phone-link').hidden = true;
  byId('tablet-link').hidden = true;
  byId('admin-link').hidden = false;
} else if (operator) {
  byId('phone-link').parentElement.hidden = true;
}

if (tablet) {
  const remote = receiveBooth({
    api,
    key: boothKey,
    onReady(code) {
      const operatorLink = byId('operator-link');
      operatorLink.href = new URL('booth.html#' + code, location.href);
      operatorLink.hidden = apk;
    },
    onSelection(product, revision) {
      showProduct(product);
      shown = revision;
    },
    onConnected() { status.textContent = ''; },
    onError() { status.textContent = '시연 서버에 다시 연결하는 중이에요. 인터넷 연결을 확인해 주세요.'; },
  });
  byId('close-detail').addEventListener('click', () => {
    showProduct(null);
    remote.reset(shown)?.catch(() => {});
  });
} else {
  if (operator) {
    status.textContent = '태블릿 연결 확인 중…';
    live = connectBooth(api, { code }, updateControls);
    poll();
  } else {
    status.textContent = '갤럭시탭에서 휴대폰용 운영 링크를 다시 열어 주세요.';
  }
  byId('retry-connection').addEventListener('click', () => poll(true));
  options.addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-slot]');
    if (!button || button.getAttribute('aria-disabled') === 'true' || sending) return;
    sending = true;
    try {
      const state = await selectBooth(api, { code }, live, Number(button.dataset.slot));
      expected = Math.max(expected, state.revision);
      updateControls(state);
    } catch {
      for (const option of options.children) option.setAttribute('aria-disabled', 'true');
      showConnection(false, '제품을 보내지 못했어요. 연결을 다시 확인해 주세요.');
    } finally {
      sending = false;
    }
  });
  setInterval(poll, 700);
}
