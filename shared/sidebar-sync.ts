import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** Paseo sidebar settings shared between Macs. `data` maps a Paseo storage key to its value. */
export const sidebarStateSchema = z.object({
  updatedAt: z.number(),
  data: z.record(z.string(), z.unknown()),
});
export type SidebarState = z.infer<typeof sidebarStateSchema>;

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
