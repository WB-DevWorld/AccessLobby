/** What the page shows. `address` is the public address that the monitoring stack
 * checks (PROBE_URLS there). It is matched on the host and never shown or returned. */
export const services = [
  { id: 'sign-in', environment: 'live', name: 'Sign-in', about: 'Signing in, creating an account and resetting a password', address: 'https://accounts.accesslobby.com' },
  { id: 'account-pages', environment: 'live', name: 'Website and account pages', about: 'Your account, organizations and apps', address: 'https://app.accesslobby.com' },
  { id: 'app-connections', environment: 'live', name: 'Connections for apps', about: 'What connected apps ask AccessLobby, such as who belongs to an organization', address: 'https://api.accesslobby.com' },
  { id: 'test-sign-in', environment: 'test', name: 'Sign-in', about: 'Test accounts only', address: 'https://stagingiam.accesslobby.com' },
  { id: 'test-account-pages', environment: 'test', name: 'Website and account pages', about: 'Test accounts and organizations', address: 'https://staging.accesslobby.com' },
  { id: 'test-app-connections', environment: 'test', name: 'Connections for apps', about: 'For apps that are being built or tested', address: 'https://stagingapi.accesslobby.com' },
];
