import { core } from "./blood-core.ts";
import { entry } from "./entry.ts";
import { probe } from "./probe.ts";

export class LeaseProbe extends probe(core) {}
export default entry;
