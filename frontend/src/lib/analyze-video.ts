/**
 * Demo web UI analysis hook. Set `NEXT_PUBLIC_ANALYSIS_API_URL` to POST `{ url }` to your API.
 * The Chrome extension uses `VITE_BACKEND_BASE` + the Python orchestrator for frame batches instead.
 */
import { mockAnalyzeVideo } from "@/lib/mock-analysis";
import { VerdictStatus } from "@/types/verdict";

type BackendVerdictStatus = "Real" | "Deepfake" | "Unsure";

type BackendAnalysisResponse = {
  video_uuid: string;
  status: BackendVerdictStatus;
};

const statusMap: Record<BackendVerdictStatus, VerdictStatus> = {
  Real: "real",
  Deepfake: "deepfake",
  Unsure: "unsure",
};

export async function analyzeVideo(url: string): Promise<VerdictStatus> {
  const apiUrl = process.env.NEXT_PUBLIC_ANALYSIS_API_URL;

  if (!apiUrl) {
    return mockAnalyzeVideo(url);
  }

  const response = await fetch(apiUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ url }),
  });

  if (!response.ok) {
    throw new Error("Analysis request failed");
  }

  const data = (await response.json()) as BackendAnalysisResponse;

  if (!data.status || !(data.status in statusMap)) {
    throw new Error("Invalid analysis response");
  }

  return statusMap[data.status];
}
