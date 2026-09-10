export function friendlyAuthError(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes('invalid login credentials')) {
    return 'Email or password is incorrect. Try again or create an account.';
  }
  if (lower.includes('user already registered')) {
    return 'An account with this email already exists. Sign in instead.';
  }
  if (lower.includes('email not confirmed')) {
    return 'Confirm your email before signing in.';
  }
  if (lower.includes('network') || lower.includes('fetch')) {
    return 'Could not reach the auth service. Check your connection and try again.';
  }
  return message;
}

export function isBackendUnreachableError(message: string): boolean {
  return message.includes("Can't reach ODIN right now");
}

export function friendlyApiError(status: number, body: string): string {
  let detail = body;
  try {
    const parsed = JSON.parse(body) as { detail?: unknown };
    if (typeof parsed.detail === 'string') {
      detail = parsed.detail;
    }
  } catch {
    // keep raw body
  }
  if (status === 404) {
    return 'ODIN is temporarily unavailable. Try again in a minute.';
  }
  if (status === 401) {
    return 'Session expired. Sign out and sign in again.';
  }
  if (status === 503 && detail.toLowerCase().includes('user database')) {
    return 'ODIN is temporarily unavailable. Try again in a minute.';
  }
  return detail || `Request failed (${status})`;
}

export function friendlyHistoryError(message: string): string {
  if (message.includes('Not Found') || message.includes('History API is unavailable')) {
    return 'ODIN is temporarily unavailable. Try again in a minute.';
  }
  return message;
}
