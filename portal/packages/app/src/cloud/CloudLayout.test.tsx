import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { CloudAwareLayout } from './console/CloudLayout';

// Use the deployed override: testing only PageBlueprint's default misses this regression.
const productionConfig = readFileSync(
  resolve(__dirname, '../../../../app-config.yaml'),
  'utf8',
);
const consolePath = /- page:cloud:\s+config:\s+path:\s+(\S+)/.exec(
  productionConfig,
)?.[1];
if (!consolePath) throw new Error('Production cloud route is missing');

it.each(['/', '/cloud'])(
  'opens the configured console from %s after authentication',
  async entry => {
    render(
      <MemoryRouter initialEntries={[entry]}>
        <CloudAwareLayout
          navigation={<nav>Backstage navigation</nav>}
          content={
            <Routes>
              <Route
                path={consolePath}
                element={<h1>Signed-in cloud console</h1>}
              />
              <Route path="*" element={<h1>Page not found</h1>} />
            </Routes>
          }
        />
      </MemoryRouter>,
    );
    expect(
      await screen.findByRole('heading', { name: 'Signed-in cloud console' }),
    ).toBeVisible();
    expect(
      screen.queryByRole('heading', { name: 'Page not found' }),
    ).toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();
  },
);
