import { VerdictStatus } from "@/types/verdict";

const verdicts: VerdictStatus[] = ["real", "deepfake", "unsure"];

export async function mockAnalyzeVideo(url: string): Promise<VerdictStatus> {
  return new Promise((resolve) => {
    setTimeout(() => {
      const normalizedUrl = url.trim().toLowerCase();
      const hash = Array.from(normalizedUrl).reduce(
        (total, character) => total + character.charCodeAt(0),
        0
      );

      resolve(verdicts[hash % verdicts.length]);
    }, 4500);
  });
}
