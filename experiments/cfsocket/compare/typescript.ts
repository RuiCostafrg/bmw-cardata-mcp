import { typescriptCore } from "./core.ts";
import { entry } from "./entry.ts";
import { probe } from "./probe.ts";

export class LeaseProbe extends probe(typescriptCore) {}
export default entry;
