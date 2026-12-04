// Shayara on Cloudflare. The pages and the audio are static files. This Worker adds the one live part:
// a single Durable Object that every phone connects to. It answers "what time is it?" and holds the
// shared state: which track is selected, whether it is playing, and when its position 0 was.
import { DurableObject } from 'cloudflare:workers';
import { locate } from '../public/timeline.js';

// Delay between a host command and the music, so every phone hears about it and has the audio ready.
const START_LEAD_MS = 2500;

export class Parade extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.state = { index: 0, playing: false, startedAt: 0, pausedPos: 0, rev: 0, v: null };
    this.tracks = null;
    ctx.blockConcurrencyWhile(async () => {
      this.state = (await ctx.storage.get('state')) ?? this.state;
    });
  }

  async loadTracks() {
    if (this.tracks) return;
    const manifest = await (await this.env.ASSETS.fetch('https://assets.local/media/manifest.json')).json();
    this.tracks = manifest.tracks;
    if (this.state.v !== manifest.v) {
      // The playlist was re-imported: positions in the old one mean nothing now.
      this.state = { index: 0, playing: false, startedAt: 0, pausedPos: 0, rev: this.state.rev + 1, v: manifest.v };
      await this.ctx.storage.put('state', this.state);
    }
  }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    await this.loadTracks();
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({ id: crypto.randomUUID().slice(0, 4), host: false, stat: null });
    pair[1].send(JSON.stringify({ t: 'state', ...this.state }));
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  broadcast(message) {
    const text = JSON.stringify(message);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(text);
      } catch {}
    }
  }

  async command(msg) {
    await this.loadTracks();
    const now = Date.now();
    const s = this.state;
    const startNow = () => Object.assign(s, { pausedPos: 0, startedAt: now + START_LEAD_MS });
    switch (msg.action) {
      case 'play':
        if (s.playing) return;
        Object.assign(s, { playing: true, startedAt: now + START_LEAD_MS - s.pausedPos * 1000 });
        break;
      case 'pause': {
        if (!s.playing) return;
        const at = locate(s, this.tracks, now);
        Object.assign(s, { playing: false, index: at.index, pausedPos: Math.max(0, at.pos) });
        break;
      }
      case 'select':
        if (!Number.isInteger(msg.index) || !this.tracks[msg.index]) return;
        s.index = msg.index;
        startNow();
        break;
      case 'restart':
        if (s.playing) s.index = locate(s, this.tracks, now).index;
        startNow();
        break;
      default:
        return;
    }
    s.rev++;
    await this.ctx.storage.put('state', s);
    this.broadcast({ t: 'state', ...s });
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > 2000) return;
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.t === 'ping') return ws.send(JSON.stringify({ t: 'pong', c: msg.c, s: Date.now() }));

    const me = ws.deserializeAttachment();
    if (msg.t === 'stat' && msg.stat && typeof msg.stat === 'object') {
      const n = (v) => (Number.isFinite(v) ? Math.round(v) : null);
      me.stat = { status: String(msg.stat.status).slice(0, 48), rtt: n(msg.stat.rtt), err: n(msg.stat.err), nudge: n(msg.stat.nudge) };
      ws.serializeAttachment(me);
    } else if (msg.t === 'host') {
      me.host = typeof msg.key === 'string' && msg.key.length > 0 && msg.key === this.env.HOST_KEY;
      ws.serializeAttachment(me);
      ws.send(JSON.stringify({ t: 'hostok', ok: me.host }));
    } else if (msg.t === 'who' && me.host) {
      const listeners = this.ctx.getWebSockets().map((other) => other.deserializeAttachment()).filter((a) => a?.stat).map((a) => ({ id: a.id, ...a.stat }));
      ws.send(JSON.stringify({ t: 'listeners', listeners }));
    } else if (msg.t === 'cmd' && me.host) {
      await this.command(msg);
    }
  }

  webSocketClose(ws) {
    try {
      ws.close();
    } catch {}
  }
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === '/ws') return env.PARADE.get(env.PARADE.idFromName('parade')).fetch(request);
    return env.ASSETS.fetch(request);
  },
};
