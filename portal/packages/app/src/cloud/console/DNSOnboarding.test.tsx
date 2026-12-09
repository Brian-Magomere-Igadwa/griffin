import { fireEvent, render, screen } from '@testing-library/react';
import { DNSOnboarding } from './DNSOnboarding';
it('shows device-specific setup, rollback and a real named HTTPS image probe', () => {
  const image = document.createElement('img');
  const create = jest.spyOn(global, 'Image').mockImplementation(() => image);
  render(<DNSOnboarding />);
  fireEvent.change(screen.getByLabelText('Device operating system'), {
    target: { value: 'Linux' },
  });
  expect(
    screen.getByText(/nmcli connection show/, { selector: 'pre' }),
  ).toBeInTheDocument();
  fireEvent.click(
    screen.getByRole('button', { name: 'Check friendly names & HTTPS' }),
  );
  expect(image.src).toMatch(
    /^https:\/\/cloud\.homelab\.infra\/android-chrome-192x192.png\?check=/,
  );
  fireEvent.load(image);
  expect(screen.getByRole('status')).toHaveTextContent('Verified');
  expect(screen.getByText('Restore automatic DNS')).toBeInTheDocument();
  create.mockRestore();
});
