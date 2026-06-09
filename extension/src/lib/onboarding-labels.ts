import type { UserAccount } from './backend-api';

export function labelOnboardingStatus(status: string): string {
  const labels: Record<string, string> = {
    phone_required: 'Phone verification needed',
    card_required: 'Payment method needed',
    ready: 'Ready to check videos',
    blocked: 'Account blocked'
  };
  return labels[status] ?? 'Setting up your account';
}

export function labelAccessStatus(status: string): string {
  const labels: Record<string, string> = {
    trial: 'Free trial active',
    paid: 'Subscription active',
    blocked: 'Access paused',
    free: 'Free access'
  };
  return labels[status] ?? 'Checking access';
}

export function labelPaymentStatus(status: string): string {
  const labels: Record<string, string> = {
    trialing: 'Trial in progress',
    active: 'Billing active',
    past_due: 'Payment overdue',
    canceled: 'Subscription canceled',
    incomplete: 'Payment incomplete',
    unpaid: 'Payment required'
  };
  return labels[status] ?? 'Payment pending';
}

export function isAccountBlocked(account: UserAccount): boolean {
  return (
    account.onboarding_status === 'blocked' ||
    account.access_status === 'blocked' ||
    account.payment_status === 'past_due' ||
    account.payment_status === 'unpaid'
  );
}
