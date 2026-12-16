import { runBooth } from '../lib/booth-state.js';

const sendJson = (res, status, body) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).json(body);
};
export default async function booth(req, res) {
  res.setHeader('Vary', 'Origin');
  if (req.headers.origin === 'https://appassets.androidplatform.net') {
    res.setHeader('Access-Control-Allow-Origin', 'https://appassets.androidplatform.net');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Booth-Code, X-Booth-Receiver');
    res.setHeader('Access-Control-Max-Age', '600');
  }
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    const response = await runBooth(req.method, req.url, req.headers, req.body);
    return sendJson(res, response.status, response.body);
  } catch (error) {
    console.error(error.name, error.message);
    sendJson(res, 503, { error: '부스 연결 서버에 접속할 수 없어요. 잠시 후 다시 시도해 주세요.' });
  }
}
