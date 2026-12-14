// 900×1440 시작 화면. 무음 영상 → 시작 안내(터치하면 거울), ?step=4 는 버튼 화면.
import { store } from './common.js';
import { t, htmlLang, langSwitch } from './i18n.js';
import { REDUCE_MOTION as reduce } from './motion.js';
import { fitStage } from './ui-stage.js';
import { listenNfc } from './nfc.js';

document.documentElement.lang = htmlLang(); // 홈은 applyI18n 을 부르지 않아 <html lang> 을 직접 맞춘다
try { sessionStorage.removeItem('took.homeSkipIntro'); } catch { /* 저장 불가 환경 */ }

const stage = document.getElementById('stage');
fitStage(stage);
stage.innerHTML = `<div class="hs-product" aria-hidden="true">
    <img class="hs-product-still" src="images/home-intro/poster.jpg" alt="">
    <video class="hs-video hs-product-video" src="videos/home-intro.mp4" muted playsinline preload="none" tabindex="-1"></video>
  </div>
  <div class="hs-dim" aria-hidden="true"></div>
  <div class="hs-logo" role="img" aria-label="TOOK">
    <img src="images/figma-home/took-logo.svg" alt="">
    <img class="hs-logo-glow" src="images/figma-home/took-logo-glow.svg" alt="">
  </div>
  <p class="hs-tap" aria-hidden="true">${t('home.tap')}</p>
  <div class="hs-pointer-ripple" aria-hidden="true">
    <img class="hs-pointer-dot" src="images/figma-home/touch-dot.svg" alt="">
    <img class="hs-pointer-ring" src="images/figma-home/touch-ring.svg" alt="">
    <img class="hs-pointer-dot-glow" src="images/figma-home/touch-dot-glow.svg" alt="">
    <img class="hs-pointer-ring-glow" src="images/figma-home/touch-ring-glow.svg" alt="">
  </div>
  <nav class="hs-menu">
    <button type="button" class="hs-mb hs-mb-mirror" data-go="scan"><i class="hs-mb-glow" aria-hidden="true"></i><i class="hs-mb-track" aria-hidden="true"></i><i class="hs-mb-knob" aria-hidden="true"></i><img src="images/home-menu/ico-scan.svg" width="36.0482" height="34.8636" alt="" draggable="false"></button>
    <button type="button" class="hs-mb hs-mb-nfc" data-go="nfc"><i class="hs-mb-glow" aria-hidden="true"></i><i class="hs-mb-track" aria-hidden="true"></i><i class="hs-mb-knob" aria-hidden="true"></i><img src="images/home-menu/ico-nfc.svg" width="33.0483" height="31.8636" alt="" draggable="false"></button>
  </nav>
  <p class="sr-only" id="hs-help"></p>`;
// 언어 네 칸 (2026-11-27): 3번 'Tap The Screen' 화면 오른쪽 위. 여기를 누른 것은 '화면 누르기'(거울로 넘어가기)로 치지 않는다
// 언어를 바꿔도 화면을 다시 열지 않는다 (2026-11-27 "깜빡임 없이"): 영상·로고는 그대로 두고 글자만 그 자리에서 바꾼다 (applyLang)
const langs = langSwitch('hs-langs', { onChange: () => applyLang(true) });
for (const ev of ['pointerdown', 'pointerup']) langs.addEventListener(ev, (e) => e.stopPropagation());
stage.append(langs);
const productVideo = stage.querySelector('.hs-product-video');
productVideo.addEventListener('playing', () => productVideo.classList.add('is-playing'));
productVideo.addEventListener('error', () => productVideo.classList.remove('is-playing'));
productVideo.addEventListener('ended', () => {
  if (step === 1 && !leaving) go(3);
});
const menu = stage.querySelector('.hs-menu');
// 지금 언어로 글자 맞추기. fade = 언어를 바꿨을 때: 'Tap The Screen' 문구가 살짝 사라졌다가 새 글자로 나타난다
const tapText = stage.querySelector('.hs-tap');
function applyLang(fade = false) {
  document.documentElement.lang = htmlLang();
  menu.setAttribute('aria-label', t('home.choose'));
  stage.querySelector('.hs-mb-mirror').setAttribute('aria-label', t('home.toPalette'));
  stage.querySelector('.hs-mb-nfc').setAttribute('aria-label', t('home.toTag'));
  stage.querySelector('#hs-help').textContent = t('home.tapToStart');
  const next = t('home.tap');
  if (!fade || reduce || !tapText.animate) { tapText.textContent = next; return; }
  tapText.getAnimations().forEach((a) => a.cancel());
  tapText.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, easing: 'ease-in', fill: 'forwards' }).finished.then((a) => {
    tapText.textContent = next;
    a.cancel();
    tapText.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'ease-out' });
  }).catch(() => { tapText.textContent = t('home.tap'); });
}
applyLang();

// 첫 영상의 재생 시간을 확보하고, 로딩이 지연돼도 다음 장면으로 넘어간다.
const PRODUCT_MS = 5250;
const TAP_START_DELAY = 280;
let step = 0;
let menuAt = 0; // 4번이 열린 시각: 3번을 누른 그 손가락이 바로 버튼을 누르지 않게
let autoTimer = null;
let pointerRippleTimer = null;
function go(n, { instant = false } = {}) {
  clearTimeout(autoTimer);
  step = n;
  stage.classList.toggle('hs-instant', instant || reduce);
  stage.dataset.step = String(n);
  if (!instant && !reduce) {
    stage.classList.remove('hs-entering');
    void stage.offsetWidth;
    stage.classList.add('hs-entering');
    setTimeout(() => stage.classList.remove('hs-entering'), 1400);
  } else {
    stage.classList.remove('hs-entering');
  }
  if (instant || reduce) requestAnimationFrame(() => requestAnimationFrame(() => stage.classList.remove('hs-instant')));
  if (n === 1 && !reduce) {
    productVideo.currentTime = 0;
    productVideo.play().catch(() => {}); // 재생할 수 없으면 첨부 영상의 정지 화면을 표시한다.
  } else {
    productVideo.pause();
  }
  if (n === 1) {
    autoTimer = setTimeout(() => go(3), PRODUCT_MS);
  }
  if (n === 4) menuAt = performance.now();
}
// 화면을 터치하면 어느 시작 장면에서든 원형 애니메이션 뒤 거울로 넘어간다.
// 키보드 입력은 영상에서 시작 안내로 넘어가고, 다시 누르면 거울을 연다.
// 예전(2026-11-21)엔 4번 버튼 화면(거울·NFC)으로 갔다. 4번 화면 코드는 남겨 둠 (?step=4 로만 보인다)
function next() {
  if (leaving) return;
  if (step === 1) go(3);
  else if (step === 3) beginTapTransition();
}
function showTapRipple(x, y) {
  stage.style.setProperty('--touch-x', `${x}px`);
  stage.style.setProperty('--touch-y', `${y}px`);
  const ripple = stage.querySelector('.hs-pointer-ripple');
  ripple.classList.remove('is-active');
  void ripple.offsetWidth;
  ripple.classList.add('is-active');
  clearTimeout(pointerRippleTimer);
  pointerRippleTimer = setTimeout(() => ripple.classList.remove('is-active'), reduce ? 160 : 1200);
}
function beginTapTransition() {
  if (leaving) return;
  const ripple = stage.querySelector('.hs-pointer-ripple');
  if (!ripple.classList.contains('is-active')) showTapRipple(450, 720);
  leaving = true;
  clearTimeout(autoTimer);
  stage.classList.add('hs-tap-transition');
  setTimeout(() => start('scan'), reduce ? 120 : TAP_START_DELAY);
}
stage.addEventListener('pointerup', () => {
  if (step >= 1 && step <= 3) beginTapTransition();
  else next();
});
stage.addEventListener('pointerdown', (e) => {
  if (e.target.closest('.hs-menu, .hs-langs')) return;
  if (step < 1 || step > 3 || leaving) return;
  const bounds = stage.getBoundingClientRect();
  showTapRipple((e.clientX - bounds.left) * 900 / bounds.width, (e.clientY - bounds.top) * 1440 / bounds.height);
});
stage.addEventListener('pointercancel', () => {
  if (step >= 1 && step <= 3 && !leaving) stage.querySelector('.hs-pointer-ripple').classList.remove('is-active');
});
document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && step < 4) { e.preventDefault(); next(); }
});

// ---------- 4번 버튼 (?step=4 로만 보인다): 1 거울 · 2 NFC ----------
// 톡 누르거나, 손잡이를 오른쪽으로 끌어서 연다 (스위치). 끝까지의 60% 넘게 끌고 놓으면 열리고, 덜 끌면 제자리로 돌아간다
const KNOB_RUN = 153.48; // 손잡이가 움직이는 거리 (무대 px, took-ui.css .hs-mb.is-on 과 같은 값)
const OPEN_AT = 0.6;
let leaving = false;
let drag = null; // { btn, id, x0, dx, moved }
const menuReady = () => step === 4 && !leaving && performance.now() - menuAt >= 350;
function openBtn(btn) {
  if (leaving) return;
  leaving = true;
  btn.classList.remove('is-drag');
  btn.style.removeProperty('--drag');
  btn.classList.add('is-on'); // 스위치처럼 손잡이가 오른쪽 끝으로 미끄러진 뒤 다음 화면
  setTimeout(() => start(btn.dataset.go), reduce ? 0 : 450);
}
menu.addEventListener('pointerdown', (e) => {
  const btn = e.target.closest('.hs-mb');
  if (!btn || !menuReady() || drag) return;
  // 무대는 창 크기에 맞게 줄어 있어 화면 px → 무대 px 로 바꿔 쓴다
  drag = { btn, id: e.pointerId, x0: e.clientX, k: btn.getBoundingClientRect().width / 333.24, dx: 0, moved: false };
  try { btn.setPointerCapture(e.pointerId); } catch { /* 지원하지 않는 환경 */ }
});
menu.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const dx = Math.max(0, Math.min(KNOB_RUN, (e.clientX - drag.x0) / drag.k));
  if (!drag.moved && Math.abs(e.clientX - drag.x0) < 8) return; // 살짝 흔들린 건 톡 누르기
  drag.moved = true;
  drag.dx = dx;
  drag.btn.classList.add('is-drag');
  drag.btn.style.setProperty('--drag', dx + 'px');
});
function endDrag(e, cancel = false) {
  if (!drag || e.pointerId !== drag.id) return;
  const { btn, dx, moved } = drag;
  drag = null;
  if (!moved) { if (!cancel) openBtn(btn); return; } // 톡 누르기
  btn.classList.remove('is-drag'); // 놓으면 transition 으로 끝까지 가거나 제자리로
  if (!cancel && dx >= KNOB_RUN * OPEN_AT) openBtn(btn);
  else btn.style.removeProperty('--drag');
}
menu.addEventListener('pointerup', (e) => endDrag(e));
menu.addEventListener('pointercancel', (e) => endDrag(e, true));
// 키보드(Enter·Space)로 누를 때 (마우스·터치는 pointerup 에서 처리)
menu.addEventListener('click', (e) => {
  const btn = e.target.closest('.hs-mb');
  if (e.detail === 0 && btn && menuReady()) openBtn(btn);
});

// ---------- NFC 태그 (2026-11-18): 홈 어느 단계에서든 립 제품을 리더기에 대면 팔레트로 넘어가 그 제품 색을 바로 바른다 ----------
// 찾기·안내(등록되지 않은 태그 포함)는 팔레트가 한다: 읽은 번호를 took.pendingTag 에 넘긴다 (palette.js)
listenNfc((code) => {
  if (leaving) return;
  try { sessionStorage.setItem('took.pendingTag', code); } catch { /* 저장 불가 환경: 팔레트만 열린다 */ }
  leaving = true;
  clearTimeout(autoTimer);
  store.remove('navCurrent.palette.html');
  location.href = 'palette.html';
});

// ---------- 다음 화면으로 ----------
// 시작 로고가 Find Your Color 화면 위 가운데 로고 자리로 줄어들며 넘어간다.
const SMALL_LOGO = { left: 345.83, top: 64, k: 207 / 612 };
function start(where) {
  // NFC: 거울로 가서 태그를 기다린다 (팔레트가 took.nfcWait 를 보고 '제품을 태그해 주세요' 안내를 띄움)
  if (where === 'nfc') { try { sessionStorage.setItem('took.nfcWait', '1'); } catch { /* 저장 불가 환경 */ } }
  store.remove('navCurrent.palette.html');
  try { sessionStorage.setItem('took.enterFx', '1'); } catch { /* 저장 불가 환경: 팔레트는 그냥 열린다 */ }
  if (reduce) { location.href = 'palette.html'; return; }
  stage.classList.add('hs-leaving');
  const logo = stage.querySelector('.hs-logo');
  // 현재 보이는 자리에서 출발해 팔레트 로고에 맞춘다 (transform-origin 0 0).
  const cs = getComputedStyle(logo);
  const dx = SMALL_LOGO.left - parseFloat(cs.left);
  const dy = SMALL_LOGO.top - parseFloat(cs.top);
  const from = cs.transform; // 지금 보이는 자리 그대로
  logo.style.transition = 'none';
  logo.animate([
    { transform: from === 'none' ? 'translate(0px, 0px)' : from },
    { transform: `translate(${dx}px, ${dy}px) scale(${SMALL_LOGO.k})` },
  ], { duration: 650, easing: 'cubic-bezier(.65,0,.35,1)', fill: 'forwards' });
  setTimeout(() => {
    // 키오스크 틀(kiosk.html) 안이면 페이지가 바뀌는 동안 틀이 같은 자리에 로고를 붙잡아 둔다 (팔레트가 그려지기 전 검은 깜빡임 막기)
    try { if (window.parent !== window) window.parent.tookHold?.(true); } catch { /* 틀 밖 */ }
    location.href = 'palette.html';
  }, 700);
}

// 언어를 바꿔 다시 열렸으면(took.homeFx) 바로 3번(Tap The Screen) 화면, 그 밖에(처음·초기화·로고) 1번부터
let arrive = false;
try {
  arrive = !!sessionStorage.getItem('took.homeFx');
  sessionStorage.removeItem('took.homeFx');
} catch { /* 저장 불가 환경 */ }
const requestedStep = Number(new URLSearchParams(location.search).get('step'));
const want = requestedStep === 2 ? 3 : requestedStep;
go(want >= 1 && want <= 4 ? want : arrive || reduce ? 3 : 1);
window.tookHome = { go };
