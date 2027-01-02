// Synthetic BMW accounts, named by their account ID (gcid). Anyone may type any known client ID, as at BMW.
import { createHash } from "node:crypto";

export function fakeBmw(people, clients, clientsWithoutStream = []) {
  const stream = "cardata:streaming:read";
  const devices = new Map(), access = new Map(), refresh = new Map(), ids = new Map(), containers = new Map();
  const log = { logins: 0, requests: 0, renewals: 0, status: 0 };
  let next = 0;
  const issue = (id, client, scope = stream) => {
    const pair = { access_token: `bmw-access-${id}-${++next}`, refresh_token: `bmw-refresh-${id}-${next}`, expires_in: 3600, gcid: id, scope, id_token: `bmw-id-${id}-${next}` };
    ids.set(pair.id_token, id);
    access.set(pair.access_token, id);
    refresh.set(pair.refresh_token, { id, client, scope });
    return pair;
  };
  /** Takes and returns plain values, so it works behind a server and in place of fetch. */
  function answer(method, target, headers, body) {
    const url = new URL(target, "http://bmw");
    if (url.pathname.startsWith("/gcdm/oauth/")) {
      const form = new URLSearchParams(body), client = form.get("client_id");
      log.logins++;
      if (!clients.includes(client)) return [400, { error: "invalid_client" }];
      if (url.pathname.endsWith("/device/code")) {
        if (form.get("scope").includes(stream) && clientsWithoutStream.includes(client)) return [400, { error: "invalid_scope" }];
        const device = "device-" + ++next;
        devices.set(device, { code: "ABCD-" + next, client, scope: form.get("scope"), challenge: form.get("code_challenge") });
        return [200, { device_code: device, user_code: "ABCD-" + next, verification_uri: "https://customer.bmwgroup.com/oneid/link", expires_in: 300, interval: 5 }];
      }
      if (form.get("grant_type") === "refresh_token") {
        const token = form.get("refresh_token");
        const saved = refresh.get(token);
        if (saved?.client !== client) return [400, { error: "invalid_grant" }];
        refresh.delete(token);
        log.renewals++;
        return [200, issue(saved.id, client, saved.scope)];
      }
      const device = devices.get(form.get("device_code"));
      if (device?.client !== client || createHash("sha256").update(form.get("code_verifier")).digest("base64url") !== device.challenge) return [400, { error: "access_denied" }];
      if (device.declined) return [400, { error: "access_denied" }];
      if (!device.id) return [400, { error: "authorization_pending" }];
      devices.delete(form.get("device_code"));
      const pair = issue(device.id, client, device.scope);
      if (people[device.id].nameless) delete pair.gcid;
      return [200, pair];
    }
    log.requests++;
    if (log.status) return [log.status, {}];
    const id = access.get(headers.authorization?.replace("Bearer ", "")), person = people[id];
    if (!person || headers["x-version"] !== "v1") return [401, {}];
    const path = url.pathname.replace("/customers/", ""), [, vin, section] = /^vehicles\/(\w{17})\/(\w+)$/.exec(path) ?? [];
    if (path === "vehicles/mappings") return [200, [...person.cars.map(x => ({ vin: x, mappingType: "PRIMARY" })), { vin: "WBASECONDARY00000", mappingType: "SECONDARY" }]];
    if (path === "containers" && method === "POST") {
      const { name, technicalDescriptors } = JSON.parse(body);
      const made = { containerId: "BOX" + id.slice(0, 8), name, state: "ACTIVE" };
      log.requested = technicalDescriptors;
      containers.set(id, [...containers.get(id) ?? [], made]);
      return [201, made];
    }
    if (path === "containers") return [200, { containers: containers.get(id) ?? [{ containerId: "OLDLIST", name: "CarData MCP hosted", state: "ACTIVE" }] }];
    if (!person.cars.includes(vin)) return [403, {}];
    if (section === "telematicData" && url.searchParams.get("containerId") !== containers.get(id)?.at(-1).containerId) return [404, {}];
    if (section === "telematicData") return [200, { telematicData: {
      "vehicle.vehicle.travelledDistance": { value: person.distance, unit: "km", timestamp: "2026-12-25T08:00:00Z" },
      "vehicle.drivetrain.totalRemainingRange": { value: "500", unit: "km", timestamp: "2026-12-28T09:00:00Z" },
      "vehicle.electricalSystem.battery.serviceDemand.recharge": { value: "0", unit: null, timestamp: "2026-12-28T09:00:00Z" },
      "vehicle.electricalSystem.battery.serviceDemand.replace": { value: "200", unit: null, timestamp: "2026-12-28T09:00:00Z" },
      "vehicle.drivetrain.fuelSystem.level": { value: null, unit: "%", timestamp: null },
      "vehicle.cabin.infotainment.navigation.currentLocation.latitude": { value: "48.1", timestamp: "2026-12-25T08:00:00Z" },
      "vehicle.unknown": { value: "unlisted", timestamp: "2026-12-25T08:00:00Z" } } }];
    return [200, { vin, model: person.model }];
  }
  const device = code => [...devices.values()].find(x => x.code === code);
  return { answer, log, issue, streamUser: password => ids.get(password),
    /** What a person does on the BMW page. */
    approve: (code, id) => { device(code).id = id; }, decline: code => { device(code).declined = true; },
    revoke: () => { access.clear(); refresh.clear(); }, expireAccess: () => access.clear() };
}
