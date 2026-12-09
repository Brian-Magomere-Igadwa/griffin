import {
  Sidebar,
  SidebarDivider,
  SidebarGroup,
  SidebarItem,
  SidebarScrollWrapper,
  SidebarSpace,
} from '@backstage/core-components';
import {
  NavContentBlueprint,
  type NavContentComponentProps,
} from '@backstage/plugin-app-react';
import { useLocation } from 'react-router-dom';
import { SidebarLogo } from './SidebarLogo';
import MenuIcon from '@material-ui/icons/Menu';
import CloudQueueIcon from '@material-ui/icons/CloudQueue';
import SettingsIcon from '@material-ui/icons/Settings';

export function BackstageSidebar({ navItems }: NavContentComponentProps) {
  const location = useLocation();
  if (location.pathname === '/cloud' || location.pathname.startsWith('/cloud/'))
    return null;
  const nav = navItems.withComponent(item => (
    <SidebarItem icon={() => item.icon} to={item.href} text={item.title} />
  ));
  // Only render pages installed in the app. The old hard-coded search and
  // notifications widgets required API implementations absent from this app,
  // throwing before the otherwise registered catalog page could render.
  nav.take('page:cloud');
  return (
    <Sidebar>
      <SidebarLogo />
      <SidebarItem icon={CloudQueueIcon} to="/cloud" text="Cloud console" />
      <SidebarDivider />
      <SidebarGroup label="Menu" icon={<MenuIcon />}>
        {nav.take('page:home')}
        {nav.take('page:catalog')}
        {nav.take('page:scaffolder')}
        <SidebarScrollWrapper>
          {nav.rest({ sortBy: 'title' })}
        </SidebarScrollWrapper>
      </SidebarGroup>
      <SidebarSpace />
      <SidebarDivider />
      <SidebarGroup label="Settings" icon={<SettingsIcon />} to="/settings">
        {nav.take('page:app-visualizer')}
        {nav.take('page:user-settings')}
      </SidebarGroup>
    </Sidebar>
  );
}

export const SidebarContent = NavContentBlueprint.make({
  params: { component: BackstageSidebar },
});
