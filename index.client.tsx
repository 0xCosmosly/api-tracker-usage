import type { PluginClientContext } from "@getpaseo/plugin/client";
import { SidebarSyncSettingsScreen } from "./client/settings";
import { startSidebarSync } from "./client/sidebar-sync";

export default function contribute(client: PluginClientContext) {
  const stopSettings = client.addSettingsScreen({
    id: "sidebar-sync",
    title: "Sidebar Sync",
    icon: "refresh-cw",
    Component: SidebarSyncSettingsScreen,
  });
  const stop = startSidebarSync(client);
  return () => {
    stop();
    stopSettings();
  };
}
