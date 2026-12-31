import { useEffect, useState } from "react";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import {
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import {
  DEFAULT_SYNC_FOLDER_DISPLAY,
  getSidebarSyncStatusRpc,
  sidebarSyncSettings,
  type SidebarSyncStatus,
} from "../shared/sidebar-sync";

export function SidebarSyncSettingsScreen() {
  const settings = useSettings(sidebarSyncSettings);
  const fetchStatus = useRpc(getSidebarSyncStatusRpc);
  const [folderDraft, setFolderDraft] = useState("");
  const [status, setStatus] = useState<SidebarSyncStatus | null>(null);

  const ready = settings.status === "ready";
  const revision = ready ? settings.revision : "";
  const enabled = ready ? settings.values.enabled : true;
  const savedFolder = ready ? settings.values.syncFolder : "";

  useEffect(() => {
    if (ready) {
      setFolderDraft(savedFolder);
    }
  }, [ready, savedFolder]);

  useEffect(() => {
    let active = true;
    const load = () => {
      void fetchStatus({})
        .then((next) => {
          if (active) setStatus(next);
        })
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, 5_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [fetchStatus, enabled, savedFolder]);

  const dirty = ready && folderDraft.trim() !== savedFolder.trim();

  return (
    <ScrollView>
      <SettingsSection title="Sidebar Sync">
        <SettingsCard>
          <SettingsSwitch
            label="Sync sidebar across Macs"
            hint="Mirrors ~/.paseo/sidebar-sync.json with the sync folder below. Newest update wins, and keys from other plugins are kept."
            value={enabled}
            disabled={!ready || settings.saving}
            onValueChange={(nextEnabled: boolean) => {
              if (!ready) return;
              void settings.save({ enabled: nextEnabled, syncFolder: savedFolder }, revision);
            }}
          />
          <SettingsInput
            key={savedFolder}
            label="Sync folder"
            hint={`Leave blank for default iCloud Drive folder (${DEFAULT_SYNC_FOLDER_DISPLAY}). Any shared folder path works (Dropbox, Syncthing, NAS).`}
            initialValue={savedFolder}
            placeholder={DEFAULT_SYNC_FOLDER_DISPLAY}
            disabled={!ready || settings.saving || !enabled}
            onChangeText={setFolderDraft}
          />
          <SettingsAction
            label="Save sync folder"
            hint={settings.saveError ?? undefined}
            actionLabel="Save"
            disabled={!ready || settings.saving || !dirty}
            onPress={() => {
              if (!ready) return;
              void settings.save({ enabled, syncFolder: folderDraft.trim() }, revision);
            }}
          />
          <SettingsAction
            label="Reset to default"
            hint="Turn sync on and use the default iCloud Drive folder."
            actionLabel="Reset"
            disabled={!ready || settings.saving}
            onPress={() => {
              void settings.reset();
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Status">
        <SettingsCard>
          <SettingsRow
            label={status ? status.message : "Checking sync status..."}
            hint={
              status?.effectiveFolder
                ? `Folder: ${status.effectiveFolder}${
                    status.lastSyncedAt ? ` · Last synced ${new Date(status.lastSyncedAt).toLocaleTimeString()}` : ""
                  }`
                : "Using local ~/.paseo/sidebar-sync.json only"
            }
          />
        </SettingsCard>
      </SettingsSection>
    </ScrollView>
  );
}
