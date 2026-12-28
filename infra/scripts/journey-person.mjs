/** What a person does on the sign-in service's own pages (JRN-001). A person is
 * { email, password, page } and, once two-step sign-in is on, { secret }. */
import { createHmac } from 'node:crypto';

export async function enterPassword(person) {
  const { page } = person;
  await page.waitForSelector('#password');
  if (await page.locator('#username').isVisible()) await page.fill('#username', person.email);
  await page.fill('#password', person.password);
  await page.click('#kc-login');
}

/** RFC 6238. The engine accepts each code once. */
async function code(person) {
  let bits = '';
  for (const char of person.secret.replace(/[\s=]/g, '').toUpperCase()) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(char).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map(byte => parseInt(byte, 2)));
  for (;;) {
    // The engine also takes the next code, so the wait is at most one period.
    const now = Math.floor(Date.now() / 30_000), next = [now, now + 1].find(value => value > (person.usedCode ?? 0));
    if (next === undefined) { await new Promise(done => setTimeout(done, 500)); continue; }
    person.usedCode = next;
    const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(next));
    const digest = createHmac('sha1', key).update(counter).digest(), offset = digest.at(-1) & 0xf;
    return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
  }
}
export async function setUpAuthenticator(person) {
  const { page } = person;
  // The sign-in service may first want the password again.
  await page.waitForSelector('#kc-totp-settings-form, #password');
  if (await page.locator('#password').count()) await enterPassword(person);
  await page.waitForSelector('#kc-totp-settings-form');
  await page.click('#mode-manual');
  person.secret = (await page.textContent('#kc-totp-secret-key')).trim();
  await page.fill('#totp', await code(person));
  await page.fill('#userLabel', 'My phone');
  await page.click('#saveTOTPBtn');
}
export async function enterCode(person) {
  await person.page.waitForSelector('#kc-otp-login-form');
  await person.page.fill('#otp', await code(person));
  await person.page.click('#kc-login');
}

/** Removes the person's authenticator app from the security page, whatever the sign-in service asks first. */
export async function removeAuthenticator(person, origin) {
  const { page } = person;
  await page.goto(`${origin}/security`);
  await page.locator('a[href*="action=remove"]').filter({ visible: true }).first().click();
  for (;;) {
    await page.waitForSelector('#kc-accept, #password, #kc-otp-login-form');
    if (await page.locator('#kc-accept').count()) break;
    if (await page.locator('#password').count()) await enterPassword(person); else await enterCode(person);
  }
  await page.click('#kc-accept');
  await page.waitForURL(url => url.origin === origin && url.pathname === '/security');
}
