import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const sidebarPreviewPairsSchema = z.object({
  pairs: z.array(
    z.object({
      remaining: z.number(),
      total: z.number(),
    }),
  ),
});

export type SidebarPreviewPair = z.infer<typeof sidebarPreviewPairsSchema>["pairs"][number];

export const getSidebarPreviewPairsRpc = defineRpc({
  name: "sidebar-preview.pairs",
  input: z.object({}),
  output: sidebarPreviewPairsSchema,
});
