import type { Core } from "./core.ts";

export function bloodCore(module: WebAssembly.Module): Core {
  const e = new WebAssembly.Instance(module).exports as any;
  e.__wasm_call_ctors?.();
  // Copies the inputs in, runs the call and copies the output out before freeing.
  function run<T>(inputs: Uint8Array[], outSize: number, call: (at: number[], out: number) => number, read: (code: number, out: Uint8Array) => T): T {
    const size = outSize + inputs.reduce((n, x) => n + x.length, 0);
    const base = e.blood_alloc(size, 16) >>> 0;
    if (!base) throw new Error("out of memory");
    try {
      let p = base + outSize;
      const memory = new Uint8Array(e.memory.buffer);
      const at = inputs.map(x => { memory.set(x, p); p += x.length; return p - x.length; });
      const code = call(at, base) >>> 0;
      return read(code, new Uint8Array(e.memory.buffer, base, outSize));
    } finally {
      e.blood_free(base, size);
    }
  }
  const written = (n: number, out: Uint8Array) => {
    if (!n) throw new Error("frame too large");
    return out.slice(0, n);
  };
  return {
    connect: (keepAlive, client) => run([client], 256, ([c], out) => e.mqtt_connect(keepAlive, c, client.length, out, 256), written),
    subscribe: topic => run([topic], 256, ([t], out) => e.mqtt_subscribe(t, topic.length, out, 256), written),
    parse: (input, topic) => run([input, topic], 16,
      ([i, t], out) => e.mqtt_parse(i, input.length, t, topic.length, out, 4),
      (kind, out) => {
        const v = new DataView(out.buffer, out.byteOffset);
        return { kind, consumed: v.getUint32(0, true), sequence: kind === 4 ? v.getUint32(4, true) : 0,
          sent: kind === 4 ? v.getUint32(8, true) * 2 ** 32 + v.getUint32(12, true) : 0 };
      }),
  };
}
