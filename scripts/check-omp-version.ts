/**
 * Проверяет, что в PATH/OMP_BIN лежит omp той версии, на которую рассчитан
 * RPC-контракт shigma-code. Версия-источник — package.json#ompVersion.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { ompVersion?: unknown };
const pinned = typeof pkg.ompVersion === "string" ? pkg.ompVersion : undefined;
if (!pinned) {
	console.error("package.json: ompVersion is not set");
	process.exit(1);
}

const candidates = [process.env.OMP_BIN, join(homedir(), ".local", "bin", "omp"), "omp"].filter(
	(value): value is string => Boolean(value),
);

for (const command of candidates) {
	if (command.includes("/") && !existsSync(command)) continue;
	let output: string;
	try {
		output = execFileSync(command, ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
	} catch {
		continue;
	}
	const actual = /\bomp\/(\d+\.\d+\.\d+)\b|^\s*omp v?(\d+\.\d+\.\d+)\b/im.exec(output);
	const version = actual?.[1] ?? actual?.[2];
	if (!version) continue;
	if (version !== pinned) {
		console.error(`omp ${version} at ${command}, but shigma-code targets ${pinned}`);
		console.error("Upgrade deliberately: bump package.json#ompVersion after checking docs/rpc.md and tests.");
		process.exit(1);
	}
	console.log(`omp ${version} (${command}) matches package.json#ompVersion`);
	process.exit(0);
}

console.error(`omp not found (tried: ${candidates.join(", ")})`);
process.exit(1);
