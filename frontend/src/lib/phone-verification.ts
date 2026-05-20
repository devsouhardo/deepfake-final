/** When false, onboarding skips the phone OTP step (backend PHONE_VERIFICATION_REQUIRED=false). */
export function isPhoneVerificationEnabled(): boolean {
  const raw = process.env.NEXT_PUBLIC_PHONE_VERIFICATION_REQUIRED;
  if (raw === undefined || raw === "") {
    return false;
  }
  const lo = raw.trim().toLowerCase();
  return lo === "1" || lo === "true" || lo === "yes" || lo === "on";
}

export function isPhoneVerificationEnabledForAccount(account: {
  phone_verification_required?: boolean;
}): boolean {
  if (account.phone_verification_required === false) {
    return false;
  }
  if (account.phone_verification_required === true) {
    return true;
  }
  return isPhoneVerificationEnabled();
}
