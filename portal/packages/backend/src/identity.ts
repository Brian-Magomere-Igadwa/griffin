import { createHash } from 'node:crypto';

// Immutable OIDC subject is authoritative. User-editable emails and names are not.
export function cloudIdentity(subject: string) {
  if (typeof subject !== 'string' || !subject.trim()) {
    throw new Error('Identity provider returned no subject');
  }
  const id = createHash('sha256').update(`authentik:${subject}`).digest('hex').slice(0, 40);
  return {
    userRef: `user:default/u-${id}`,
    tenantRef: `group:default/t-${id}`,
  };
}
