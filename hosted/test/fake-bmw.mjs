// Two or more synthetic BMW accounts. Each client ID belongs to one account.
import { createHash } from "node:crypto";

export function fakeBmw(people) {
  const devices = new Map(), access = new Map(), refresh = new Map(), containers = new Map();
  const log = { requests: 0, renewals: 0, status: 0 };
  let next = 0;
  const issue = id => {
    for (const map of [access, refresh]) for (const [token, owner] of map) if (owner === id && map === access) map.delete(token);
    const pair = { access_token: `bmw-access-${id}-${++next}`, refresh_token: `bmw-refresh-${id}-${next}`, expires_in: 3600 };
    access.set(pair.access_token, id);
    refresh.set(pair.refresh_token, id);
    return pair;
  };
  /** Takes and returns plain values, so it works behind a server and in place of fetch. */
  function answer(method, target, headers, body) {
    const url = new URL(target, "http://bmw");
    if (url.pathname.startsWith("/gcdm/oauth/")) {
      const form = new URLSearchParams(body), id = form.get("client_id"), person = people[id];
      if (!person) return [400, { error: "invalid_client" }];
      if (url.pathname.endsWith("/device/code")) {
        const device = "device-" + ++next;
        devices.set(device, { id, challenge: form.get("code_challenge") });
        return [200, { device_code: device, user_code: "ABCD-" + next, verification_uri: "https://customer.bmwgroup.com/oneid/link", expires_in: 300, interval: 5 }];
      }
      if (form.get("grant_type") === "refresh_token") {
        const token = form.get("refresh_token");
        if (refresh.get(token) !== id) return [400, { error: "invalid_grant" }];
        refresh.delete(token);
        log.renewals++;
        return [200, issue(id)];
      }
      const device = devices.get(form.get("device_code"));
      if (device?.id !== id || createHash("sha256").update(form.get("code_verifier")).digest("base64url") !== device.challenge) return [400, { error: "access_denied" }];
      return person.approved ? [200, issue(id)] : [400, { error: "authorization_pending" }];
    }
    log.requests++;
    if (log.status) return [log.status, {}];
    const id = access.get(headers.authorization?.replace("Bearer ", "")), person = people[id];
    if (!person || headers["x-version"] !== "v1") return [401, {}];
    const path = url.pathname.replace("/customers/", ""), [, vin, section] = /^vehicles\/(\w{17})\/(\w+)$/.exec(path) ?? [];
    if (path === "vehicles/mappings") return [200, [...person.cars.map(x => ({ vin: x, mappingType: "PRIMARY" })), { vin: "WBASECONDARY00000", mappingType: "SECONDARY" }]];
    if (path === "containers" && method === "POST") {
      const made = { containerId: "BOX" + id.slice(0, 8), name: JSON.parse(body).name, state: "ACTIVE" };
      containers.set(id, [made]);
      return [201, made];
    }
    if (path === "containers") return [200, { containers: containers.get(id) ?? [] }];
    if (!person.cars.includes(vin)) return [403, {}];
    if (section === "telematicData" && url.searchParams.get("containerId") !== containers.get(id)?.[0].containerId) return [404, {}];
    if (section === "telematicData") return [200, { telematicData: {
      "vehicle.vehicle.travelledDistance": { value: person.distance, unit: "km", timestamp: "2026-12-28T08:00:00Z" },
      "vehicle.cabin.infotainment.navigation.currentLocation.latitude": { value: "secret-place" } } }];
    return [200, { vin, model: person.model }];
  }
  return { answer, log, revoke: () => { access.clear(); refresh.clear(); }, expireAccess: () => access.clear() };
}
