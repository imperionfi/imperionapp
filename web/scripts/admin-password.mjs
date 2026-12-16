// Sets the /admin password: writes its salted hash to .env.local. The password itself is not kept anywhere.
//   npm run admin:password            asks for it
//   echo <password> | npm run admin:password
import { randomBytes, scryptSync } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";

const rl = createInterface({ input: process.stdin, output: process.stdin.isTTY ? process.stdout : undefined });
const password = (await rl.question(process.stdin.isTTY ? "New admin password: " : "")).trim();
rl.close();
if (password.length < 10) { console.error("Use at least 10 characters."); process.exit(1); }
const salt = randomBytes(16);
const line = `ADMIN_PASSWORD_HASH=${salt.toString("hex")}:${scryptSync(password, salt, 64).toString("hex")}`;
const file = new URL("../.env.local", import.meta.url);
const old = existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/).filter((l) => l && !l.startsWith("ADMIN_PASSWORD_HASH=")) : [];
writeFileSync(file, [...old, line, ""].join("\n"));
console.log("Saved to .env.local. Restart the site to use it.");
