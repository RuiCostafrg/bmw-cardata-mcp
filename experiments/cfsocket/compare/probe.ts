import { connect } from "cloudflare:sockets";
import { DurableObject } from "cloudflare:workers";
import { Kind, type Core } from "./core.ts";

interface Env {
  BROKER_HOST: string; BROKER_PORT: string; BROKER_TLS?: string; TOPIC_PREFIX: string;
  KEEP_ALIVE_SECONDS: string; LEASE_MS: string; SHORT_LEASE_MS: string; WATCH_MS: string;
}

const text = (value: string) => new TextEncoder().encode(value);

// The lease behavior of ../cloud/Worker.csharp, written for the native runtime API.
export const probe = (core: Core) => class LeaseProbe extends DurableObject<Env> {
  instance = crypto.randomUUID().slice(0, 8);
  account = "";
  log = "";
  saved = "none";
  lease = 0;
  up = false;
  loop: Promise<void> | null = null;
  stop: AbortController | null = null;
  loaded: Promise<void> | null = null;
  gate: Promise<unknown> = Promise.resolve();

  // Requests and alarms take turns, so one user never gets two sessions.
  serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.gate.then(work);
    this.gate = next.catch(() => {});
    return next;
  }

  async load(account: string) {
    const saved = await this.ctx.storage.get<any>(["account", "log", "saved", "lease"]);
    this.account = saved.get("account") ?? account;
    this.log = saved.get("log") ?? "";
    this.saved = saved.get("saved") ?? "none";
    this.lease = saved.get("lease") ?? 0;
    await this.ctx.storage.put("account", this.account);
    await this.note("start");
  }

  note(message: string) {
    this.log += `${Date.now()} ${this.instance} ${message}\n`;
    if (this.log.length > 60000) this.log = this.log.slice(-50000);
    return this.ctx.storage.put("log", this.log);
  }

  fetch(request: Request) {
    const [, account, action] = new URL(request.url).pathname.split("/");
    return this.serial(async () => {
      await (this.loaded ??= this.load(account));
      if (action === "log") return new Response(this.log);
      this.lease = Date.now() + Number(action === "use" ? this.env.LEASE_MS : this.env.SHORT_LEASE_MS);
      await this.ctx.storage.put("lease", this.lease);
      await this.open("request");
      await this.schedule();
      return new Response(`${this.instance} ${this.up ? "up" : "down"} ${this.saved}`);
    });
  }

  alarm() {
    return this.serial(async () => {
      await (this.loaded ??= this.load(""));
      if (Date.now() >= this.lease) {
        this.stop?.abort();
        await this.loop;
        await this.note("lease-end");
        return;
      }
      await this.open("alarm");
      await this.schedule();
    });
  }

  // Accounts b and n* have no regular alarm. They are the comparison group.
  schedule() {
    const watched = !/^[bn]/.test(this.account);
    return this.ctx.storage.setAlarm(watched ? Math.min(this.lease, Date.now() + Number(this.env.WATCH_MS)) : this.lease);
  }

  async open(reason: string) {
    if (this.loop) return;
    await this.note("open-by-" + reason);
    this.stop = new AbortController();
    await new Promise<void>(ready => {
      this.loop = this.run(ready, this.stop!.signal).finally(() => { this.loop = null; });
    });
  }

  async run(firstAttempt: () => void, stop: AbortSignal) {
    let delay = 1000;
    while (!stop.aborted) {
      let reason = "closed";
      try {
        await this.session(() => { delay = 1000; firstAttempt(); }, stop);
      } catch (error) {
        reason = String((error as Error)?.message ?? error);
      }
      this.up = false;
      await this.note(stop.aborted ? "disconnected" : "lost " + reason);
      firstAttempt();
      if (stop.aborted) return;
      await new Promise<void>(done => {
        const timer = setTimeout(done, delay);
        stop.addEventListener("abort", () => { clearTimeout(timer); done(); }, { once: true });
      });
      delay = Math.min(delay * 2, 60000);
    }
  }

  async session(connected: () => void, stop: AbortSignal) {
    // The destination comes from deployment settings, never from a request.
    const socket = connect({ hostname: this.env.BROKER_HOST, port: Number(this.env.BROKER_PORT) },
      { secureTransport: this.env.BROKER_TLS === "off" ? "off" : "on", allowHalfOpen: false });
    socket.closed.catch(() => {});
    const writer = socket.writable.getWriter();
    const reader = socket.readable.getReader();
    const topic = text(this.env.TOPIC_PREFIX + "/" + this.account);
    const keepAlive = Number(this.env.KEEP_ALIVE_SECONDS);
    let pending = new Uint8Array(0);
    const next = async () => {
      while (true) {
        const frame = core.parse(pending, topic);
        if (frame.kind === Kind.Error) throw new Error("unexpected frame");
        if (frame.kind !== Kind.More) { pending = pending.slice(frame.consumed); return frame; }
        const { value, done } = await reader.read();
        if (done) throw new Error("end of stream");
        const joined = new Uint8Array(pending.length + value.length);
        joined.set(pending);
        joined.set(value, pending.length);
        pending = joined;
      }
    };
    let timer: ReturnType<typeof setInterval> | undefined;
    const end = async () => {
      try { if (this.up) await writer.write(Uint8Array.of(0xe0, 0)); } catch {}
      try { await socket.close(); } catch {}
    };
    try {
      await writer.write(core.connect(keepAlive, text("probe" + crypto.randomUUID().replaceAll("-", "").slice(0, 16))));
      if ((await next()).kind !== Kind.Connack) throw new Error("connection refused");
      await writer.write(core.subscribe(topic));
      if ((await next()).kind !== Kind.Suback) throw new Error("subscription refused");
      this.up = true;
      await this.note("connected");
      connected();
      stop.addEventListener("abort", end, { once: true });
      if (stop.aborted) await end();
      let awaitingPong = false;
      timer = setInterval(() => {
        // A silent broker. Closing ends the pending read.
        if (awaitingPong) { socket.close().catch(() => {}); return; }
        awaitingPong = true;
        writer.write(Uint8Array.of(0xc0, 0)).catch(() => {});
      }, keepAlive * 500);
      while (true) {
        const frame = await next();
        if (frame.kind === Kind.Pong) awaitingPong = false;
        if (frame.kind !== Kind.Reading) continue;
        const now = Date.now();
        this.saved = `${frame.sequence} ${now}`;
        this.ctx.storage.put("saved", this.saved);
        await this.note(`reading ${frame.sequence} ${now - frame.sent}`);
      }
    } finally {
      clearInterval(timer);
      stop.removeEventListener("abort", end);
      await socket.close().catch(() => {});
    }
  }
};
