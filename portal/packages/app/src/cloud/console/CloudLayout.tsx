import { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { SidebarPage } from '@backstage/core-components';
import {
  coreExtensionData,
  createExtension,
  createExtensionInput,
} from '@backstage/frontend-plugin-api';

/** Preserve Backstage layouts outside the console without retaining its sidebar padding inside it. */
export function CloudAwareLayout({
  navigation,
  content,
}: {
  navigation: ReactNode;
  content: ReactNode;
}) {
  const location = useLocation();
  if (location.pathname === '/') return <Navigate to="/cloud" replace />;
  if (location.pathname === '/cloud' || location.pathname.startsWith('/cloud/'))
    return <>{content}</>;
  return (
    <SidebarPage>
      {navigation}
      {content}
    </SidebarPage>
  );
}

export const cloudLayout = createExtension({
  name: 'layout',
  attachTo: { id: 'app/root', input: 'children' },
  inputs: {
    nav: createExtensionInput([coreExtensionData.reactElement], {
      singleton: true,
    }),
    content: createExtensionInput([coreExtensionData.reactElement], {
      singleton: true,
    }),
  },
  output: [coreExtensionData.reactElement],
  factory: ({ inputs }) => [
    coreExtensionData.reactElement(
      <CloudAwareLayout
        navigation={inputs.nav.get(coreExtensionData.reactElement)}
        content={inputs.content.get(coreExtensionData.reactElement)}
      />,
    ),
  ],
});
