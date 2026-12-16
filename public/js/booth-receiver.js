import { connectBooth } from './booth-live.js';

export const BOOTH_URL = 'https://took-booth.vercel.app/';
export const boothKey = document.querySelector('meta[name="took-booth-receiver"]')?.content || '';
const POLL_MS = 350;
const toHex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

export async function boothRequest(api, { query = '', code = '', receiver = '', body } = {}) {
  const response = await fetch(api + query, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(code ? { 'X-Booth-Code': code } : {}),
      ...(receiver ? { 'X-Booth-Receiver': receiver } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
  return data;
}

export async function selectBooth(api, room, live, slot, ifRevision) {
  const id = toHex(crypto.getRandomValues(new Uint8Array(16)));
  const body = { slot, id, ifRevision };
  if (live?.ready) {
    try {
      return await live.select(body);
    } catch (error) {
      if (!error.retryHttp) throw error;
    }
  }
  return boothRequest(api, { ...room, body });
}

export function receiveBooth({ api, key = '', onReady, onSelection, onError, onConnected }) {
  let room = null;
  let live = null;
  let applied = null;
  let latest = null;
  let applying = false;
  const knownRoom = key && crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)).then((hash) => ({
    code: toHex(new Uint8Array(hash).slice(0, 6)),
    receiver: key,
  }));

  function setRoom(nextRoom) {
    if (room?.code === nextRoom.code && room.receiver === nextRoom.receiver) return;
    live?.close();
    applied = null;
    latest = null;
    room = nextRoom;
    live = connectBooth(api, room, accept);
    onReady?.(room.code);
  }

  async function apply() {
    if (applying) return;
    applying = true;
    try {
      while (latest && (applied === null || latest.revision > applied) && !document.hidden) {
        const { products, slot, revision } = latest;
        const isCurrent = () => latest.revision === revision && !document.hidden;
        await onSelection(products[slot - 1] || null, revision, isCurrent);
        if (isCurrent()) {
          applied = revision;
          live?.shown(revision);
        }
      }
      onConnected?.();
    } catch (error) {
      onError?.(error);
    } finally {
      applying = false;
    }
  }

  function accept(state) {
    if (latest && state.revision < latest.revision) return;
    latest = state;
    if (state.revision === applied && state.shown < applied) live?.shown(applied);
    apply();
  }

  async function poll() {
    let delay = POLL_MS;
    try {
      if (document.hidden) return;
      if (!room) {
        setRoom(knownRoom ? await knownRoom : await boothRequest(api, { query: '?create', body: {} }));
      }
      if (live.ready) {
        await apply();
        return;
      }
      const state = await boothRequest(api, { ...room, query: '?shown=' + (applied ?? 0) });
      if (!live.ready) accept(state);
    } catch (error) {
      if (live?.ready) return;
      delay = 1000;
      if (error.status === 404 && room) {
        try {
          setRoom(await boothRequest(api, { query: '?create', receiver: key, body: {} }));
          delay = 0;
        } catch (createError) {
          onError?.(createError);
        }
      } else {
        onError?.(error);
      }
    } finally {
      setTimeout(poll, delay);
    }
  }
  poll();
  return {
    reset: (revision) => room && selectBooth(api, room, live, 0, revision),
  };
}
