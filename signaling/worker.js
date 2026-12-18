import { DurableObject } from 'cloudflare:workers';

const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const roomDuration = 180000;
const allowedOrigins = new Set([
  'https://share.bintangxd.my.id',
  'https://simple-localshare.vercel.app',
  'https://simple-localshare-4vensyrpg-bintangxd112s-projects.vercel.app',
  'https://simple-localshare-9gwvyzcky-bintangxd112s-projects.vercel.app',
  'https://simple-localshare-pts57l60l-bintangxd112s-projects.vercel.app',
  'https://simple-localshare-513jntlsa-bintangxd112s-projects.vercel.app',
]);

function validDescription(value, type) {
  return value?.type === type && typeof value.sdp === 'string' && value.sdp.length <= 20000 &&
    /^v=0\r?$/m.test(value.sdp) && /^m=application /m.test(value.sdp) &&
    !/^m=(audio|video) /m.test(value.sdp) &&
    (value.sdp.match(/^a=candidate:.*$/gm) ?? []).every(line => / typ host(?:\s|$)/.test(line));
}

export class PairingRoom extends DurableObject {
  async create(offer, secret) {
    // Alarms are scheduled before storing the room so an interrupted write still expires.
    return this.ctx.storage.transaction(async storage => {
      const existing = await storage.get('room');
      if (existing && existing.expires > Date.now()) return false;
      const expires = Date.now() + roomDuration;
      await storage.setAlarm(expires);
      await storage.put('room', { offer, secret, expires });
      return true;
    });
  }

  async exchange(action, payload) {
    return this.ctx.storage.transaction(async storage => {
      const room = await storage.get('room');
      if (!room || room.expires <= Date.now()) return { status: 404 };
      if (action === 'offer') return { status: 200, offer: room.offer };
      if (action === 'poll') {
        if (room.secret !== payload.secret) return { status: 404 };
        return { status: 200, answer: room.answer ?? null };
      }
      if (room.answer && room.answer.sdp !== payload.answer.sdp) return { status: 409 };
      await storage.put('room', { ...room, answer: payload.answer });
      return { status: 200 };
    });
  }

  async alarm() {
    const room = await this.ctx.storage.get('room');
    if (room && room.expires > Date.now()) {
      await this.ctx.storage.setAlarm(room.expires);
    } else {
      await this.ctx.storage.deleteAll();
    }
  }
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    if (!allowedOrigins.has(origin)) return new Response(null, { status: 403 });
    const headers = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Cache-Control': 'no-store',
      Vary: 'Origin',
    };
    const respond = (body, status = 200) => Response.json(body, { status, headers });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (request.method !== 'POST') return respond({}, 405);
    let payload;
    try {
      const length = Number(request.headers.get('Content-Length'));
      if (!length || length > 32768) return respond({}, 413);
      payload = await request.json();
    } catch {
      return respond({}, 400);
    }
    const action = new URL(request.url).pathname.slice(1);
    if (action === 'create') {
      if (!validDescription(payload?.offer, 'offer')) return respond({}, 400);
      for (let attempt = 0; attempt < 3; attempt++) {
        const code = Array.from(crypto.getRandomValues(new Uint8Array(8)),
          byte => alphabet[byte & 31]).join('');
        const secret = crypto.randomUUID();
        if (await env.ROOMS.getByName(code).create(payload.offer, secret)) {
          return respond({ code, secret }, 201);
        }
      }
      return respond({}, 503);
    }
    if (!['offer', 'answer', 'poll'].includes(action) ||
        !/^[2-9A-HJ-NP-Z]{8}$/.test(payload?.code ?? '')) return respond({}, 400);
    if (action === 'answer' && !validDescription(payload.answer, 'answer')) return respond({}, 400);
    const { status, ...result } = await env.ROOMS.getByName(payload.code).exchange(action, payload);
    return respond(result, status);
  },
};
