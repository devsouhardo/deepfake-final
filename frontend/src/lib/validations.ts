import * as z from "zod";

export const youtubeUrlSchema = z.object({
  url: z
    .string()
    .min(1, "URL is required")
    .regex(
      /^(https?:\/\/)?(www\.)?(youtube\.com|youtu\.be)\/.+$/,
      "Please enter a valid YouTube URL"
    ),
});
