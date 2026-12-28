import { DurableObject } from "cloudflare:workers";
import { api, Failure, finishLogin, type Pending, renew, startLogin, type Tokens } from "./bmw.ts";
import type { Env } from "./env.ts";
import { keyId, open, seal } from "./seal.ts";

export type Section = "vehicle" | "telemetry" | "tyres";
export type Action = { do: "status" } | { do: "connect"; clientId: string } | { do: "disconnect" } | { do: "read"; section: Section; car: number };
export interface Answer { text: string; failed: boolean }

interface Reading { at: number; data: unknown }
interface Login {
  clientId: string;
  pending?: Pending;
  tokens?: Tokens;
  cars: string[];
  carsAt: number;
  container?: string;
  readings: Record<string, Reading>;
}
interface Stored { sealed: Uint8Array; usedAt: number }
type Connected = Login & { tokens: Tokens };

const minute = 60_000, day = 24 * 60 * minute;
const dailyRequests = 50, freshFor = 10 * minute, keepUnused = 30 * day, maxLogins = 5;
const containerName = "CarData MCP hosted";
/** No location, trips or charging history. */
const fields = [
  "vehicle.vehicle.travelledDistance", "vehicle.drivetrain.totalRemainingRange", "vehicle.drivetrain.lastRemainingRange",
  "vehicle.drivetrain.fuelSystem.level", "vehicle.drivetrain.fuelSystem.remainingFuel",
  "vehicle.drivetrain.electricEngine.charging.status", "vehicle.drivetrain.electricEngine.remainingElectricRange",
  "vehicle.powertrain.electric.battery.stateOfCharge.displayed", "vehicle.powertrain.electric.battery.stateOfCharge.target",
  "vehicle.electricalSystem.battery.stateOfCharge", "vehicle.body.hood.isOpen", "vehicle.body.trunk.isOpen", "vehicle.body.trunk.isLocked",
  "vehicle.cabin.door.lock.status", "vehicle.cabin.door.status",
  "vehicle.chassis.axle.row1.wheel.left.tire.pressure", "vehicle.chassis.axle.row1.wheel.right.tire.pressure",
  "vehicle.chassis.axle.row2.wheel.left.tire.pressure", "vehicle.chassis.axle.row2.wheel.right.tire.pressure",
];
const list = (body: unknown, name: string): Record<string, unknown>[] => {
  const items = Array.isArray(body) ? body : (body as Record<string, unknown> | null)?.[name];
  return Array.isArray(items) ? items.filter(x => x && typeof x === "object") : [];
};

/**
 * One object per person, named after their GitHub ID. It keeps one BMW login per connected app,
 * each encrypted with the key from that app's own access token.
 */
export class Account extends DurableObject<Env> {
  #last: Promise<unknown> = Promise.resolve();

  /** One call at a time, because BMW replaces the refresh token on every renewal. */
  call(key: string, action: Action): Promise<Answer> {
    const answer = this.#last.then(() => this.#answer(key, action));
    this.#last = answer.catch(() => {});
    return answer;
  }

  async #answer(key: string, action: Action): Promise<Answer> {
    const slot = "login:" + await keyId(key);
    try {
      return { text: await this.#run(key, slot, action), failed: false };
    } catch (error) {
      if (!(error instanceof Failure)) throw error;
      if (error.kind === "ended") await this.ctx.storage.delete(slot);
      return { text: error.message, failed: true };
    }
  }

  async #run(key: string, slot: string, action: Action): Promise<string> {
    if (action.do === "disconnect") {
      const saved = await this.ctx.storage.list({ prefix: "login:" });
      if (saved.size) await this.ctx.storage.delete([...saved.keys()]);
      return "All your saved BMW logins and car data on this server are deleted, for every app you connected. You can also remove the access in the My BMW portal.";
    }
    const place = this.ctx.id + "/" + slot;
    const stored = await this.ctx.storage.get<Stored>(slot);
    const login = stored && await open<Login>(key, place, stored.sealed);
    const save = async (value: Login) => {
      await this.ctx.storage.put<Stored>(slot, { sealed: await seal(key, place, value), usedAt: Date.now() });
      if (await this.ctx.storage.getAlarm() === null) await this.ctx.storage.setAlarm(Date.now() + day);
    };

    if (action.do === "connect") {
      if (login?.tokens) return "A BMW account is already connected. Disconnect it first to connect another one.";
      const pending = await startLogin(this.env, action.clientId);
      await this.#makeRoom(slot);
      await save({ clientId: action.clientId, pending, cars: [], carsAt: 0, readings: {} });
      return `Open ${pending.url} and enter the code ${pending.code}. Sign in with your own BMW account. Then ask for the connection status.`;
    }
    if (login?.pending) {
      const waiting = `BMW is waiting for you. Open ${login.pending.url} and enter the code ${login.pending.code}.`;
      if (Date.now() >= login.pending.expires) throw new Failure("The BMW code has expired. Connect again.", "ended");
      if (Date.now() < login.pending.nextPoll) return waiting;
      const tokens = await finishLogin(this.env, login.clientId, login.pending);
      if (tokens) {
        login.tokens = tokens;
        delete login.pending;
      }
      await save(login);
      if (!tokens) return waiting;
    }
    if (!login?.tokens) {
      if (action.do === "status") return "You are signed in. No BMW account is connected in this app yet.";
      throw new Failure("No BMW account is connected in this app yet. Connect it first.");
    }
    const connected = login as Connected;
    if (stored && stored.usedAt < Date.now() - day) await save(connected);

    await this.#updateCars(connected, save);
    if (action.do === "status") {
      const cars = connected.cars.map((vin, i) => `${i + 1} (ends in ${vin.slice(-4)})`).join(", ");
      return `Your BMW account is connected. Cars: ${cars || "none where you are the main user"}. BMW requests left today: ${dailyRequests - await this.#used()}.`;
    }
    return this.#read(connected, save, action.section, action.car);
  }

  async #read(login: Connected, save: (value: Login) => Promise<void>, section: Section, car: number): Promise<string> {
    const vin = login.cars[car - 1];
    if (!vin) throw new Failure(login.cars.length ? `Choose a car from 1 to ${login.cars.length}.` : "BMW lists no car where you are the main user.");
    const slot = vin + "/" + section, saved = login.readings[slot];
    if (saved && saved.at > Date.now() - freshFor) return show(vin, car, saved);
    try {
      const body = section === "vehicle" ? await this.#request(login, save, `vehicles/${vin}/basicData`)
        : section === "tyres" ? await this.#request(login, save, `vehicles/${vin}/smartMaintenanceTyreDiagnosis`)
        : await this.#telemetry(login, save, vin);
      const reading = login.readings[slot] = { at: Date.now(), data: body };
      await save(login);
      return show(vin, car, reading);
    } catch (error) {
      if (!(error instanceof Failure)) throw error;
      if (error.kind === "refused" && saved) {
        delete login.readings[slot];
        await save(login);
      }
      if (saved && (error.kind === "quota" || error.kind === "unavailable")) return show(vin, car, saved, error.message);
      throw error;
    }
  }

  async #telemetry(login: Connected, save: (value: Login) => Promise<void>, vin: string): Promise<unknown> {
    if (!login.container) {
      const existing = list(await this.#request(login, save, "containers"), "containers")
        .find(x => x.name === containerName && (x.state ?? "ACTIVE") === "ACTIVE");
      const container = existing ?? await this.#request(login, save, "containers",
        { name: containerName, purpose: "Personal vehicle data", technicalDescriptors: fields }) as Record<string, unknown> | null;
      const id = container?.containerId;
      if (typeof id !== "string" || !/^[A-Za-z0-9]{1,64}$/.test(id)) throw new Failure("BMW did not set up the data list. Try again later.");
      login.container = id;
      await save(login);
    }
    try {
      const body = await this.#request(login, save, `vehicles/${vin}/telematicData?containerId=${login.container}`) as { telematicData?: Record<string, unknown> } | null;
      return Object.fromEntries(Object.entries(body?.telematicData ?? {}).filter(([name]) => fields.includes(name)));
    } catch (error) {
      if (error instanceof Failure && error.kind === "refused") {
        delete login.container; // It may have been deleted at BMW. The next read looks for it again.
        await save(login);
      }
      throw error;
    }
  }

  /** Checks once a day which cars belong to this person, so a sold car disappears with its saved data. */
  async #updateCars(login: Connected, save: (value: Login) => Promise<void>): Promise<void> {
    if (login.carsAt > Date.now() - day) return;
    try {
      const mappings = list(await this.#request(login, save, "vehicles/mappings"), "mappings");
      login.cars = [...new Set(mappings.filter(x => (x.mappingType ?? "PRIMARY") === "PRIMARY").map(x => String(x.vin)).filter(x => /^[A-Za-z0-9]{17}$/.test(x)))];
    } catch (error) {
      if (error instanceof Failure && login.carsAt && (error.kind === "quota" || error.kind === "unavailable")) return;
      throw error;
    }
    login.carsAt = Date.now();
    login.readings = Object.fromEntries(Object.entries(login.readings).filter(([slot]) => login.cars.includes(slot.slice(0, 17))));
    await save(login);
  }

  async #request(login: Connected, save: (value: Login) => Promise<void>, path: string, create?: unknown): Promise<unknown> {
    const refresh = async () => {
      login.tokens = await renew(this.env, login.clientId, login.tokens.refresh);
      await save(login); // BMW has already cancelled the previous refresh token.
    };
    if (Date.now() >= login.tokens.expires) await refresh();
    await this.#count();
    let response = await api(this.env, login.tokens.access, path, create);
    if (response.status === 401 && !create) {
      await refresh();
      await this.#count();
      response = await api(this.env, login.tokens.access, path);
    }
    if (response.status === 429) {
      await this.ctx.storage.put("quota", { day: today(), used: dailyRequests });
      throw quotaReached();
    }
    if (!response.ok) throw new Failure(`BMW refused this request (HTTP ${response.status}). The data may not exist for this car.`, "refused");
    return response.json().catch(() => { throw new Failure("BMW sent an unreadable answer. Try again later.", "unavailable"); });
  }

  async #used(): Promise<number> {
    const quota = await this.ctx.storage.get<{ day: string; used: number }>("quota");
    return quota?.day === today() ? quota.used : 0;
  }

  /** Counts every attempt before it is sent. Shared by all apps of this person. */
  async #count(): Promise<void> {
    const used = await this.#used();
    if (used >= dailyRequests) throw quotaReached();
    await this.ctx.storage.put("quota", { day: today(), used: used + 1 });
  }

  async #makeRoom(slot: string): Promise<void> {
    const others = [...await this.ctx.storage.list<Stored>({ prefix: "login:" })].filter(([name]) => name !== slot).sort((a, b) => b[1].usedAt - a[1].usedAt);
    for (const [name] of others.slice(maxLogins - 1)) await this.ctx.storage.delete(name);
  }

  /** Deletes logins that nobody has used for 30 days. */
  override async alarm(): Promise<void> {
    const saved = await this.ctx.storage.list<Stored>({ prefix: "login:" });
    const old = [...saved].filter(([, x]) => x.usedAt < Date.now() - keepUnused).map(([name]) => name);
    if (old.length) await this.ctx.storage.delete(old);
    if (old.length < saved.size) await this.ctx.storage.setAlarm(Date.now() + day);
  }
}

const today = () => new Date().toISOString().slice(0, 10);
const quotaReached = () => new Failure("The 50 BMW requests of today are used up. They reset at midnight UTC.", "quota");

function show(vin: string, car: number, reading: Reading, problem?: string): string {
  return JSON.stringify({
    car, retrievedUtc: new Date(reading.at).toISOString(), ageMinutes: Math.floor((Date.now() - reading.at) / minute),
    ...(problem && { warning: "This is the last saved reading and may be outdated. " + problem }),
    data: reading.data,
  }).replaceAll(new RegExp(vin, "gi"), "[hidden]");
}
