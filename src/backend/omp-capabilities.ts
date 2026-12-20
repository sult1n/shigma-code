/**
 * Возможности установленного omp, которые shigma-code выбирает до запуска RPC.
 *
 * Нативный plan mode через RPC (`/plan on|off`, `get_state.planModeEnabled`,
 * approval через `propose`) появился в omp 19.8.3. На более старых версиях
 * shigma-code подключает собственное расширение `plan-mode-extension.ts`.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type OmpCapabilities = {
	command: string;
	version?: string;
	nativePlanMode: boolean;
};

const NATIVE_PLAN_MODE_VERSION = [19, 8, 3] as const;

export function parseOmpVersion(output: string): string | undefined {
	const match = /\bomp\/(\d+\.\d+\.\d+)\b|^\s*omp v?(\d+\.\d+\.\d+)\b/im.exec(output);
	return match?.[1] ?? match?.[2];
}

function compareVersion(left: readonly number[], right: readonly number[]): number {
	for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
		const diff = (left[index] ?? 0) - (right[index] ?? 0);
		if (diff !== 0) return diff;
	}
	return 0;
}

/** Нативный RPC plan mode есть начиная с omp 19.8.3. */
export function supportsNativePlanMode(version: string | undefined): boolean {
	if (!version) return false;
	const parts = version.split(".").map((part) => Number.parseInt(part, 10));
	if (parts.length < 3 || parts.some((part) => !Number.isFinite(part))) return false;
	return compareVersion(parts, NATIVE_PLAN_MODE_VERSION) >= 0;
}

export function resolveOmpCommand(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
	if (env.OMP_BIN?.trim()) return env.OMP_BIN;
	const local = join(home, ".local", "bin", "omp");
	return existsSync(local) ? local : "omp";
}

export function detectOmpCapabilities(
	env: NodeJS.ProcessEnv = process.env,
	command = resolveOmpCommand(env),
): OmpCapabilities {
	let output = "";
	try {
		output = execFileSync(command, ["--version"], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
			timeout: 5_000,
		});
	} catch {
		return { command, nativePlanMode: false };
	}
	const version = parseOmpVersion(output);
	return { command, version, nativePlanMode: supportsNativePlanMode(version) };
}
