import { DurableObject } from "cloudflare:workers";
import { api, Failure, renew, type Tokens } from "./bmw.ts";
import type { Env } from "./env.ts";
import { keyId, open, seal } from "./seal.ts";

export type Section = "vehicle" | "telemetry" | "tyres";
export type Action = { do: "status" } | { do: "disconnect" } | { do: "read"; section: Section; car: number };
export interface Answer { text: string; failed: boolean; ended?: boolean }

interface Reading { at: number; data: unknown }
interface Login {
  clientId: string;
  tokens: Tokens;
  cars: string[];
  carsAt: number;
  container?: string;
  readings: Record<string, Reading>;
}
interface Stored { sealed: Uint8Array; usedAt: number }
type Save = (value: Login) => Promise<void>;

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
 * One object per person, named after a hash of the account ID that BMW confirmed. It keeps one BMW login per connected app,
 * each encrypted with the key from that app's own access token.
 */
export class Account extends DurableObject<Env> {
  #last: Promise<unknown> = Promise.resolve();

  /** One call at a time, because BMW replaces the refresh token on every renewal. */
  #queue<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#last.then(work);
    this.#last = result.catch(() => {});
    return result;
  }

  /** Saves a login that BMW has just confirmed for this person. */
  signIn(key: string, clientId: string, tokens: Tokens): Promise<void> {
    return this.#queue(async () => {
      const slot = "login:" + await keyId(key);
      await this.#makeRoom();
      await this.#save(key, slot, { clientId, tokens, cars: [], carsAt: 0, readings: {} });
    });
  }

  call(key: string, action: Action): Promise<Answer> {
    return this.#queue(() => this.#answer(key, action));
  }

  async #save(key: string, slot: string, value: Login): Promise<void> {
    await this.ctx.storage.put<Stored>(slot, { sealed: await seal(key, this.ctx.id + "/" + slot, value), usedAt: Date.now() });
    if (await this.ctx.storage.getAlarm() === null) await this.ctx.storage.setAlarm(Date.now() + day);
  }

  async #answer(key: string, action: Action): Promise<Answer> {
    const slot = "login:" + await keyId(key);
    try {
      return { text: await this.#run(key, slot, action), failed: false };
    } catch (error) {
      if (!(error instanceof Failure)) throw error;
      if (error.kind === "ended") await this.ctx.storage.delete(slot);
      return { text: error.message, failed: true, ended: error.kind === "ended" };
    }
  }

  async #run(key: string, slot: string, action: Action): Promise<string> {
    if (action.do === "disconnect") {
      const saved = await this.ctx.storage.list({ prefix: "login:" });
      if (saved.size) await this.ctx.storage.delete([...saved.keys()]);
      return "All your saved BMW logins and car data on this server are deleted, and all your apps are signed out. You can also remove the access in the My BMW portal.";
    }
    const stored = await this.ctx.storage.get<Stored>(slot);
    if (!stored) throw new Failure("Your BMW account is no longer connected. Connect this server again in your app.", "ended");
    const login = await open<Login>(key, this.ctx.id + "/" + slot, stored.sealed);
    const save: Save = value => this.#save(key, slot, value);
    if (stored.usedAt < Date.now() - day) await save(login);

    await this.#updateCars(login, save);
    if (action.do === "status") {
      const cars = login.cars.map((vin, i) => `${i + 1} (ends in ${vin.slice(-4)})`).join(", ");
      return `Your BMW account is connected. Cars: ${cars || "none where you are the main user"}. BMW requests left today: ${dailyRequests - await this.#used()}.`;
    }
    return this.#read(login, save, action.section, action.car);
  }

  async #read(login: Login, save: Save, section: Section, car: number): Promise<string> {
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

  async #telemetry(login: Login, save: Save, vin: string): Promise<unknown> {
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
      return Object.fromEntries(Object.entries(body?.telematicData ?? {}).filter(([name, value]) => fields.includes(name)
        && (value as { value?: unknown } | null)?.value != null));
    } catch (error) {
      if (error instanceof Failure && error.kind === "refused") {
        delete login.container; // It may have been deleted at BMW. The next read looks for it again.
        await save(login);
      }
      throw error;
    }
  }

  /** Checks once a day which cars belong to this person, so a sold car disappears with its saved data. */
  async #updateCars(login: Login, save: Save): Promise<void> {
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

  async #request(login: Login, save: Save, path: string, create?: unknown): Promise<unknown> {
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

  async #makeRoom(): Promise<void> {
    const others = [...await this.ctx.storage.list<Stored>({ prefix: "login:" })].sort((a, b) => b[1].usedAt - a[1].usedAt);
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

/** When the car itself last sent something. BMW calculates the total range on request, so its time says nothing about the car. */
function lastReport(data: unknown): number | undefined {
  const times = Object.entries((data ?? {}) as Record<string, { timestamp?: unknown } | null>)
    .filter(([name]) => name.startsWith("vehicle.") && name !== "vehicle.drivetrain.totalRemainingRange")
    .map(([, value]) => Date.parse(String(value?.timestamp))).filter(Number.isFinite);
  return times.length ? Math.max(...times) : undefined;
}

function show(vin: string, car: number, reading: Reading, problem?: string): string {
  const reported = lastReport(reading.data);
  return JSON.stringify({
    car, askedBmwMinutesAgo: Math.floor((Date.now() - reading.at) / minute),
    ...(reported && { carLastReportedUtc: new Date(reported).toISOString(), carLastReportedHoursAgo: Math.floor((Date.now() - reported) / (60 * minute)) }),
    ...(problem && { warning: "This is the last saved reading and may be outdated. " + problem }),
    data: reading.data,
  }).replaceAll(new RegExp(vin, "gi"), "[hidden]");
}
