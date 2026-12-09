import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import CloudSignIn from './CloudSignIn';

it('opens authentication only after an explicit click and permits retry', async () => {
  const getBackstageIdentity = jest
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('Popup closed'));
  const authApi = { getBackstageIdentity } as any;
  render(<CloudSignIn authApi={authApi} onSignInSuccess={jest.fn()} />);
  await waitFor(() =>
    expect(getBackstageIdentity).toHaveBeenCalledWith({ optional: true }),
  );
  expect(getBackstageIdentity).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Sign in to griffin' }));
  await screen.findByRole('alert');
  expect(getBackstageIdentity).toHaveBeenLastCalledWith({ instantPopup: true });
  expect(
    screen.getByRole('button', { name: 'Sign in to griffin' }),
  ).toBeEnabled();
  expect(
    screen.getByRole('link', { name: 'Create an account' }),
  ).toHaveAttribute('href', '/auth/if/flow/homelab-cloud-enrollment/');
});
