import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { RpcInput } from "@getpaseo/plugin";
import { sidebarStateSchema, type SidebarState, type putSidebarStateRpc } from "../shared/sidebar-sync";

/**
 * Lives inside the plugin folder so Harness Sync's Paseo sync (which syncs
 * ~/.paseo/plugins) carries it to the other Mac with no extra setup.
 */
export function sidebarStatePath(): string {
  const home = process.env.PASEO_HOME || path.join(os.homedir(), ".paseo");
  return path.join(home, "plugins", "harness-sync-usage", "sync-state", "sidebar.json");
}

export async function readSidebarState(): Promise<SidebarState | null> {
  try {
    const parsed = sidebarStateSchema.safeParse(JSON.parse(await readFile(sidebarStatePath(), "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function getSidebarState() {
  return { state: await readSidebarState() };
}

let writeChain: Promise<unknown> = Promise.resolve();

export function putSidebarState(input: RpcInput<typeof putSidebarStateRpc>) {
  const run = writeChain.then(async () => {
    const current = await readSidebarState();
    if (current && current.updatedAt >= input.updatedAt) return { stored: false, state: current };
    const file = sidebarStatePath();
    await mkdir(path.dirname(file), { recursive: true });
    const suffix = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
    const temp = `${file}.${suffix}.tmp`;
    await writeFile(temp, JSON.stringify(input, null, 2) + "\n", "utf8");
    await rename(temp, file);
    return { stored: true, state: input };
  });
  writeChain = run.catch(() => {});
  return run;
}
