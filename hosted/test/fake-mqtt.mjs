// BMW's stream with synthetic data: checks the login, allows one connection per account and only its own topics.
export function fakeMqtt(login) {
  const open = new Map(), log = [];
  /** Handles one connection. Works with a real socket or with streams in memory. */
  function accept(write, close) {
    let input = Buffer.alloc(0), user;
    const end = why => { if (open.get(user)?.close === end) open.delete(user); if (user) log.push(why + " " + user); user = undefined; close(); };
    return {
      closed: () => { if (user) end("lost"); },
      data(chunk) {
        input = Buffer.concat([input, chunk]);
        for (;;) {
          let length = 0, at = 1, scale = 1;
          for (; ; scale *= 128) { if (at >= input.length) return; const x = input[at++]; length += (x & 127) * scale; if (x < 128) break; }
          if (input.length < at + length) return;
          const type = input[0], body = input.subarray(at, at + length);
          input = input.subarray(at + length);
          const texts = from => { const found = []; while (from < body.length) { const n = body.readUInt16BE(from); found.push(body.toString("utf8", from + 2, from + 2 + n)); from += 2 + n; } return found; };
          if (type === 0x10) {
            const [, name, password] = texts(10), good = body[7] === 0xc2 && login(password) === name && !open.has(name);
            log.push((good ? "connect " : "refuse ") + name);
            write(Buffer.from([0x20, 2, 0, good ? 0 : 5]));
            if (!good) return close();
            user = name;
            open.set(name, { write, close: end, topics: [] });
          } else if (type === 0x82) {
            const topics = [], codes = [];
            for (let i = 2; i < body.length;) { const n = body.readUInt16BE(i), topic = body.toString("utf8", i + 2, i + 2 + n); i += 3 + n; const mine = topic.startsWith(user + "/"); if (mine) topics.push(topic); codes.push(mine ? 0 : 0x80); }
            open.get(user).topics = topics;
            write(Buffer.from([0x90, 2 + codes.length, body[0], body[1], ...codes]));
          } else if (type === 0xc0) write(Buffer.from([0xd0, 0]));
          else if (type === 0xe0) return end("disconnect");
          else throw new Error("unexpected packet " + type);
        }
      },
    };
  }
  function send(user, vin, data, payloadVin = vin, topic = `${user}/${vin}`) {
    const connection = open.get(user);
    if (!connection?.topics.includes(`${user}/${vin}`)) return false;
    const name = Buffer.from(topic), body = Buffer.concat([Buffer.from([name.length >> 8, name.length & 255]), name, Buffer.from(typeof data === "string" ? data : JSON.stringify({ vin: payloadVin, data }))]);
    const packet = Buffer.concat([Buffer.from([0x30, (body.length % 128) | 128, body.length >> 7]), body]);
    connection.write(packet.subarray(0, 7)); // In two parts, as networks do.
    connection.write(packet.subarray(7));
    return true;
  }
  return { accept, send, log, open, drop: user => open.get(user)?.close("dropped") };
}
