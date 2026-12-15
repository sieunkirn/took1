// 제품을 화면에 보여 주는 부품: 이름·가격 표기, 거울 추천 카드.
import { shortName as koShortName } from '../lib/catalog.js';
import { t, isEn, brandOf, nameOf, shadeOf, displayName, priceText } from './i18n.js';
import { el } from './dom.js';
import { demoBadgeFor } from './demo.js';

// 화면에 보이는 제품 이름: 외국어 화면이면 그 언어 이름(없으면 영어, 영어도 없으면 한국어 이름), 한국어면 그대로
export const shortName = (p) => (isEn() ? `${brandOf(p)} ${nameOf(p)}` : koShortName(p));

export const won = priceText; // 한국어 '13,000원', 영어 '₩13,000'

// Figma 추천 목록의 사진은 동일한 카탈로그 제품에만 연결한다.
const FIGMA_CARD_LINES = new Set([
  'A000000128184', 'A000000158896', 'A000000216562', 'A000000212152', 'A000000207244',
  'A000000230581', 'A000000185265', 'A000000225046', 'A000000232145', 'A000001001712',
  'A000000181619', 'A000000249454', 'A000000185183', 'A000000164124', 'A000000178944',
  'A000000207056', 'A000000197104', 'A000000209309', 'A000000208254', 'A000000242874',
  'A000000228370',
]);

// 거울 추천 카드 (2026-11-28 사용자 요청: 카드 아무 곳이나 누르면 자세히 보기).
// 사진 · 브랜드 · 제품명 · 가격 / 지금 호수(색 점 + 이름) · '자세히 보기 ›' 안내 글자.
// 누르면 onDetail(지금 호수, 카드, 호수 바꾸기) — palette.js openDetail = 검정 전체 화면(호수 시트 + 재고 현황).
// 호수 바꾸기(s) = 상세에서 고른 호수를 카드의 '지금 호수'에 반영한다.
// (예전 '입술에 발라보기' 버튼·카드 안 호수 고르기·재고 줄·호수 보기 줄은 2026-11-24~28 화면 변경으로 빠졌다. 복구는 git 기록 dcdaafa)
export function tryOnCard(product, { onDetail }) {
  let current = product;
  const nowDot = el('i', { 'aria-hidden': 'true' });
  const nowName = el('span', { class: 'cur-shade-name' });
  const nowLine = el('div', { class: 'cur-shade-now' }, nowDot, nowName);
  const more = el('div', { class: 'more-shades more-detail' },
    el('span', { text: t('tg.more') }),
    el('img', { src: 'images/product-flow/card-chevron.svg', alt: '', draggable: 'false' }));
  function fitShadeLabel() {
    const label = shadeLabelOf(current);
    nowName.textContent = label;
    const prefix = current.shade_no ? `${current.shade_no} ` : '';
    if (prefix && label.startsWith(prefix) && nowName.clientWidth > 0 && nowName.scrollWidth > nowName.clientWidth) {
      nowName.textContent = label.slice(prefix.length);
    }
  }
  function renderNow() {
    const label = shadeLabelOf(current);
    nowLine.hidden = !label;
    nowDot.style.background = current.color_hex; // 호수 색은 실제 색 (CLAUDE.md 예외)
    nowName.textContent = label;
    requestAnimationFrame(fitShadeLabel);
  }
  const setShade = (s) => { current = s; renderNow(); };
  renderNow();
  const card = productCard(product);
  card.append(el('div', { class: 'cur-shade' }, nowLine, more));
  document.fonts?.ready.then(fitShadeLabel);
  card.classList.add('card-tap');
  card.setAttribute('role', 'button');
  card.tabIndex = 0;
  card.setAttribute('aria-label', `${t('tg.more')} · ${product.brand || ''} ${product.name || ''}`.trim());
  card.addEventListener('click', () => onDetail(current, card, setShade));
  card.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onDetail(current, card, setShade); } });
  return card;
}

/** 호수 이름: '04 피그피그' (화면 언어의 이름, 없으면 영어, 영어도 없으면 한국어 이름). 호수 레코드가 아닌 가상 제품은 shade_name 그대로 */
export const shadeLabelOf = shadeOf;

// 카드 몸통: 대표 사진 + '시연용' 배지 + 브랜드·제품명·가격 (1~3번째 줄 순서에 팔레트의 작은 카드 CSS 가 맞춰져 있다)
function productCard(product) {
  const rows = [
    [t('card.brand'), brandOf(product)],
    [t('card.name'), nameOf(product)],
    // 가격 숫자는 카드가 나타날 때 0에서 올라간다 (motion.js)
    [t('card.price'), Number.isFinite(Number(product.price)) && product.price !== null
      ? [el('span', { 'data-count': String(product.price), text: won(product.price) })]
      : (product.price == null ? t('detail.none') : won(product.price))], // 가격이 없는 테스트 제품은 '정보 없음'
  ];
  // 대표 이미지 자리: 모든 카드에 같은 크기로 두어 줄이 맞게 한다.
  // 이미지 주소가 없거나 불러오지 못하면(외부 사이트 이미지 차단 등) '이미지 준비 중' 자리로 바꾼다
  const noImage = () => el('div', { class: 'card-img card-img-empty', text: t('card.noImage') });
  const lineId = String(product.line || product.id).replace(/^OY-/, '');
  const src = FIGMA_CARD_LINES.has(lineId) ? `images/product-flow/card-${lineId}.png` : product.image_url;
  const image = src
    ? el('img', {
      class: 'card-img', src, alt: displayName(product), loading: 'lazy', referrerpolicy: 'no-referrer', draggable: 'false',
      onerror: (e) => e.target.replaceWith(noImage()),
    })
    : noImage();
  return el('div', { class: 'card', 'data-product-id': product.id },
    image,
    demoBadgeFor(product), // 시연용 제품이면 '시연용' 배지 (demo.js)
    el('dl', {}, rows.flatMap(([k, v]) => [el('dt', { text: k }), Array.isArray(v) ? el('dd', {}, ...v) : el('dd', { text: v })])));
}
