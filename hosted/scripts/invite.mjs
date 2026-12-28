// Prints a new invite. Add the whole line to the INVITES secret and send only the code to the person.
import { randomInt } from "node:crypto";

const name = process.argv[2] ?? "";
if (!/^[\w-]+$/.test(name)) throw new Error("Usage: npm run invite -- NAME (letters, digits, dashes)");
const letters = "abcdefghjkmnpqrstuvwxyz23456789"; // Without characters that look alike.
const group = () => Array.from({ length: 5 }, () => letters[randomInt(letters.length)]).join("");
console.log(`${name}:${[group(), group(), group(), group()].join("-")}`);
