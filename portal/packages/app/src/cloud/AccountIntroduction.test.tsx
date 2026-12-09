import { fireEvent, render, screen } from '@testing-library/react';
import AccountIntroduction from './AccountIntroduction';

it('makes same-origin self-service enrollment discoverable without operator credentials', () => {
  render(<AccountIntroduction />);
  expect(
    screen.getByRole('link', { name: 'Create an account' }),
  ).toHaveAttribute('href', '/auth/if/flow/homelab-cloud-enrollment/');
  fireEvent.click(screen.getByText('First time connecting?'));
  expect(screen.getByText(/You do not need Talos configuration/)).toBeVisible();
  expect(
    screen.getByText(/After signup, return here to sign in/),
  ).toBeVisible();
});
