import { createServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { boothCode, boothState, validCode, validReceiver } from '../lib/handler.js';
import { liveStorage, products, runBooth } from '../lib/booth-state.js';

const server = createServer((_req, res) => {
  res.writeHead(liveStorage ? 426 : 503).end();
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
const APK_ORIGIN = 'https://appassets.androidplatform.net';
const ERROR_MESSAGE = '부스 실시간 연결에 접속할 수 없어요.';

server.on('upgrade', (request, socket, head) => {
  const origin = request.headers.origin;
  const host = request.headers.host;
  const allowed = !origin || origin === APK_ORIGIN || origin === 'https://took-booth.vercel.app'
    || origin === `https://${host}` || origin === `http://${host}`;
  if (!liveStorage || !allowed) {
    socket.end(liveStorage ? 'HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n' : 'HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
    return;
  }
  wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws));
});

wss.on('connection', (ws) => {
  let headers;
  let receiver;
  let unwatch;
  let last;
  let pending;
  let joining = false;
  let busy = false;
  let joiningTimer = setTimeout(() => ws.close(1008, 'Missing join'), 5000);
  let idleTimer;
  const send = (frame) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
  };
  const fail = (id, status, error) => send({ type: 'error', id, status, error });
  const sendState = (state) => {
    if (last && (state.revision < last.revision || (state.revision === last.revision && state.shown < last.shown))) return;
    if (!last || state.revision !== last.revision || state.shown !== last.shown || state.online !== last.online) {
      last = state;
      send({ type: 'state', state });
    }
  };
  const watch = (update) => {
    const state = boothState(update, products);
    if (joining) pending = state;
    else sendState(state);
  };
  const keepAlive = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => ws.close(1001, 'Idle'), 20000);
  };
  const snapshot = async (shown) => {
    const path = shown === undefined ? '/' : `/?shown=${shown}`;
    const result = await runBooth('GET', path, headers);
    if (result.status === 200) sendState(result.body);
    return result;
  };
  const join = async (frame) => {
    const code = frame.code;
    receiver = frame.receiver;
    if (!validCode(code) || (receiver !== undefined && (!validReceiver(receiver) || boothCode(receiver) !== code))) {
      fail(undefined, 403, '시연 연결 주소를 확인해 주세요.');
      ws.close(1008, 'Invalid credentials');
      return;
    }
    joining = true;
    unwatch = await liveStorage.watch(code, watch, () => ws.close(1012, 'Reconnect'));
    if (ws.readyState !== WebSocket.OPEN) { unwatch(); return; }
    headers = { 'x-booth-code': code, 'x-booth-receiver': receiver };
    let result = await snapshot();
    if (receiver && result.status === 404) {
      result = await runBooth('POST', '/?create', headers, {});
      if (result.status === 201) result = await snapshot();
    }
    if (!last) {
      fail(undefined, result.status, result.body.error);
      ws.close(1011, 'Join failed');
      return;
    }
    clearTimeout(joiningTimer);
    joiningTimer = undefined;
    joining = false;
    if (pending) sendState(pending);
    pending = undefined;
    keepAlive();
  };

  ws.on('error', () => {});
  ws.on('close', () => {
    clearTimeout(joiningTimer);
    clearTimeout(idleTimer);
    unwatch?.();
  });
  ws.on('message', async (raw, binary) => {
    let frame;
    try { frame = binary ? null : JSON.parse(raw.toString()); } catch { /* reject malformed messages */ }
    if (!frame || typeof frame !== 'object') return ws.close(1008, 'Invalid message');
    if (!joining && !headers && frame.type === 'join') {
      try { await join(frame); }
      catch { fail(undefined, 503, ERROR_MESSAGE); ws.close(1011, 'Join failed'); }
      return;
    }
    if (joining || !headers) return;
    if (frame.type === 'ping') {
      send({ type: 'pong' });
      keepAlive();
      if (!busy) {
        busy = true;
        try { await snapshot(); }
        catch { ws.close(1012, 'Reconnect'); }
        finally { busy = false; }
      }
      return;
    }
    try {
      if (frame.type === 'shown' && receiver && Number.isSafeInteger(frame.revision)) {
        await snapshot(frame.revision);
      } else if (frame.type === 'select') {
        const { id, slot, ifRevision } = frame;
        if (receiver && (slot !== 0 || !Number.isSafeInteger(ifRevision))) return fail(id, 403, '휴대폰에서 제품을 선택해 주세요.');
        const result = await runBooth('POST', '/', headers, { id, slot, ifRevision });
        if (result.status !== 200) return fail(id, result.status, result.body.error);
        send({ type: 'selected', id, state: result.body });
      }
    } catch {
      fail(frame.id, 503, ERROR_MESSAGE);
      ws.close(1012, 'Reconnect');
    }
  });
});

export default server;
