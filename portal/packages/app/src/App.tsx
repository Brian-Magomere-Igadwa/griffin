import { createApp } from '@backstage/frontend-defaults';
import catalogPlugin from '@backstage/plugin-catalog/alpha';
import { OAuth2 } from '@backstage/core-app-api';
import CloudSignIn from './cloud/CloudSignIn';
import { cloudLayout } from './cloud/console/CloudLayout';
import { navModule } from './modules/nav';
import CloudQueueIcon from '@material-ui/icons/CloudQueue';
import type {
  OpenIdConnectApi,
  ProfileInfoApi,
  BackstageIdentityApi,
  SessionApi,
} from '@backstage/core-plugin-api';
import { SignInPageBlueprint } from '@backstage/plugin-app-react';
import {
  ApiBlueprint,
  PageBlueprint,
  createFrontendPlugin,
  createRouteRef,
  createApiRef,
  createFrontendModule,
  configApiRef,
  discoveryApiRef,
  oauthRequestApiRef,
  useApi,
} from '@backstage/frontend-plugin-api';

const cloudAuth = createApiRef<
  OpenIdConnectApi & ProfileInfoApi & BackstageIdentityApi & SessionApi
>().with({ id: 'auth.toy-cloud' });
const cloudRoute = createRouteRef();

const cloudAuthApi = ApiBlueprint.make({
  name: 'toy-cloud-auth',
  params: defineParams =>
    defineParams({
      api: cloudAuth,
      deps: {
        configApi: configApiRef,
        discoveryApi: discoveryApiRef,
        oauthRequestApi: oauthRequestApiRef,
      },
      factory: ({ configApi, discoveryApi, oauthRequestApi }) =>
        OAuth2.create({
          configApi,
          discoveryApi,
          oauthRequestApi,
          environment: configApi.getOptionalString('auth.environment'),
          provider: { id: 'oidc', title: 'griffin.', icon: () => null },
          defaultScopes: ['openid', 'profile', 'email'],
        }),
    }),
});

const cloudSignIn = SignInPageBlueprint.make({
  params: {
    loader: async () =>
      function SignIn(props) {
        const authApi = useApi(cloudAuth);
        return <CloudSignIn {...props} authApi={authApi} />;
      },
  },
});

export default createApp({
  features: [
    catalogPlugin,
    navModule,
    createFrontendPlugin({
      pluginId: 'cloud',
      extensions: [
        PageBlueprint.make({
          params: {
            path: '/cloud',
            noHeader: true,
            title: 'Cloud console',
            routeRef: cloudRoute,
            icon: <CloudQueueIcon fontSize="inherit" />,
            loader: async () => {
              const { default: CloudPage } = await import('./cloud/CloudPage');
              return <CloudPage />;
            },
          },
        }),
      ],
    }),
    createFrontendModule({
      pluginId: 'app',
      extensions: [cloudAuthApi, cloudSignIn, cloudLayout],
    }),
  ],
});
