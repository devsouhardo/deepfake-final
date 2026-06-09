import { createClient } from '../supabase/client';
import { syncSessionToServiceWorker } from './session';

function parseOAuthCallbackUrl(responseUrl: string): URL {
  try {
    return new URL(responseUrl);
  } catch {
    throw new Error('OAuth completed with an invalid redirect URL.');
  }
}

export async function signInWithGoogle(): Promise<void> {
  const supabase = createClient();
  const redirectTo = chrome.identity.getRedirectURL();

  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo,
      skipBrowserRedirect: true
    }
  });

  if (error) {
    throw error;
  }
  if (!data.url) {
    throw new Error('Google sign-in did not return an authorization URL.');
  }

  const responseUrl = await new Promise<string>((resolve, reject) => {
    chrome.identity.launchWebAuthFlow({ url: data.url, interactive: true }, (callbackUrl) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!callbackUrl) {
        reject(new Error('Google sign-in was canceled.'));
        return;
      }
      resolve(callbackUrl);
    });
  });

  const url = parseOAuthCallbackUrl(responseUrl);
  const code = url.searchParams.get('code');
  if (code) {
    const { data: exchangeData, error: exchangeError } =
      await supabase.auth.exchangeCodeForSession(code);
    if (exchangeError) {
      throw exchangeError;
    }
    if (exchangeData.session) {
      await syncSessionToServiceWorker(exchangeData.session);
    }
    return;
  }

  const hashParams = new URLSearchParams(url.hash.replace(/^#/, ''));
  const accessToken = hashParams.get('access_token');
  const refreshToken = hashParams.get('refresh_token');
  if (accessToken && refreshToken) {
    const { data: sessionData, error: sessionError } = await supabase.auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken
    });
    if (sessionError) {
      throw sessionError;
    }
    if (sessionData.session) {
      await syncSessionToServiceWorker(sessionData.session);
    }
    return;
  }

  throw new Error('Google sign-in completed but no session was returned.');
}
