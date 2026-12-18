import type { PluginClientContext } from "@getpaseo/plugin/client";
import { startSidebarSync } from "./client/sidebar-sync";

export default function contribute(client: PluginClientContext) {
  const stop = startSidebarSync(client);
  return () => stop();
}
