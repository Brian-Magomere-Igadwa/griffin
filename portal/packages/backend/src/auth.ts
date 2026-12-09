import { createBackendModule } from '@backstage/backend-plugin-api';
import {
  authProvidersExtensionPoint,
  createOAuthProviderFactory,
} from '@backstage/plugin-auth-node';
import { oidcAuthenticator } from '@backstage/plugin-auth-backend-module-oidc-provider';
import { cloudIdentity } from './identity';
import { retryOidcInitialization } from './oidcInitialization';

export default createBackendModule({
  pluginId: 'auth',
  moduleId: 'toy-cloud-oidc',
  register(reg) {
    reg.registerInit({
      deps: { providers: authProvidersExtensionPoint },
      async init({ providers }) {
        providers.registerProvider({
          providerId: 'oidc',
          factory: createOAuthProviderFactory({
            authenticator: {
              ...oidcAuthenticator,
              initialize(input) {
                return retryOidcInitialization(() =>
                  oidcAuthenticator.initialize(input),
                );
              },
            },
            async signInResolver(info, ctx) {
              const { userRef, tenantRef } = cloudIdentity(
                info.result.fullProfile.userinfo.sub,
              );
              return ctx.issueToken({
                claims: { sub: userRef, ent: [userRef, tenantRef] },
              });
            },
          }),
        });
      },
    });
  },
});
