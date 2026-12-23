const messages: Record<string, string> = {
  invalid_organization_name: 'Enter an organization name between 2 and 120 characters.',
  invalid_invitation: 'Enter a valid AccessLobby ID and choose a role.',
  invalid_inviter_name: 'Enter your name in 2 to 80 characters without a link, email address or phone number, or leave it blank.',
  person_not_found: 'That active AccessLobby ID could not be found.',
  already_a_member: 'This person is already a member.',
  invalid_email_invitation: 'Enter one complete email address, such as name@example.com, and choose a role.',
  email_invitation_pending: 'This address already has an invitation waiting for an answer. Share its link, or withdraw it and invite again.',
  pending_invitation_limit: 'This organization has 100 email invitations waiting. Withdraw some, or wait until they are answered or expire.',
  daily_invitation_limit: 'The limit of 50 email invitations a day has been reached. Try again tomorrow.',
  too_many_changes: 'Too many changes in a short time. Nothing was changed. Wait a minute, then try again.',
  invitation_pending: 'This person already has a pending invitation.',
  invitation_not_found: 'The invitation expired or is no longer available.',
  membership_permission_denied: 'Your current organization role cannot make this change.',
  member_not_found: 'This person is not an active member.',
  last_owner: 'Assign another owner before this owner leaves or changes role.',
  organization_not_found: 'This organization is unavailable to your account.',
  invalid_role: 'Choose a supported organization role.',
  stale_member_role: 'This person’s role was changed after you opened the page, so your change was not saved. Check their current role below, then try again.',
  stale_organization_profile: 'The organization type or category was changed after you opened the page, so your change was not saved. Check the current values below, then try again.',
  identity_unavailable: 'Account information is temporarily unavailable. Please try again.',
  cannot_invite_self: 'You already belong to this organization.',
  action_unconfirmed: 'The change could not be confirmed. Check the current page before trying again.',
  invalid_organization_type: 'Choose one of the listed organization types, or leave it not set.',
  invalid_business_category: 'Enter a business category between 2 and 80 characters, or leave it blank.',
};
export function contextError(code?: string): string | null { return typeof code === 'string' && Object.hasOwn(messages, code) ? messages[code]! : null; }

const notices: Record<string, string> = { selected: 'Account view updated.', created: 'Organization created. You are its first owner.', invite: 'Invitation created.', accept: 'Invitation accepted.', decline: 'Invitation declined.', revoke: 'Invitation revoked.', role: 'Organization role updated.', remove: 'Member removed.', leave: 'You have left the organization.', profile: 'Organization type and category saved.' };
export function contextNotice(code?: string): string | null { return typeof code === 'string' && Object.hasOwn(notices, code) ? notices[code]! : null; }
