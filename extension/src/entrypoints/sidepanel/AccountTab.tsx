import { useCallback, useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { PENDING_ACCOUNT_FOCUS_KEY } from '../../shared/storage-keys';
import { signInWithGoogle } from '../../lib/auth/google-oauth';
import {
  signInWithPassword,
  signOut,
  signUpWithPassword
} from '../../lib/auth/session';
import {
  createCheckoutSession,
  createPortalSession,
  type BillingPeriod,
  type UserAccount
} from '../../lib/backend-api';
import { friendlyAuthError, isBackendUnreachableError } from '../../lib/onboarding-errors';
import {
  isAccountBlocked,
  labelAccessStatus,
  labelOnboardingStatus,
  labelPaymentStatus
} from '../../lib/onboarding-labels';
import { useAccount } from '../../hooks/use-account';

type AuthMode = 'signin' | 'signup';

type BillingAction = 'checkout' | 'portal' | 'portal_or_checkout';

function billingActionFor(account: UserAccount): BillingAction {
  if (account.onboarding_status === 'card_required') {
    return 'checkout';
  }
  if (isAccountBlocked(account)) {
    return 'portal_or_checkout';
  }
  if (
    account.access_status === 'trial' ||
    account.access_status === 'paid' ||
    account.payment_status === 'trialing' ||
    account.payment_status === 'active'
  ) {
    return 'portal';
  }
  return 'portal_or_checkout';
}

function primaryCtaLabel(action: BillingAction, blocked: boolean): string {
  if (action === 'checkout') {
    return 'Start free trial';
  }
  if (blocked) {
    return 'Fix billing';
  }
  return 'Manage subscription';
}

function formatTrialEnd(iso: string | null | undefined): string | null {
  if (!iso) {
    return null;
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toLocaleDateString(undefined, { dateStyle: 'medium' });
}

export function AccountTab({ session }: { session: Session | null }) {
  const {
    account,
    loading,
    error,
    polling,
    pollTimedOut,
    refreshAccount,
    pollUntilReady
  } = useAccount(session);

  const [mode, setMode] = useState<AuthMode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [billingLoading, setBillingLoading] = useState(false);
  const [billingError, setBillingError] = useState<string | null>(null);
  const [billingUpdated, setBillingUpdated] = useState(false);
  const [billingPeriod, setBillingPeriod] = useState<BillingPeriod>('monthly');

  useEffect(() => {
    void browser.storage.local.get(PENDING_ACCOUNT_FOCUS_KEY).then((data) => {
      if (data[PENDING_ACCOUNT_FOCUS_KEY]) {
        void browser.storage.local.remove(PENDING_ACCOUNT_FOCUS_KEY);
        void browser.action.setBadgeText({ text: '' });
      }
    });
  }, []);

  const openStripeUrl = useCallback(
    async (url: string) => {
      await browser.tabs.create({ url, active: true });
      setBillingUpdated(false);
      void pollUntilReady();
    },
    [pollUntilReady]
  );

  const handleBillingAction = useCallback(async () => {
    if (!session?.access_token || !account) {
      return;
    }
    const action = billingActionFor(account);
    setBillingLoading(true);
    setBillingError(null);

    try {
      if (action === 'checkout') {
        const url = await createCheckoutSession(session.access_token, billingPeriod);
        await openStripeUrl(url);
        return;
      }
      try {
        const url = await createPortalSession(session.access_token);
        await openStripeUrl(url);
        setBillingUpdated(true);
      } catch (portalErr) {
        const message = portalErr instanceof Error ? portalErr.message : '';
        if (message.includes('Stripe customer') || message.includes('checkout first')) {
          const url = await createCheckoutSession(session.access_token, billingPeriod);
          await openStripeUrl(url);
          return;
        }
        throw portalErr;
      }
    } catch (err) {
      setBillingError(err instanceof Error ? err.message : 'Could not open billing');
    } finally {
      setBillingLoading(false);
    }
  }, [account, billingPeriod, openStripeUrl, session?.access_token]);

  async function submitAuth(e: React.FormEvent) {
    e.preventDefault();
    setAuthSubmitting(true);
    setAuthError(null);
    try {
      if (mode === 'signin') {
        await signInWithPassword(email, password);
      } else {
        const created = await signUpWithPassword(email, password);
        if (!created) {
          setAuthError('Check your email to confirm your account, then sign in.');
        }
      }
    } catch (err) {
      setAuthError(
        friendlyAuthError(err instanceof Error ? err.message : 'Authentication failed')
      );
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function handleGoogleSignIn() {
    setAuthSubmitting(true);
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setAuthError(
        friendlyAuthError(err instanceof Error ? err.message : 'Google sign-in failed')
      );
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function handleSignOut() {
    await signOut();
    setEmail('');
    setPassword('');
  }

  if (!session) {
    return (
      <div className="tab-panel">
        <div className="card">
          <h3 className="section-heading">Sign in to ODIN</h3>
          <p className="info-text">
            Live checks can run from the status bar. Sign in to save history and manage plan limits.
          </p>
        </div>

        <form className="auth-form" onSubmit={(e) => void submitAuth(e)}>
          <label className="field-label">
            Email
            <input
              className="field-input"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </label>
          <label className="field-label">
            Password
            <input
              className="field-input"
              type="password"
              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={6}
            />
          </label>
          {authError ? <p className="form-error" role="alert">{authError}</p> : null}
          <button className="primary-btn" type="submit" disabled={authSubmitting}>
            {authSubmitting ? 'Please wait…' : mode === 'signin' ? 'Sign in' : 'Create account'}
          </button>
        </form>

        <button
          className="secondary-btn"
          type="button"
          disabled={authSubmitting}
          onClick={() => void handleGoogleSignIn()}
        >
          Continue with Google
        </button>

        <button
          className="link-btn"
          type="button"
          onClick={() => {
            setMode(mode === 'signin' ? 'signup' : 'signin');
            setAuthError(null);
          }}
        >
          {mode === 'signin' ? 'Need an account? Create one' : 'Already have an account? Sign in'}
        </button>
      </div>
    );
  }

  if (loading && !account) {
    return (
      <div className="tab-panel" aria-busy="true" aria-label="Loading account">
        <div className="skeleton-account">
          <div className="skeleton-block skeleton-avatar" />
          <div className="skeleton-account-lines">
            <div className="skeleton-block skeleton-line-label" />
            <div className="skeleton-block skeleton-line-email" />
          </div>
        </div>
      </div>
    );
  }

  if (error && isBackendUnreachableError(error)) {
    return (
      <div className="tab-panel">
        <div className="card">
          <p className="form-error" role="alert">{error}</p>
          <button className="secondary-btn" type="button" onClick={() => void refreshAccount()}>
            Retry
          </button>
        </div>
      </div>
    );
  }

  const blocked = account ? isAccountBlocked(account) : false;
  const action = account ? billingActionFor(account) : 'checkout';
  const trialEnd = formatTrialEnd(account?.trial_ends_at);
  const displayError = billingError ?? (error && !isBackendUnreachableError(error) ? error : null);
  const needsBilling = account?.onboarding_status === 'card_required';
  const waitingForReady =
    account != null && account.onboarding_status !== 'ready' && !needsBilling;

  return (
    <div className="tab-panel">
      <div className="card account-card">
        <div className="account-avatar">
          <span className="account-initial">
            {(session.user.email ?? '?').charAt(0).toUpperCase()}
          </span>
        </div>
        <div className="account-info">
          <div className="account-status-label">Signed in</div>
          <div className="account-email">{session.user.email ?? 'Signed in'}</div>
        </div>
      </div>

      {needsBilling ? (
        <div className="card">
          <h3 className="section-heading">Start your free trial</h3>
          <p className="info-text">
            Add a payment method to unlock saved history and your daily check limit. You are not charged until the trial ends.
          </p>
          <div className="billing-period-toggle" role="tablist" aria-label="Billing period">
            <button
              type="button"
              role="tab"
              aria-selected={billingPeriod === 'monthly'}
              className={`billing-period-opt ${billingPeriod === 'monthly' ? 'is-active' : ''}`}
              disabled={billingLoading || polling}
              onClick={() => setBillingPeriod('monthly')}
            >
              Monthly — $49
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={billingPeriod === 'yearly'}
              className={`billing-period-opt ${billingPeriod === 'yearly' ? 'is-active' : ''}`}
              disabled={billingLoading || polling}
              onClick={() => setBillingPeriod('yearly')}
            >
              Yearly — $439
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={billingPeriod === 'testing'}
              className={`billing-period-opt ${billingPeriod === 'testing' ? 'is-active' : ''}`}
              disabled={billingLoading || polling}
              onClick={() => setBillingPeriod('testing')}
            >
              Test — $1
            </button>
          </div>
          {displayError ? <p className="form-error" role="alert">{displayError}</p> : null}
          <button
            className="primary-btn"
            type="button"
            disabled={billingLoading || polling}
            onClick={() => void handleBillingAction()}
          >
            {billingLoading ? 'Opening Stripe…' : 'Continue to Stripe'}
          </button>
        </div>
      ) : null}

      {(polling || waitingForReady) && !needsBilling ? (
        <div className="card">
          <h3 className="section-heading">Confirming subscription</h3>
          <p className="info-text">
            {polling
              ? 'Waiting for Stripe to confirm your plan…'
              : 'Your account is almost ready.'}
          </p>
          {pollTimedOut ? (
            <>
              <p className="form-error" role="alert">Confirmation is taking longer than expected.</p>
              <button className="secondary-btn" type="button" onClick={() => void pollUntilReady()}>
                Check again
              </button>
            </>
          ) : null}
        </div>
      ) : null}

      {account && account.onboarding_status === 'ready' ? (
        <>
          {billingUpdated ? (
            <p className="notice success-notice">
              Billing details updated. Changes may take a moment to appear.
            </p>
          ) : null}

          {blocked ? (
            <p className="notice error-notice">
              Your plan needs attention before saved history and daily limits can update.
            </p>
          ) : null}

          {displayError ? <p className="form-error" role="alert">{displayError}</p> : null}

          <dl className="account-details">
            <div className="detail-row">
              <dt>Setup</dt>
              <dd>{labelOnboardingStatus(account.onboarding_status)}</dd>
            </div>
            <div className="detail-row">
              <dt>Access</dt>
              <dd>{labelAccessStatus(account.access_status)}</dd>
            </div>
            <div className="detail-row">
              <dt>Billing</dt>
              <dd>{labelPaymentStatus(account.payment_status)}</dd>
            </div>
            {trialEnd ? (
              <div className="detail-row">
                <dt>Trial ends</dt>
                <dd>{trialEnd}</dd>
              </div>
            ) : null}
            <div className="detail-row">
              <dt>Checks today</dt>
              <dd>
                {account.videos_checked_today} / {account.daily_limit}
              </dd>
            </div>
          </dl>

          <button
            className="primary-btn"
            type="button"
            disabled={billingLoading || polling}
            onClick={() => void handleBillingAction()}
          >
            {billingLoading ? 'Opening Stripe…' : primaryCtaLabel(action, blocked)}
          </button>
        </>
      ) : null}

      <button className="link-btn sign-out-btn" type="button" onClick={() => void handleSignOut()}>
        Sign out
      </button>
    </div>
  );
}
