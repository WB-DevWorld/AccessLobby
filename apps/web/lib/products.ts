/**
 * AccessLobby's seven product families, as people see them (decision PRD-002).
 * This is the one place their names, state and limits are written. Move an item
 * from `later` to `now` only in the change that makes it work in this release.
 */
export type ProductState = 'available' | 'partial' | 'planned';

export type ProductFamily = {
  slug: string; name: string; state: ProductState;
  /** One plain line that says what a person gets, readable without the name. */
  summary: string;
  audience: string;
  now: readonly string[];
  later: readonly string[];
  /** Where a person does it today. The page itself asks for sign-in when needed. */
  action?: { href: string; label: string };
};

export const productStateLabel: Record<ProductState, string> = {
  available: 'Available', partial: 'Partly available', planned: 'Not yet available',
};

export const productFamilies: readonly ProductFamily[] = [
  {
    slug: 'accounts', name: 'Accounts', state: 'available',
    summary: 'One personal account for signing in to supported apps.',
    audience: 'For everyone',
    now: ['Sign in to supported apps with one account and one lasting ID', 'Add two-step sign-in or a passkey',
      'See recorded app sessions and sign out other devices', 'Reset a forgotten password by email',
      'Save a recovery key in case you lose your email address'],
    later: ['Getting back in without your email or a saved recovery key'],
    action: { href: '/account', label: 'Open your account' },
  },
  {
    slug: 'organizations', name: 'Organizations', state: 'available',
    summary: 'A shared place for a company or team, its people and their roles.',
    audience: 'For companies, associations and teams',
    now: ['Create an organization and choose when you act for it', 'Invite people by email address or AccessLobby ID',
      'Make people owners, administrators or members, or remove them, after seeing what changes',
      'Keep billing, technical and security contacts', 'Arrange people into branches, departments and teams',
      'Choose which one organization a connected app sees',
      'Give staff an app through their organization, by job, team or request, with end dates, holiday cover, guests and suppliers'],
    later: ['Permissions that an app defines for itself: for now, apps use six shared ones'],
    action: { href: '/contexts', label: 'Open your organizations' },
  },
  {
    slug: 'identity-infrastructure', name: 'Identity Infrastructure', state: 'partial',
    summary: 'AccessLobby sign-in for the apps and websites you run.',
    audience: 'For developers and app owners',
    now: ['Request a connection for a web app', 'Prove your domain and follow the review',
      'Decide who may enter your app', 'Check how your app is using AccessLobby', 'Add and replace your app’s keys', 'Keep the live and test versions of an app together', 'Read the developer guide and the API description', 'Add sign-in to a Node.js, Next.js, PHP, Laravel or Python app with a code kit',
      'Connect a WordPress or WooCommerce site with a plugin (beta)'],
    later: ['WordPress sites: the first trial on a live site',
      'Apps from outside publishers: every app needs AccessLobby’s approval first',
      'Managed services for large companies'],
    action: { href: '/apps/manage', label: 'Open developer tools' },
  },
  {
    slug: 'trust-and-governance', name: 'Trust and Governance', state: 'partial',
    summary: 'See and control who has access, and what is held about you.',
    audience: 'For people, app owners and organizations',
    now: ['See the apps connected to you and disconnect them', 'Give, end or set an end date for entry to an app you manage',
      'See a record of what you agreed to share with each app', 'Download your data and ask for your account to be deleted',
      'Read how your account is protected and what is not in place yet, on the Privacy and trust page',
      'See who has access across an organization, and download it', 'Review access regularly, with reviews that start and close by themselves'],
    later: ['Results of identity and business checks'],
    action: { href: '/apps/connected', label: 'See your connected apps' },
  },
  {
    slug: 'discovery', name: 'Discovery', state: 'available',
    summary: 'Find apps that work with your account, and the organizations behind them.',
    audience: 'For everyone',
    now: ['Search listed apps and organizations in one place', 'See after you sign in whether you can enter an app',
      'Describe your app or organization and choose whether to list it', 'Add a category and pictures to your app’s page, and find related apps', 'Keep favourite apps and see the ones you used recently'],
    later: [],
    action: { href: '/directory', label: 'Open the directory' },
  },
  {
    slug: 'intelligence', name: 'Intelligence', state: 'available',
    summary: 'Reports on how people find and use apps.',
    audience: 'For app owners and organizations',
    now: ['See how many people join and come back to an app you manage', 'See how often your app or organization is found in the directory',
      'Compare your app with other apps together, once enough apps use AccessLobby to keep each one private'],
    later: [],
    action: { href: '/apps/manage', label: 'Open developer tools' },
  },
  {
    slug: 'machine-identity', name: 'Machine Identity', state: 'partial',
    summary: 'Separate identities for software, services and AI agents.',
    audience: 'For developers and organizations',
    now: ['Give a service or AI agent its own identity, with an owner and an end date', 'Choose which of your apps it may use',
      'Let it sign in with its own key, and stop it at any time', 'Let it use an app that belongs to someone else, after that owner says yes',
      'Decide in which app an AI agent may act for you, what it may do and until when',
      'Have it ask you each time before it changes something'],
    later: ['An email when an agent waits for your answer'],
    action: { href: '/apps/manage/agents', label: 'Open services and agents' },
  },
];
