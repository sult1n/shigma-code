import { readFileSync } from "node:fs";

/** All descendants of a pid, read from procfs (Linux). */
export function descendants(pid: number): number[] {
	const out: number[] = [];
	const stack = [pid];
	while (stack.length > 0) {
		const current = stack.pop()!;
		let children: string[] = [];
		try {
			children = readFileSync(`/proc/${current}/task/${current}/children`, "utf8").trim().split(/\s+/).filter(Boolean);
		} catch {
			continue;
		}
		for (const child of children) {
			const value = Number(child);
			if (!Number.isInteger(value)) continue;
			out.push(value);
			stack.push(value);
		}
	}
	return out;
}

/** Kill a PTY `script` process and every process it spawned. */
export function killProcessTree(pid: number): void {
	const pids = [...descendants(pid), pid];
	for (const target of pids.reverse()) {
		try {
			process.kill(target, "SIGKILL");
		} catch {
			// already gone
		}
	}
	try {
		process.kill(-pid, "SIGKILL");
	} catch {
		// no process group or already gone
	}
}
