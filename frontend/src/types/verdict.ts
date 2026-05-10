export type VerdictStatus = "real" | "deepfake" | "unsure";

export interface AnalysisResult {
  video_uuid: string;
  status: VerdictStatus;
}
