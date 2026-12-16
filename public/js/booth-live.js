const HANDSHAKE_MS = 2500;
const HEARTBEAT_MS = 4000;
const SILENCE_MS = 10_000;
const SELECT_MS = 1800;

const disconnected = () => Object.assign(new Error('실시간 연결이 끊겼어요.'), { retryHttp: true });

export function connectBooth(api, room, onState) {
  const endpoint = new URL(api, location.href);
  endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';
  endpoint.pathname = endpoint.pathname.replace(/\/booth$/, '/booth-live');

  let socket;
  let ready = false;
  let stopped = false;
  let reconnect;
  let connectionTimer;
  let heartbeat;
  let retries = 0;
  const pending = new Map();

  function disconnect(current) {
    if (!current || current !== socket) return;
    socket = null;
    ready = false;
    clearTimeout(connectionTimer);
    clearInterval(heartbeat);
    current.close();
    for (const request of pending.values()) request.fail(disconnected());
    if (!stopped && !document.hidden) scheduleReconnect();
  }

  function scheduleReconnect() {
    const delay = Math.min(1000 * 2 ** retries, 8000);
    retries = Math.min(retries + 1, 3);
    reconnect = setTimeout(open, delay);
  }

  function open() {
    if (socket || stopped || document.hidden || typeof WebSocket !== 'function') return;
    let current;
    try {
      current = new WebSocket(endpoint);
    } catch {
      scheduleReconnect();
      return;
    }
    socket = current;
    let heard = Date.now();
    connectionTimer = setTimeout(() => disconnect(current), HANDSHAKE_MS);
    current.addEventListener('open', () => {
      if (current !== socket) return;
      send({ type: 'join', ...room });
      heartbeat = setInterval(() => {
        if (Date.now() - heard > SILENCE_MS) disconnect(current);
        else send({ type: 'ping' });
      }, HEARTBEAT_MS);
    });
    current.addEventListener('message', ({ data }) => {
      if (current !== socket) return;
      let message;
      try { message = JSON.parse(data); } catch { return; }
      heard = Date.now();
      if (message.type === 'state' && message.state) {
        clearTimeout(connectionTimer);
        retries = 0;
        ready = true;
        onState(message.state);
      } else if (message.type === 'selected' && message.state) {
        pending.get(message.id)?.finish(message.state);
      } else if (message.type === 'error') {
        const error = Object.assign(new Error(message.error), { status: message.status, retryHttp: message.status >= 500 });
        if (message.id) pending.get(message.id)?.fail(error);
        else disconnect(current);
      }
    });
    current.addEventListener('close', () => disconnect(current));
    current.addEventListener('error', () => disconnect(current));
  }

  function send(message) {
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    try {
      socket.send(JSON.stringify(message));
      return true;
    } catch {
      disconnect(socket);
      return false;
    }
  }

  function onVisibility() {
    clearTimeout(reconnect);
    if (document.hidden) disconnect(socket);
    else open();
  }

  document.addEventListener('visibilitychange', onVisibility);
  open();
  return {
    get ready() { return ready; },
    shown(revision) { if (ready) send({ type: 'shown', revision }); },
    select(body) {
      if (!ready) return Promise.reject(disconnected());
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => disconnect(socket), SELECT_MS);
        const settle = (fn) => (value) => {
          clearTimeout(timer);
          pending.delete(body.id);
          fn(value);
        };
        const request = { finish: settle(resolve), fail: settle(reject) };
        pending.set(body.id, request);
        if (!send({ type: 'select', ...body })) request.fail(disconnected());
      });
    },
    close() {
      stopped = true;
      clearTimeout(reconnect);
      document.removeEventListener('visibilitychange', onVisibility);
      disconnect(socket);
    },
  };
}
