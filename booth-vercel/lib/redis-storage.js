import Redis from 'ioredis';

const keyOf = (code) => `took-booth:{${code}}:room`;
const topicOf = (code) => `took-booth:{${code}}:state`;
const CAS_AND_PUBLISH = `
local current = redis.call('GET', KEYS[1])
if not current or current ~= ARGV[1] then
  return 0
end
redis.call('SET', KEYS[1], ARGV[2])
redis.call('PUBLISH', KEYS[2], ARGV[3])
return 1
`;

function connectionUrl() {
  return process.env.TOOK_REDIS_URL || process.env.REDIS_URL || process.env.KV_URL;
}

export function createRedisStorage(previous) {
  const url = connectionUrl();
  if (!url) return null;
  const connection = new Redis(url, {
    lazyConnect: true,
    connectTimeout: 1500,
    commandTimeout: 2000,
    maxRetriesPerRequest: 1,
  });
  connection.on('error', () => {});

  let subscriber;
  const subscriptions = new Map();
  function getSubscriber() {
    if (!subscriber) {
      subscriber = connection.duplicate({ autoResubscribe: false });
      subscriber.on('error', () => {});
      subscriber.on('close', () => {
        for (const { watchers } of subscriptions.values()) {
          for (const watcher of watchers) watcher.disconnect();
        }
        subscriptions.clear();
      });
      subscriber.on('message', (topic, message) => {
        const watching = subscriptions.get(topic)?.watchers;
        if (!watching) return;
        const update = JSON.parse(message);
        for (const watcher of watching) watcher.receive(update);
      });
    }
    return subscriber;
  }

  async function create(code, room) {
    const state = await previous.read(code);
    const initial = state?.room ?? room;
    const result = await connection.set(keyOf(code), JSON.stringify(initial), 'NX');
    return !state && result === 'OK';
  }

  return {
    async create(code, room) {
      if (await connection.exists(keyOf(code))) return false;
      return create(code, room);
    },
    async read(code) {
      const cached = await connection.get(keyOf(code));
      if (cached) return { room: JSON.parse(cached), version: cached };
      const state = await previous.read(code);
      if (!state) return null;
      const version = JSON.stringify(state.room);
      const result = await connection.set(keyOf(code), version, 'NX');
      if (result === 'OK') return { room: state.room, version };
      const live = await connection.get(keyOf(code));
      return live ? { room: JSON.parse(live), version: live } : null;
    },
    async write(code, room, version) {
      const { slot, shown, seen, revision } = room;
      return 1 === await connection.eval(CAS_AND_PUBLISH, 2, keyOf(code), topicOf(code),
        version, JSON.stringify(room), JSON.stringify({ slot, shown, seen, revision }));
    },
    async watch(code, receive, disconnect) {
      const subscriber = getSubscriber();
      const topic = topicOf(code);
      const watcher = { receive, disconnect };
      let subscription = subscriptions.get(topic);
      if (!subscription) {
        subscription = { ready: subscriber.subscribe(topic), watchers: new Set() };
        subscriptions.set(topic, subscription);
      }
      subscription.watchers.add(watcher);
      function unwatch() {
        subscription.watchers.delete(watcher);
        if (subscriptions.get(topic) !== subscription || subscription.watchers.size !== 0) return;
        subscriptions.delete(topic);
        subscriber.unsubscribe(topic).catch(() => {});
      }
      try {
        await subscription.ready;
        return unwatch;
      } catch (error) {
        unwatch();
        throw error;
      }
    },
  };
}
