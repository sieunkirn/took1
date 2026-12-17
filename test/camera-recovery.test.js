import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function runBrowserScript(file, bindings) {
  const url = new URL(`../public/js/${file}`, import.meta.url);
  // Execute the browser code with its imported dependencies replaced by test bindings.
  const script = readFileSync(url, 'utf8').replace(/^import [^\n]+/gm, '').replace(/^export /gm, '');
  vm.runInNewContext('"use strict";\n' + script, bindings, { filename: file, lineOffset: -1 });
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function fakeUsbBridge() {
  const camera = fakeCamera();
  const frames = [];
  const frameTimeouts = [];
  const mediaDevices = { enumerateDevices: async () => [], getUserMedia: async () => assert.fail('USB 웹캠 경로를 사용해야 한다') };
  let stopCount = 0;
  let release;
  runBrowserScript('uvc-bridge.js', {
    window: { TookUvc: {
      status: () => JSON.stringify({ device: true, streaming: true }),
      start() {},
      stop() { stopCount++; },
    } },
    navigator: { mediaDevices },
    document: { createElement: () => ({
      getContext: () => ({ drawImage() {} }),
      captureStream: () => camera.stream,
    }) },
    console: { info() {} },
    performance,
    createImageBitmap: async () => ({ width: 640, height: 480 }),
    fetch() {
      const frame = deferred();
      frames.push(frame);
      return frame.promise;
    },
    sleep() {
      const frameTimeout = deferred();
      frameTimeouts.push(frameTimeout);
      return frameTimeout.promise;
    },
    setInterval() {},
    setTimeout(callback) { release = callback; },
    clearTimeout() { release = undefined; },
  });
  return {
    open: () => mediaDevices.getUserMedia({ video: true }),
    stops: () => stopCount,
    frames,
    frameTimeouts,
    runRelease() {
      const callback = release;
      release = undefined;
      callback?.();
    },
  };
}

test('USB 웹캠 첫 영상이 오지 않으면 재시도 가능한 오류를 내고 네이티브 연결을 정리한다', async () => {
  const bridge = fakeUsbBridge();
  const opening = bridge.open();
  bridge.frameTimeouts[0].resolve();
  await assert.rejects(opening, { name: 'NotReadableError' });
  bridge.runRelease();
  assert.equal(bridge.stops(), 1, '실패한 요청도 네이티브 연결을 정리한다');
  bridge.frames[0].resolve({ status: 204 });
});

test('USB 웹캠 열기 실패가 동시에 진행 중인 다른 요청의 네이티브 연결을 끊지 않는다', async () => {
  const bridge = fakeUsbBridge();
  const first = bridge.open();
  const second = bridge.open();

  bridge.frameTimeouts[0].resolve();
  await assert.rejects(first, { name: 'NotReadableError' });
  bridge.runRelease();
  assert.equal(bridge.stops(), 0, '첫 영상을 기다리는 다른 요청이 있으면 카메라를 유지한다');
  bridge.frames[0].resolve({ status: 204 });

  bridge.frames[1].resolve({ status: 200, headers: { get: () => '1' }, blob: async () => ({}) });
  const stream = await second;
  stream.getVideoTracks()[0].stop();
  bridge.runRelease();
  assert.equal(bridge.stops(), 1, '마지막 연결이 종료되면 카메라를 정리한다');
  bridge.frames[2].resolve({ status: 204 });
});

function fakeCamera() {
  let stopCount = 0;
  const track = new EventTarget();
  track.getSettings = () => ({ deviceId: 'usb', width: 640, height: 480 });
  track.stop = () => { stopCount++; };
  const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
  return { track, stream, stops: () => stopCount };
}

test('이전 카메라 요청이 늦게 끝나도 새 스트림을 유지하고 화면을 나갈 때 정리한다', async () => {
  const old = fakeCamera();
  const current = fakeCamera();
  const oldZoom = deferred();
  const window = new EventTarget();
  const retry = new EventTarget();
  const state = { gen: 0, tracker: null };
  const video = { readyState: 0, play: async () => {} };
  const classList = { add() {}, remove() {} };
  const streams = [old.stream, current.stream];
  const nextTurn = () => new Promise(setImmediate);

  runBrowserScript('lip-camera.js', {
    $: (id) => id === 'cam-retry' ? retry : { classList },
    window,
    addEventListener: window.addEventListener.bind(window),
    document: new EventTarget(),
    navigator: { mediaDevices: { getUserMedia: async () => streams.shift() } },
    console: { info() {}, warn() {} },
    performance,
    HTMLVideoElement: class {},
    setTimeout() {},
    clearTimeout() {},
    setInterval() {},
    requestAnimationFrame() {},
    video,
    view: { classList },
    state,
    STALL_MS: 4000,
    getCamSettings: () => ({ deviceId: 'usb' }),
    videoConstraints: () => ({}),
    widestZoom: (track) => track === old.track ? oldZoom.promise : 'default',
    stopStream: (stream) => stream?.getTracks().forEach((track) => track.stop()),
    filmMode: () => false,
    trackerInWorker: () => false,
    tr: (key) => key,
    setGuide() {},
    showError() {},
    setPlaceholder() {},
    applyCameraLock() {},
  });

  await nextTurn(); // 첫 요청을 줌 설정에서 대기시킨 뒤 다시 연결한다.
  retry.dispatchEvent(new Event('click'));
  await nextTurn();
  assert.equal(video.srcObject, current.stream, '새 스트림이 먼저 연결된다');
  oldZoom.resolve('default');
  await nextTurn();
  assert.equal(old.stops(), 1, '늦게 도착한 스트림은 정리한다');
  assert.equal(state.stream, current.stream, '현재 스트림 참조는 새 연결을 유지한다');
  assert.equal(video.srcObject, current.stream);
  assert.equal(current.stops(), 0);

  window.dispatchEvent(new Event('pagehide'));
  assert.equal(current.stops(), 1, '화면을 나가면 현재 연결을 정리한다');
  assert.equal(video.srcObject, null);
});
