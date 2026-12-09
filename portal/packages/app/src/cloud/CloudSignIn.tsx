import { useEffect, useState } from 'react';
import { UserIdentity } from '@backstage/core-components';
import type {
  BackstageIdentityApi,
  ProfileInfoApi,
  SessionApi,
  SignInPageProps,
} from '@backstage/core-plugin-api';
import AccountIntroduction from './AccountIntroduction';
import { Icon } from './console/ui';
import './signin.css';

type AuthApi = BackstageIdentityApi & ProfileInfoApi & SessionApi;
export default function CloudSignIn({
  authApi,
  onSignInSuccess,
}: SignInPageProps & { authApi: AuthApi }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    authApi
      .getBackstageIdentity({ optional: true })
      .then(result => {
        if (active && result)
          onSignInSuccess(
            UserIdentity.create({ identity: result.identity, authApi }),
          );
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [authApi, onSignInSuccess]);
  async function signIn() {
    setBusy(true);
    setError('');
    try {
      const result = await authApi.getBackstageIdentity({ instantPopup: true });
      if (!result)
        throw new Error('Sign-in was not completed. Please try again.');
      onSignInSuccess(
        UserIdentity.create({ identity: result.identity, authApi }),
      );
    } catch (e) {
      setError(
        e instanceof Error ? e.message : 'Unable to sign in. Please try again.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="hc-auth">
      <section className="hc-auth-story" aria-label="Welcome to griffin">
        <a
          className="hc-auth-brand"
          href="/cloud"
          aria-label="griffin. Cloud console"
        >
          <span className="hc-auth-mark">
            <Icon name="cloud" />
          </span>
          <strong>
            griffin<em>.</em>
            <small>Your own little cloud</small>
          </strong>
        </a>
        <p className="hc-auth-eyebrow">
          A little cloud. Endless possibilities.
        </p>
        <h1>
          Your next idea
          <br />
          starts here.
        </h1>
        <p>
          Your own space to build, deploy and explore. Real infrastructure, a
          clear view of your resources, and room to experiment.
        </p>
        <ol className="hc-auth-steps">
          <li>
            <strong>Make yourself at home</strong>
            <span>Create your account and get your own workspace.</span>
          </li>
          <li>
            <strong>Shape your environment</strong>
            <span>Bring an application and add the services it needs.</span>
          </li>
          <li>
            <strong>Watch it come to life</strong>
            <span>Track health, resources and usage in your console.</span>
          </li>
        </ol>
        <small>Built for curious people on the household network.</small>
      </section>
      <section className="hc-auth-card" aria-labelledby="signin-heading">
        <p className="hc-auth-eyebrow">Your workspace awaits</p>
        <h2 id="signin-heading">Welcome back.</h2>
        <p>Sign in to pick up where you left off.</p>
        <button className="hc-auth-primary" disabled={busy} onClick={signIn}>
          {busy ? 'Opening sign-in…' : 'Sign in to griffin'}
          {!busy && <Icon name="arrow" />}
        </button>
        {error && (
          <p role="alert" className="hc-auth-error">
            {error}
          </p>
        )}
        <div className="hc-auth-divider">
          <span>New around here?</span>
        </div>
        <AccountIntroduction />
      </section>
    </main>
  );
}
