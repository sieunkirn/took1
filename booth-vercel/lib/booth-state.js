import { BlobPreconditionFailedError, get, put } from '@vercel/blob';
import { createBoothHandler } from './handler.js';
import { createRedisStorage } from './redis-storage.js';
import products from './products.json' with { type: 'json' };

export { products };
const path = (code) => `rooms/${code}.json`;
const options = { access: 'private', contentType: 'application/json' };
const blob = {
  async create(code, room) {
    if (await get(path(code), { access: 'private', useCache: false })) return false;
    try {
      await put(path(code), JSON.stringify(room), options);
      return true;
    } catch (error) {
      if (await get(path(code), { access: 'private', useCache: false })) return false;
      throw error;
    }
  },
  async read(code) {
    const result = await get(path(code), { access: 'private', useCache: false });
    if (!result) return null;
    return { room: await new Response(result.stream).json(), version: result.blob.etag };
  },
  async write(code, room, version) {
    try {
      await put(path(code), JSON.stringify(room), { ...options, allowOverwrite: true, ifMatch: version });
      return true;
    } catch (error) {
      if (error instanceof BlobPreconditionFailedError) return false;
      throw error;
    }
  },
};

export const liveStorage = createRedisStorage(blob);
const handle = createBoothHandler({
  storage: liveStorage ?? blob,
  sendJson: (_res, status, body) => ({ status, body }),
  readBody: async ({ body }) => typeof body === 'string' ? JSON.parse(body) : body,
  findById: (id) => products.find((product) => product.id === id),
});

export const runBooth = (method, path, headers, body) => handle({ method, headers, body }, null, new URL(path, 'https://localhost'));
