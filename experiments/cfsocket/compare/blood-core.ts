import module from "./blood/core.wasm";
import { bloodCore } from "./blood-host.ts";
// One instance per isolate is safe. Calls are synchronous and keep no state between them.
export const core = bloodCore(module);
