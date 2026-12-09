import {
  coreServices, createBackendModule,
  type UserInfoService,
} from '@backstage/backend-plugin-api';
import {
  AuthorizeResult, isResourcePermission,
  type PolicyDecision,
} from '@backstage/plugin-permission-common';
import type {
  PermissionPolicy, PolicyQuery, PolicyQueryUser,
} from '@backstage/plugin-permission-node';
import { policyExtensionPoint } from '@backstage/plugin-permission-node/alpha';
import {
  catalogConditions, createCatalogConditionalDecision,
} from '@backstage/plugin-catalog-backend/alpha';

export class CloudPolicy implements PermissionPolicy {
  constructor(private readonly userInfo: UserInfoService) {}

  async handle(request: PolicyQuery, user?: PolicyQueryUser): Promise<PolicyDecision> {
    if (!user || request.permission.name !== 'catalog.entity.read') {
      return { result: AuthorizeResult.DENY };
    }
    if (isResourcePermission(request.permission, 'catalog-entity')) {
      const { ownershipEntityRefs } = await this.userInfo.getUserInfo(user.credentials);
      return createCatalogConditionalDecision(
        request.permission,
        catalogConditions.isEntityOwner({ claims: ownershipEntityRefs }),
      );
    }
    return { result: AuthorizeResult.DENY };
  }
}

export default createBackendModule({
  pluginId: 'permission',
  moduleId: 'toy-cloud-policy',
  register(reg) {
    reg.registerInit({
      deps: { policy: policyExtensionPoint, userInfo: coreServices.userInfo },
      async init({ policy, userInfo }) {
        policy.setPolicy(new CloudPolicy(userInfo));
      },
    });
  },
});
