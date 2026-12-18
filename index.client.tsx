import type { PluginClientContext } from "@getpaseo/plugin/client";
import { startSidebarPreviewGuard } from "./client/sidebar-preview";
import { startSidebarSync } from "./client/sidebar-sync";

export default function contribute(client: PluginClientContext) {
  const stopPreview = startSidebarPreviewGuard(client);
  const stop = startSidebarSync(client);
  return () => {
    stopPreview();
    stop();
  };
}
