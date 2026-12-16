import { createHash, randomBytes } from 'node:crypto';

export const PRODUCT_IDS = ['OY-A000000257079', 'OY-A000000225046', 'OY-A000000208358'];
const ROOM_TTL = 30 * 60_000;
const ONLINE_MS = 20_000;
const RECENT_COMMANDS = 16;

export const boothCode = (receiver) => createHash('sha256').update(receiver).digest('hex').slice(0, 12);
export const validCode = (code) => typeof code === 'string' && /^[a-f0-9]{12}$/.test(code);
export const validReceiver = (key) => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key);

export function boothState(room, products, now = Date.now()) {
  return {
    online: room ? now - room.seen <= ONLINE_MS : false,
    slot: room?.slot ?? 0,
    revision: room?.revision ?? 0,
    shown: room?.shown ?? 0,
    products,
  };
}

function memoryStorage() {
  const rooms = new Map();
  return {
    async create(code, room) {
      for (const [key, value] of rooms) {
        if (Date.now() - value.room.seen > ROOM_TTL) rooms.delete(key);
      }
      if (rooms.size >= 100 || rooms.has(code)) return false;
      rooms.set(code, { room, version: 0 });
      return true;
    },
    async read(code) { return rooms.get(code); },
    async write(code, room, version) {
      if (rooms.get(code)?.version !== version) return false;
      rooms.set(code, { room, version: version + 1 });
      return true;
    },
  };
}

export function createBoothHandler({ sendJson, readBody, findById, storage = memoryStorage() }) {
  return async (req, res, url) => {
    const now = Date.now();
    const products = PRODUCT_IDS.map(findById);
    const send = (status, body) => sendJson(res, status, body);
    if (req.method === 'POST' && url.searchParams.has('create')) {
      const supplied = req.headers['x-booth-receiver'];
      const receiver = validReceiver(supplied) ? supplied : randomBytes(32).toString('hex');
      const code = boothCode(receiver);
      const initial = { receiver, seen: now, slot: 0, revision: 0, shown: 0 };
      if (!await storage.create(code, initial) && (await storage.read(code))?.room.receiver !== receiver) {
        return send(503, { error: '잠시 후 다시 연결해 주세요.' });
      }
      return send(201, { code, receiver });
    }

    const code = req.headers['x-booth-code'];
    const missing = () => send(404, { error: '갤럭시탭 APK에서 휴대폰 시연 화면을 열어 주세요.' });
    if (!validCode(code)) return missing();
    let slot;
    let ifRevision;
    let commandId;
    if (req.method === 'POST') {
      const body = await readBody(req).catch(() => null);
      slot = body?.slot;
      ifRevision = body?.ifRevision;
      commandId = body?.id;
      if (!Number.isInteger(slot) || (slot !== 0 && !products[slot - 1])) {
        return send(400, { error: '제품 번호를 확인해 주세요.' });
      }
      if (commandId !== undefined && (typeof commandId !== 'string' || !/^[\w-]{1,80}$/.test(commandId))) {
        return send(400, { error: '요청 번호를 확인해 주세요.' });
      }
    } else if (req.method !== 'GET') {
      return send(405, { error: '지원하지 않는 요청입니다.' });
    }
    for (let attempt = 0; attempt < 4; attempt++) {
      const state = await storage.read(code);
      if (!state || (now - state.room.seen > ROOM_TTL && req.headers['x-booth-receiver'] !== state.room.receiver)) {
        if (req.method === 'GET' && !req.headers['x-booth-receiver']) {
          return send(200, boothState(null, products, now));
        }
        return missing();
      }
      const room = { ...state.room };
      if (slot !== undefined) {
        if (commandId && room.recent?.includes(commandId)) return send(200, boothState(room, products, now));
        if (ifRevision !== undefined && (req.headers['x-booth-receiver'] !== room.receiver || ifRevision !== room.revision)) {
          return send(409, { error: '새 제품 선택이 들어왔어요.' });
        }
        if (now - room.seen > ONLINE_MS) return send(409, { error: '태블릿 화면이 연결을 기다리는 중이에요.' });
        room.slot = slot;
        room.revision++;
        if (commandId) room.recent = [...(room.recent ?? []).slice(1 - RECENT_COMMANDS), commandId];
      }
      if (req.headers['x-booth-receiver'] === room.receiver) {
        if (now - room.seen >= 7000) room.seen = now;
        const shown = Number(url.searchParams.get('shown'));
        if (Number.isInteger(shown) && shown <= room.revision) room.shown = Math.max(room.shown, shown);
      }
      const changed = room.revision !== state.room.revision || room.seen !== state.room.seen || room.shown !== state.room.shown;
      if (changed && !await storage.write(code, room, state.version)) continue;
      return send(200, boothState(room, products, now));
    }
    return send(409, { error: '잠시 후 다시 시도해 주세요.' });
  };
}
