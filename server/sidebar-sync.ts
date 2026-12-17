import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { RpcInput } from "@getpaseo/plugin";
import { sidebarStateSchema, type SidebarState, type putSidebarStateRpc } from "../shared/sidebar-sync";

/**
 * Harness Sync owns syncing this file between Macs as part of its Paseo
 * folder sync (`~/.paseo/sidebar-sync.json`), independent of plugin folders.
 */
export function sidebarStatePath(): string {
  const home = process.env.PASEO_HOME || path.join(os.homedir(), ".paseo");
  return path.join(home, "sidebar-sync.json");
}

/** Pre-0.2 (and pre-rename) installed builds kept the snapshot inside the plugin folder. */
function legacySidebarStatePath(): string {
  const home = process.env.PASEO_HOME || path.join(os.homedir(), ".paseo");
  return path.join(home, "plugins", "harness-sync-usage", "sync-state", "sidebar.json");
}

async function readSidebarStateFile(file: string): Promise<SidebarState | null> {
  try {
    const parsed = sidebarStateSchema.safeParse(JSON.parse(await readFile(file, "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function readSidebarState(): Promise<SidebarState | null> {
  const current = await readSidebarStateFile(sidebarStatePath());
  if (current) return current;
  return readSidebarStateFile(legacySidebarStatePath());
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
