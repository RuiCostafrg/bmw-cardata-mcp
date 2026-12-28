// The MQTT 3.1.1 subset of the probe, as pure functions. blood/mqtt.blood has the same contract.
export const Kind = { More: 0, Connack: 1, Suback: 2, Pong: 3, Reading: 4, Ignored: 5, Error: 6 } as const;
export interface Parsed { kind: number; consumed: number; sequence: number; sent: number }
export interface Core {
  connect(keepAlive: number, client: Uint8Array): Uint8Array;
  subscribe(topic: Uint8Array): Uint8Array;
  parse(input: Uint8Array, topic: Uint8Array): Parsed;
}

const result = (kind: number, consumed = 0, sequence = 0, sent = 0): Parsed => ({ kind, consumed, sequence, sent });

export const typescriptCore: Core = {
  connect: (keepAlive, client) => Uint8Array.from([0x10, 12 + client.length, 0, 4, 77, 81, 84, 84, 4, 2,
    keepAlive >> 8, keepAlive & 255, 0, client.length, ...client]),
  subscribe: topic => Uint8Array.from([0x82, 5 + topic.length, 0, 1, 0, topic.length, ...topic, 0]),
  parse(input, topic) {
    if (input.length < 2) return result(Kind.More);
    let length = 0, scale = 1, at = 1, more = true;
    while (more) {
      if (at > 4) return result(Kind.Error);
      if (at >= input.length) return result(Kind.More);
      length += (input[at] & 127) * scale;
      scale *= 128;
      more = input[at++] >= 128;
    }
    if (length > 1024) return result(Kind.Error);
    const end = at + length;
    if (input.length < end) return result(Kind.More);
    const type = input[0], body = input.subarray(at, end);
    if (type === 0x20) return result(length === 2 && body[1] === 0 ? Kind.Connack : Kind.Error, end);
    if (type === 0x90) return result(length === 3 && body[2] === 0 ? Kind.Suback : Kind.Error, end);
    if (type === 0xd0) return result(length === 0 ? Kind.Pong : Kind.Error, end);
    if ((type & 0xf0) !== 0x30) return result(Kind.Error, end);
    // Retained messages are old by definition.
    if (type & 1) return result(Kind.Ignored, end);
    if (length < 2 + topic.length || body[0] * 256 + body[1] !== topic.length
      || !topic.every((x, i) => body[2 + i] === x)) return result(Kind.Error, end);
    const match = /^(\d{1,9}) (\d{1,15})$/.exec(String.fromCharCode(...body.subarray(2 + topic.length)));
    return match ? result(Kind.Reading, end, +match[1], +match[2]) : result(Kind.Ignored, end);
  },
};
