import { z } from "zod";
export const groupDirectoryQuery = z.object({
  q:z.string().trim().max(120).default(""),
  offset:z.coerce.number().int().min(0).max(1000000).default(0),
  limit:z.coerce.number().int().min(1).max(50).default(50),
  refresh:z.enum(["true","false"]).default("false"),
});
