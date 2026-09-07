/** Routes non-error console output through a single DEV-only gate so production builds stay quiet. */
export function debugLog(...args: unknown[]): void {
  if (import.meta.env.DEV) {
    console.log(...args);
  }
}
