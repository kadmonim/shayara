// Shared by the join page and the host page: the server connection and the shared clock.

// Estimates the difference between this device's clock and the server's.
// Each ping measures the round trip; the reply that came back fastest is the most trustworthy,
// because the less time a message spent travelling, the less room there is for error.
export class Clock {
  #samples = [];

  add(sentAt, serverTime) {
    const receivedAt = performance.now();
    const rtt = receivedAt - sentAt;
    this.#samples.push({ rtt, offset: serverTime + rtt / 2 - receivedAt });
    // A short window, so slow drift between the two clocks does not go stale.
    if (this.#samples.length > 15) this.#samples.shift();
  }

  reset() {
    this.#samples = [];
  }

  get ready() {
    return this.#samples.length >= 5;
  }

  get best() {
    return this.#samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
  }

  // Add this to performance.now() to get server time in milliseconds.
  get offset() {
    return this.best.offset;
  }

  get rtt() {
    return this.best.rtt;
  }

  now() {
    return performance.now() + this.offset;
  }
}

// Opens the WebSocket, keeps it open, and keeps the clock fed with pings.
export function connect({ clock, onOpen, onMessage, onClose }) {
  let ws;
  let pingTimer;

  const ping = () => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ t: 'ping', c: performance.now() }));

  const open = () => {
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
    ws.onopen = () => {
      clock.reset();
      // A quick burst to get a usable clock within a second, then one ping every two seconds.
      let burst = 0;
      const tick = () => {
        ping();
        pingTimer = setTimeout(tick, ++burst < 10 ? 120 : 2000);
      };
      tick();
      onOpen?.();
    };
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.t === 'pong') clock.add(msg.c, msg.s);
      else onMessage(msg);
    };
    ws.onclose = () => {
      clearTimeout(pingTimer);
      onClose?.();
      setTimeout(open, 1000);
    };
    ws.onerror = () => ws.close();
  };
  open();

  return {
    send: (msg) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(msg)),
    get connected() {
      return ws.readyState === WebSocket.OPEN;
    },
  };
}
