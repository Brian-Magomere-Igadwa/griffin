import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { BackstageSidebar } from './Sidebar';

jest.mock('@backstage/core-components', () => ({
  Sidebar: ({ children }: any) => <nav>{children}</nav>,
  SidebarDivider: () => <hr />,
  SidebarGroup: ({ children }: any) => <div>{children}</div>,
  SidebarScrollWrapper: ({ children }: any) => <div>{children}</div>,
  SidebarSpace: () => null,
  SidebarItem: ({ to, text }: any) => <a href={to}>{text}</a>,
}));
jest.mock('./SidebarLogo', () => ({ SidebarLogo: () => <span>Griffin</span> }));
// These are deliberately absent from App.features. A route must not instantiate
// widgets from them and fail with a missing API implementation.
jest.mock('@backstage/plugin-notifications', () => ({
  NotificationsSidebarItem: () => {
    throw new Error('Unconfigured notifications API');
  },
}));
jest.mock('@backstage/plugin-search', () => ({
  SidebarSearchModal: () => {
    throw new Error('Unconfigured search API');
  },
}));

function props() {
  const entries = new Map([
    ['page:catalog', { href: '/catalog', title: 'Catalog', icon: <span /> }],
  ]);
  return {
    navItems: {
      withComponent: (component: any) => ({
        take: (id: string) => {
          const entry = entries.get(id);
          entries.delete(id);
          return entry ? component(entry) : null;
        },
        rest: () => [...entries.values()].map(component),
      }),
    },
  } as any;
}
it('catalog navigation renders without uninstalled plugin APIs and returns to the console', () => {
  render(
    <MemoryRouter initialEntries={['/catalog']}>
      <BackstageSidebar {...props()} />
    </MemoryRouter>,
  );
  expect(screen.getByText('Catalog')).toBeInTheDocument();
  expect(screen.getByText('Cloud console').closest('a')).toHaveAttribute(
    'href',
    '/cloud',
  );
});
it('the console route continues to own its sidebar', () => {
  const { container } = render(
    <MemoryRouter initialEntries={['/cloud?view=overview']}>
      <BackstageSidebar {...props()} />
    </MemoryRouter>,
  );
  expect(container).toBeEmptyDOMElement();
});
