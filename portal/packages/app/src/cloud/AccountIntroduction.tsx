import { Icon } from './console/ui';

export default function AccountIntroduction() {
  return (
    <div className="hc-auth-onboarding">
      <h3>A space of your own.</h3>
      <p>
        Create an account to deploy applications, add databases and track usage
        in your own isolated workspace.
      </p>
      <a
        className="hc-auth-secondary"
        href="/auth/if/flow/homelab-cloud-enrollment/"
      >
        Create an account
        <Icon name="arrow" />
      </a>
      <p className="hc-auth-hint">
        After signup, return here to sign in and create your first environment.
      </p>
      <details>
        <summary>First time connecting?</summary>
        <p>
          Connect to the household network and trust the Griffin household
          certificate. You do not need Talos configuration or physical-cluster
          credentials. Your account starts with your own workspace;
          administrator access is managed separately.
        </p>
      </details>
    </div>
  );
}
