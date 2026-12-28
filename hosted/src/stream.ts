import { connect } from "cloudflare:sockets";
import type { Env } from "./env.ts";
import { connectPacket, disconnectPacket, type Packet, parse, pingPacket, subscribePacket } from "./mqtt.ts";

export interface Credentials { user: string; password: string; expires: number; cars: string[] }
interface Listener {
  /** Current login, or nothing when it is gone. */
  credentials(): Promise<Credentials | undefined>;
  message(vin: string, payload: Uint8Array): void;
}

const keepAlive = 60, longestDelay = 300_000;

function broker(env: Env): { hostname: string; port: number; secureTransport: "on" | "off" } {
  const test = /^127\.0\.0\.1:(\d+)$/.exec(env.TEST_MQTT ?? "");
  if (test) return { hostname: "127.0.0.1", port: Number(test[1]), secureTransport: "off" };
  return { hostname: "customer.streaming-cardata.bmwgroup.com", port: 9000, secureTransport: "on" };
}

/** One live connection to BMW. Reconnects until it is stopped or the login is gone. */
export class Stream {
  /** When the present connection began to receive. Undefined while there is none. */
  since: number | undefined;
  refused = false;
  readonly #env: Env;
  readonly #listener: Listener;
  readonly #stop = new AbortController();
  readonly finished: Promise<void>;

  constructor(env: Env, listener: Listener, after: Promise<void> = Promise.resolve()) {
    this.#env = env;
    this.#listener = listener;
    // BMW allows one connection per account, so the previous one ends first.
    this.finished = after.then(() => this.#run()).catch(() => {}).finally(() => { this.since = undefined; this.#stop.abort(); });
  }

  get stopped(): boolean { return this.#stop.signal.aborted; }
  stop(): void { this.#stop.abort(); }

  async #run(): Promise<void> {
    let delay = 2000;
    while (!this.stopped) {
      let renew = false;
      try {
        const login = await this.#listener.credentials();
        if (!login || this.stopped) return;
        renew = await this.#session(login, () => { delay = 2000; });
      } catch { /* Errors may contain account or car numbers, so they are not recorded. */ }
      this.since = undefined;
      if (renew) continue;
      await this.#pause(delay);
      delay = Math.min(delay * 2, longestDelay);
    }
  }

  #pause(time: number): Promise<void> {
    return new Promise(resolve => {
      const done = () => { clearTimeout(timer); this.#stop.signal.removeEventListener("abort", done); resolve(); };
      const timer = setTimeout(done, time);
      if (this.stopped) done(); else this.#stop.signal.addEventListener("abort", done);
    });
  }

  /** Returns true when it ended only because the login has to be renewed. */
  async #session(login: Credentials, working: () => void): Promise<boolean> {
    const { secureTransport, ...address } = broker(this.#env);
    const socket = connect(address, { secureTransport, allowHalfOpen: false });
    socket.closed.catch(() => {});
    const writer = socket.writable.getWriter(), reader = socket.readable.getReader();
    const topics = new Map(login.cars.map(vin => [`${login.user}/${vin}`, vin]));
    let pending = new Uint8Array(0), expired = false;
    const close = () => socket.close().catch(() => {});
    const next = async (): Promise<Packet> => {
      for (;;) {
        const found = parse(pending);
        if (found) {
          pending = pending.slice(found.size);
          return found.packet;
        }
        const { value, done } = await reader.read();
        if (done) throw new Error("connection closed");
        const joined = new Uint8Array(pending.length + value.length);
        joined.set(pending);
        joined.set(value, pending.length);
        pending = joined;
      }
    };
    const leave = async () => {
      if (this.since !== undefined) await writer.write(disconnectPacket).catch(() => {});
      await close();
    };
    this.#stop.signal.addEventListener("abort", leave);
    const setup = setTimeout(close, 20_000);
    const renewal = setTimeout(() => { expired = true; void leave(); }, Math.max(0, login.expires - Date.now()));
    let ping: ReturnType<typeof setInterval> | null = null;
    try {
      await writer.write(connectPacket(crypto.randomUUID().replaceAll("-", ""), login.user, login.password, keepAlive));
      const answer = await next();
      this.refused = answer.type === "connected" && answer.code !== 0;
      if (answer.type !== "connected" || answer.code !== 0) throw new Error("connection refused");
      await writer.write(subscribePacket([...topics.keys()]));
      const granted = await next();
      this.refused = granted.type === "subscribed" && !granted.codes.includes(0);
      if (granted.type !== "subscribed" || this.refused) throw new Error("subscription refused");
      clearTimeout(setup);
      this.since = Date.now();
      working();
      let silent = false;
      ping = setInterval(() => {
        if (silent) { void close(); return; }
        silent = true;
        writer.write(pingPacket).catch(() => {});
      }, keepAlive * 500);
      for (;;) {
        const packet = await next();
        silent = false;
        const vin = packet.type === "message" ? topics.get(packet.topic) : undefined;
        if (vin && packet.type === "message" && !this.stopped) this.#listener.message(vin, packet.payload);
      }
    } catch (error) {
      if (expired) return true;
      throw error;
    } finally {
      clearTimeout(setup);
      clearTimeout(renewal);
      clearInterval(ping);
      this.#stop.signal.removeEventListener("abort", leave);
      await close();
    }
  }
}
