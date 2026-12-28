import { z } from "zod";
import { mediaUrlSchema } from "../uploads/upload.logic";

/**
 * Series cover validation: an uploaded-file URL or http(s) URL only
 * (never data:/blob:/javascript: or an unbounded string). Ownership of
 * uploaded files is checked separately in the routes so a member cannot
 * claim another member's private upload as their cover. null / ""
 * clears the cover on update.
 */
export const seriesCoverImageSchema = z
  .union([mediaUrlSchema, z.literal(""), z.null()])
  .optional()
  .transform((value) => (value === "" ? null : value));
