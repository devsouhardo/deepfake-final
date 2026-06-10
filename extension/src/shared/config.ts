/** Unified backend/agent URL policy for SW and sidepanel. */
const rawBackendBase = (import.meta.env.VITE_BACKEND_BASE ?? '').trim();

export const BACKEND_BASE = rawBackendBase || 'http://127.0.0.1:8003';
export const AGENT_BASE = (import.meta.env.VITE_AGENT_BASE ?? 'http://127.0.0.1:8002').trim();
/** True when VITE_BACKEND_BASE is explicitly set (prod orchestrator mode). */
export const USE_BACKEND_ORCHESTRATOR = rawBackendBase.length > 0;

export const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL ?? '').trim();
export const SUPABASE_ANON_KEY = (import.meta.env.VITE_SUPABASE_ANON_KEY ?? '').trim();

export const AGENT_BATCH_TIMEOUT_MS = 130_000;
