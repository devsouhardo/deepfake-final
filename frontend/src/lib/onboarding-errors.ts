export function friendlyAuthError(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes("invalid login credentials")) {
    return "Email or password is incorrect. Try again or create an account.";
  }
  if (lower.includes("user already registered")) {
    return "An account with this email already exists. Sign in instead.";
  }
  if (lower.includes("email not confirmed")) {
    return "Confirm your email before signing in.";
  }
  if (lower.includes("network") || lower.includes("fetch")) {
    return "Could not reach the auth service. Check your connection and try again.";
  }
  return message;
}

export function friendlyOtpError(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes("token has expired") || lower.includes("otp_expired")) {
    return "That code has expired. Request a new one.";
  }
  if (lower.includes("invalid") || lower.includes("otp")) {
    return "That code is incorrect. Check the SMS and try again.";
  }
  if (lower.includes("phone")) {
    return "Enter a valid phone number in international format (e.g. +15551234567).";
  }
  return message;
}

export function isBackendUnreachableError(message: string): boolean {
  return message.includes("Cannot reach backend");
}
