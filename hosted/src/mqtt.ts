// The part of MQTT 3.1.1 that is needed to listen: connect, subscribe, ping and incoming messages at QoS 0.
const maxPacket = 262_144;
const encoder = new TextEncoder(), decoder = new TextDecoder("utf-8", { fatal: true });

function text(value: string): number[] {
  const data = encoder.encode(value);
  if (data.length > 65_535) throw new Error("MQTT text is too long");
  return [data.length >> 8, data.length & 255, ...data];
}
function packet(type: number, body: number[]): Uint8Array {
  const length: number[] = [];
  let rest = body.length;
  do {
    length.push((rest % 128) | (rest >= 128 ? 128 : 0));
    rest = Math.floor(rest / 128);
  } while (rest);
  return Uint8Array.from([type, ...length, ...body]);
}

/** Clean session with user name and password. */
export const connectPacket = (client: string, user: string, password: string, keepAlive: number) =>
  packet(0x10, [...text("MQTT"), 4, 0xc2, keepAlive >> 8, keepAlive & 255, ...text(client), ...text(user), ...text(password)]);
export const subscribePacket = (topics: string[]) => packet(0x82, [0, 1, ...topics.flatMap(x => [...text(x), 0])]);
export const pingPacket = Uint8Array.of(0xc0, 0);
export const disconnectPacket = Uint8Array.of(0xe0, 0);

export type Packet =
  | { type: "connected"; code: number }
  | { type: "subscribed"; codes: number[] }
  | { type: "pong" }
  | { type: "message"; topic: string; payload: Uint8Array };

/** Takes the first complete packet from the input. Returns nothing while it is incomplete. */
export function parse(input: Uint8Array): { packet: Packet; size: number } | undefined {
  let length = 0, at = 1;
  for (let scale = 1; ; scale *= 128) {
    if (at > 4) throw new Error("invalid MQTT length");
    if (at >= input.length) return undefined;
    const digit = input[at++]!;
    length += (digit & 127) * scale;
    if (digit < 128) break;
  }
  if (length > maxPacket) throw new Error("MQTT packet is too large");
  const size = at + length;
  if (input.length < size) return undefined;
  const type = input[0]!, body = input.subarray(at, size);
  const done = (packet: Packet) => ({ packet, size });
  if (type === 0x20 && length === 2) return done({ type: "connected", code: body[1]! });
  if (type === 0x90 && length > 2) return done({ type: "subscribed", codes: [...body.subarray(2)] });
  if (type === 0xd0 && length === 0) return done({ type: "pong" });
  if ((type & 0xf6) === 0x30 && length >= 2) { // QoS 0, with or without the retained mark.
    const start = 2 + body[0]! * 256 + body[1]!;
    if (start <= length) return done({ type: "message", topic: decoder.decode(body.subarray(2, start)), payload: body.slice(start) });
  }
  throw new Error("unexpected MQTT packet");
}
