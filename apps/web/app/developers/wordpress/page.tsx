import { PublicNavigationLink as Link } from '@/components/browsing-preferences';
import { DeveloperPage } from '@/components/developer-docs';
import plugin from '@/public/downloads/wordpress/latest.json';

export const metadata = { title: 'WordPress plugin', description: 'Connect a WordPress or WooCommerce site to AccessLobby sign-in with a plugin.' };
const file = plugin.package.slice(plugin.package.lastIndexOf('/') + 1);

export default function WordPressGuide() {
  return <DeveloperPage current="/developers/wordpress" title="Connect a WordPress site"
    lede="A plugin adds AccessLobby sign-in to WordPress and WooCommerce. Accounts, orders and roles stay on your site.">
    <section id="download"><h2>Download</h2>
      <p>This is a beta. We have tested it on WordPress and WooCommerce sites that we set up, not on a live site yet. Try it on a copy of your site first.</p>
      <p><a className="button button-primary" href={`/downloads/wordpress/${file}`} download>Download version {plugin.version}</a></p>
      <dl><div><dt>Needs</dt><dd>WordPress {plugin.requires} or newer, PHP {plugin.requires_php} or newer, and HTTPS</dd></div>
        <div><dt>Tested to</dt><dd>WordPress {plugin.tested}</dd></div>
        <div><dt>SHA-256</dt><dd><code>{plugin.sha256}</code></dd></div></dl>
      <p>WordPress Multisite does not work with it.</p></section>

    <section id="connect"><h2>Connect your site</h2>
      <ol className="developer-steps">
        <li><strong>Back up your site.</strong> Make a copy of the files and the database that you can go back to.</li>
        <li><strong>Install the plugin.</strong> In WordPress, open Plugins, Add Plugin, Upload Plugin, and choose the ZIP file. Activate it. Nothing changes for visitors yet.</li>
        <li><strong>Request the connection.</strong> Sign in to AccessLobby in the same browser. Then open Settings, AccessLobby in WordPress and choose “Open the request form with these filled in”.</li>
        <li><strong>Prove your domain.</strong> Add the DNS record that AccessLobby shows you. AccessLobby then reviews the request. Sites of other companies cannot be approved yet.</li>
        <li><strong>Enter your client ID.</strong> Copy it from your app’s page here into step 2 of the plugin, and save.</li>
        <li><strong>Check the site.</strong> Choose “Check this site”. It tests HTTPS, the clock, caching, security plugins and the registration, and says what to fix.</li>
        <li><strong>Try it.</strong> In a private window, sign in with a test account, then sign out.</li>
      </ol></section>

    <section id="people"><h2>People who already have an account on your site</h2>
      <p>They sign in with their site password once, open their profile or account page and choose “Connect AccessLobby”. The plugin never joins two accounts because their email addresses match.</p>
      <p>To let new people in, turn on “Create an account here when someone new signs in with AccessLobby”. They become subscribers or customers. You give every other role yourself.</p></section>

    <section id="only"><h2>Use AccessLobby only</h2>
      <p>Start with “WordPress + AccessLobby”, which keeps site passwords working. When your team has connected its accounts, you can switch to “AccessLobby only”. The plugin first asks for a backup, a tested emergency way in for an administrator, and your confirmation that everyone will be signed out once.</p></section>

    <section id="problems"><h2>If something goes wrong</h2>
      <dl className="developer-errors">
        <div><dt>Sign-in page does not open</dt><dd>A “hide login” setting moved wp-login.php. Turn that setting off in your security plugin.</dd></div>
        <div><dt>“This sign-in took too long”</dt><dd>A cache is storing sign-in pages. Exclude wp-login.php from your cache plugin, host cache and CDN.</dd></div>
        <div><dt>Pages still show the old sign-in after you change a setting</dt><dd>Clear your host cache and CDN. The plugin clears WP Super Cache, WP Rocket, W3 Total Cache, LiteSpeed Cache and SiteGround Speed Optimizer itself.</dd></div>
        <div><dt>Sign-out reaches the site late</dt><dd>A firewall blocks the sign-out notice address shown in step 1 of the plugin. Allow POST requests to it.</dd></div>
        <div><dt>You want to stop</dt><dd>Deactivate the plugin. Site passwords work again, and no account or order is removed.</dd></div>
      </dl>
      <p>An error page shows a support code. Send that code and the time to <Link href="/help#support">support</Link>, never a password or a link from your address bar.</p></section>

    <section id="updates"><h2>Updates</h2>
      <p>New versions come from this website and appear on the Plugins page like any other update. The plugin installs one only if it matches the published checksum.</p></section>
  </DeveloperPage>;
}
