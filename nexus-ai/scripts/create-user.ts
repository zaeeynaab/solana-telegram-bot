// Create an account from the command line: npm run create-user -- you@example.com "Your Name"
import fs from "node:fs";
import readline from "node:readline/promises";
if (fs.existsSync(".env")) process.loadEnvFile(".env");
const { createUser } = await import("../src/lib/bootstrap");
const { sqlAdmin } = await import("../src/lib/db");
const [email, name = ""] = process.argv.slice(2);
if (!email) { console.error('Usage: npm run create-user -- you@example.com "Your Name"'); process.exit(1); }
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const password = process.env.NEXUS_PASSWORD || (await rl.question("Password (min 10 characters): "));
rl.close();
if (password.length < 10) { console.error("Password too short"); process.exit(1); }
const u = await createUser(email, password, name);
console.log(`Created ${email}${u.isFirst ? " (admin, starter profile loaded)" : ""}`);
await sqlAdmin().end();
