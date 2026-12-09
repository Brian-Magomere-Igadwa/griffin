import { useEffect, useState } from 'react';
import { identityApiRef, useApi } from '@backstage/core-plugin-api';
import CloudConsole from './console/CloudConsole';
import { useCloudApi } from './console/api';

export default function CloudPage() {
  const api = useCloudApi();
  const identity = useApi(identityApiRef);
  const [displayName, setDisplayName] = useState('Your account');
  useEffect(() => {
    let active = true;
    identity
      .getProfileInfo()
      .then((profile) => {
        if (active && profile.displayName) setDisplayName(profile.displayName);
      })
      .catch(() => {
        /* Core cloud APIs still determine account access. */
      });
    return () => {
      active = false;
    };
  }, [identity]);
  return (
    <CloudConsole
      api={api}
      displayName={displayName}
      signOut={() => identity.signOut()}
    />
  );
}
