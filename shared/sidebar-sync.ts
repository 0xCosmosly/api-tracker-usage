import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const DEFAULT_SYNC_FOLDER_NAME = "API Tracker Usage";
export const DEFAULT_SYNC_FOLDER_DISPLAY = `~/Library/Mobile Documents/com~apple~CloudDocs/${DEFAULT_SYNC_FOLDER_NAME}`;

/** Paseo sidebar settings shared between Macs. `data` maps a Paseo storage key to its value. */
export const sidebarStateSchema = z.object({
  updatedAt: z.number(),
  data: z.record(z.string(), z.unknown()),
});
export type SidebarState = z.infer<typeof sidebarStateSchema>;

export const sidebarSyncSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  /** Empty string uses the default iCloud Drive folder (`DEFAULT_SYNC_FOLDER_DISPLAY`). */
  syncFolder: z.string().default(""),
});
export type SidebarSyncSettings = z.infer<typeof sidebarSyncSettingsSchema>;

export const sidebarSyncSettings = defineSettings({
  id: "sidebar-sync",
  scope: "host",
  version: 1,
  schema: sidebarSyncSettingsSchema,
});

export const sidebarSyncStatusSchema = z.object({
  enabled: z.boolean(),
  effectiveFolder: z.string().nullable(),
  usingDefaultICloud: z.boolean(),
  status: z.enum([
    "synced",
    "disabled",
    "idle",
    "icloud-unavailable",
    "icloud-placeholder",
    "icloud-dataless",
    "local-corrupt",
    "remote-corrupt",
    "remote-unreadable",
    "conflict-resolved",
    "error",
  ]),
  message: z.string(),
  lastSyncedAt: z.number().nullable(),
});
export type SidebarSyncStatus = z.infer<typeof sidebarSyncStatusSchema>;

export const getSidebarStateRpc = defineRpc({
  name: "sidebar-sync.get",
  input: z.object({}),
  output: z.object({ state: sidebarStateSchema.nullable() }),
});

/** Stores `state` unless the file already holds a newer one. Returns what is stored. */
export const putSidebarStateRpc = defineRpc({
  name: "sidebar-sync.put",
  input: sidebarStateSchema,
  output: z.object({ stored: z.boolean(), state: sidebarStateSchema.nullable() }),
});

export const getSidebarSyncStatusRpc = defineRpc({
  name: "sidebar-sync.status",
  input: z.object({}),
  output: sidebarSyncStatusSchema,
});
