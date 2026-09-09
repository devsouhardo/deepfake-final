/** Unified backend URL policy for SW and sidepanel. */
const rawBackendBase = (import.meta.env.VITE_BACKEND_BASE ?? '').trim();

if (!rawBackendBase) {
  // Hard failure at load, not a silent mode switch. Every analysis path runs
  // through the backend orchestrator; a build without this is misconfigured.
  throw new Error(
    'VITE_BACKEND_BASE is not set. The extension cannot run without the orchestrator backend.'
  );
}

export const BACKEND_BASE = rawBackendBase;

export const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL ?? '').trim();
export const SUPABASE_ANON_KEY = (import.meta.env.VITE_SUPABASE_ANON_KEY ?? '').trim();

export const AGENT_BATCH_TIMEOUT_MS = 130_000;
