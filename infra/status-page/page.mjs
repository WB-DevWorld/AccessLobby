import { createHash } from 'node:crypto';
import { HISTORY_DAYS } from './status.mjs';

const escape = value => String(value).replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);
const HELP = 'https://app.accesslobby.com/help#support';
const SHOWN = 10;

const labels = { working: 'Working', errors: 'Working, with errors', checking: 'Checking', not_working: 'Not working', unknown: 'Not known' };
const tones = { working: 'success', errors: 'warning', checking: 'warning', not_working: 'danger', unknown: 'quiet' };
const shapes = {
  working: '<path d="m5 10.5 3.2 3.2L15 7"/>',
  errors: '<path d="M10 5.5v5.5M10 14.2v.1"/>',
  checking: '<path d="M10 5.8V10l2.8 1.8"/>',
  not_working: '<path d="m6.5 6.5 7 7m0-7-7 7"/>',
  unknown: '<path d="M7.8 8a2.2 2.2 0 1 1 3.3 1.9c-.7.4-1.1.8-1.1 1.6M10 14.2v.1"/>',
};
const icon = state => `<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8.5"/>${shapes[state]}</svg>`;

/** UTC in the page; the script changes it to the reader's own time. */
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const dayAndClock = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const time = (at, long = false) => `<time datetime="${new Date(at).toISOString()}"${long ? ' data-long' : ''}>${(long ? dayAndClock : clock).format(at)} UTC</time>`;

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
export function lasted(milliseconds) {
  const minutes = Math.max(1, Math.round(milliseconds / 60_000));
  if (minutes < 60) return `about ${plural(minutes, 'minute')}`;
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return `about ${plural(hours, 'hour')}${rest ? ` ${plural(rest, 'minute')}` : ''}`;
}
const joined = names => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

function headline({ overall, services }) {
  const live = services.filter(service => service.environment === 'live');
  const down = live.filter(service => service.state === 'not_working');
  const signIn = live.find(service => service.id === 'sign-in');
  switch (overall) {
    case 'working': return ['AccessLobby is working', 'Every part answered its last check.'];
    case 'errors': return ['AccessLobby is working, with some errors', 'Some requests failed in the last 30 minutes. If something fails for you, try again.'];
    case 'checking': return ['A check just failed', 'It may be a short interruption, for example while an update is installed. We check again every 30 seconds.'];
    case 'unknown': return live.every(service => service.state === 'unknown')
      ? ['We cannot tell whether AccessLobby is working', 'Our checks are not reporting. AccessLobby itself may be working normally.']
      : ['We cannot check all of AccessLobby', 'Some of our checks are not reporting. That part may be working normally.'];
    default: return [down.length === live.length ? 'AccessLobby is not working' : signIn?.state === 'not_working' ? 'Sign-in is not working' : 'Part of AccessLobby is not working',
      signIn?.state === 'not_working' ? 'You cannot sign in right now. An app you already have open may keep working for a while.' : 'If you were saving a change, check it when this part works again. It may not have been saved.'];
  }
}

const row = service => `<li><div><h3>${escape(service.name)}</h3><p>${escape(service.about)}</p></div><p class="state ${tones[service.state]}">${icon(service.state)}<span>${labels[service.state]}${service.since ? `<small>Since ${time(service.since, true)}</small>` : ''}</span></p></li>`;
const list = services => `<ul class="services">${services.map(row).join('')}</ul>`;

function past({ history, services }) {
  if (!history?.complete) return '<p>The record of earlier interruptions cannot be read right now.</p>';
  const names = new Map(services.map(service => [service.id, service.name]));
  const whole = history.at - history.from > (HISTORY_DAYS - 0.1) * 86_400_000;
  const events = history.interruptions;
  const going = event => services.some(service => service.since && event.services.includes(service.id) && service.since <= event.start);
  const period = whole ? `the last ${HISTORY_DAYS} days` : `the time since ${time(history.from, true)}, when this record starts`;
  const gap = history.missedMs > 600_000 ? `<p>Our checks themselves were missing for ${lasted(history.missedMs)} in this time. We do not know what happened then.</p>` : '';
  if (!events.length) return `<p>We saw no interruption in ${period}.</p>${gap}`;
  return `<ul class="past">${events.slice(0, SHOWN).map(event => `<li><strong>${time(event.start, true)}</strong><span>${escape(joined(event.services.map(id => names.get(id))))}, ${going(event) ? 'not over yet' : lasted(event.end - event.start)}</span></li>`).join('')}</ul>${events.length > SHOWN ? `<p>And ${events.length - SHOWN} earlier.</p>` : ''}<p>This covers ${period}. A single failed check is not listed.</p>${gap}`;
}

function styles(tokens) {
  const colours = mode => Object.entries(tokens.color).map(([name, value]) => `--${name}:${value[mode]}`).join(';');
  return `:root{color-scheme:light dark;${colours('light')};--radius:${tokens.size['radius-surface']}}
@media(prefers-color-scheme:dark){:root{${colours('dark')}}}
*{box-sizing:border-box}body{margin:0;background:var(--canvas);color:var(--text);font:1rem/1.5 ${tokens.font['family-sans']}}
header,main,footer{width:min(100%,46rem);margin:0 auto;padding:1.5rem 1.25rem}
.brand{display:flex;align-items:center;gap:.6rem;margin:0;color:var(--text);font-weight:750;font-size:1.15rem}.brand svg{width:1.9rem;height:1.9rem;color:var(--action-primary)}
h1{margin:0;font-size:clamp(1.6rem,1.2rem + 2vw,2.2rem);line-height:1.2;letter-spacing:-.02em;text-wrap:balance}h2{margin:2.5rem 0 .75rem;font-size:1.25rem;line-height:1.3}h3{margin:0;font-size:1rem;overflow-wrap:anywhere}
p{margin:.5rem 0 0;color:var(--text-muted);overflow-wrap:anywhere}main{padding-top:1rem}
.now{display:grid;grid-template-columns:auto 1fr;gap:1rem}.now>svg{width:2.5rem;height:2.5rem}
svg{flex:none;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}.brand svg{fill:currentColor;stroke:none}
.success{color:var(--status-success)}.warning{color:var(--status-warning)}.danger{color:var(--status-danger)}.quiet{color:var(--text-muted)}
ul{list-style:none;margin:0;padding:0}.services,.past{border:1px solid var(--border);border-radius:var(--radius);background:var(--surface)}
li{padding:1rem 1.25rem}li+li{border-top:1px solid var(--border)}
.services li{display:flex;flex-wrap:wrap;gap:.5rem 1.5rem;align-items:center;justify-content:space-between}.services li>div{flex:1 1 16rem;min-width:0}.services div p{margin:.15rem 0 0;font-size:.92rem}
.state{display:flex;align-items:flex-start;gap:.5rem;margin:0;font-weight:650}.state.success{color:var(--status-success)}.state.warning{color:var(--status-warning)}.state.danger{color:var(--status-danger)}.state svg{width:1.35rem;height:1.35rem;margin-top:.08rem}
small{display:block;font-size:.85rem;font-weight:400;color:var(--text-muted)}
.past li{display:grid;grid-template-columns:10rem 1fr;gap:.1rem 1.25rem}.past strong{font-weight:600}.past span{color:var(--text-muted)}
.notice{margin:0 0 1.5rem;padding:1rem 1.25rem;border:1px solid var(--status-warning-border);border-radius:var(--radius);background:var(--status-warning-surface);color:var(--text)}
a{color:var(--text-accent);text-underline-offset:.2em}a:hover{color:var(--text-accent-strong)}a:focus-visible{outline:3px solid var(--focus);outline-offset:3px;border-radius:.2rem}
.again{display:inline-flex;align-items:center;min-height:2.75rem;font-weight:600}
.heard{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
@media(max-width:34rem){.now,.past li{grid-template-columns:minmax(0,1fr)}}
@media(forced-colors:active){.services,.past,.notice{border-color:CanvasText}}`;
}

/** Only the parts without links or buttons are replaced, so nobody loses their place. */
const script = `(()=>{const $=id=>document.getElementById(id),every=60000;let at=Date.now();
const local=root=>root.querySelectorAll('time').forEach(t=>{const o={hour:'2-digit',minute:'2-digit'};if('long' in t.dataset)Object.assign(o,{weekday:'short',day:'numeric',month:'short'});t.textContent=new Intl.DateTimeFormat('en-GB',o).format(new Date(t.dateTime))});
const refresh=async()=>{if(document.hidden||Date.now()-at<every-1000)return;at=Date.now();try{const r=await fetch('/',{cache:'no-store',signal:AbortSignal.timeout(15000)});if(!r.ok)throw 0;const d=new DOMParser().parseFromString(await r.text(),'text/html'),fresh=['now','parts'].map(id=>d.getElementById(id));if(!fresh.every(Boolean))throw 0;fresh.forEach(local);const before=$('headline').textContent;fresh.forEach(n=>$(n.id).replaceChildren(...n.childNodes));document.title=d.title;$('old').hidden=true;const now=$('headline').textContent;if(now!==before)$('heard').textContent=now}catch{if($('old').hidden){$('old').hidden=false;$('heard').textContent=$('old').textContent}}};
local(document);setInterval(refresh,every);document.addEventListener('visibilitychange',refresh)})()`;

const brand = '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M16 2 25 7.2v10.4L16 30 7 24.8V14.4L16 2Z" opacity=".18"/><path d="m16 5.5 5.8 3.3-5.8 3.4-5.8-3.4L16 5.5Zm-7 5.7 5.7 3.3v6.7L9 17.9v-6.7Zm14 0v6.7l-5.7 3.3v-6.7L23 11.2Zm-12.3 9.3 4 2.3v4.6l-4-2.3v-4.6Zm10.6 0v4.6l-4 2.3v-4.6l4-2.3Z"/></svg>';
const digest = text => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;

export function createPage(tokens, notice = '') {
  const css = styles(tokens);
  const policy = `default-src 'none'; style-src ${digest(css)}; script-src ${digest(script)}; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
  const render = status => {
    const [title, detail] = headline(status);
    const part = environment => status.services.filter(service => service.environment === environment);
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} | AccessLobby status</title><style>${css}</style></head><body>
<header><p class="brand">${brand}AccessLobby status</p></header>
<main>${notice ? `<p class="notice">${escape(notice)}</p>` : ''}<div id="now"><div class="now ${tones[status.overall]}">${icon(status.overall)}<div><h1 id="headline">${title}</h1><p>${detail}</p><p>${status.checkedAt ? `Checked at ${time(status.checkedAt)}.` : 'Not checked yet.'}</p></div></div></div>
<p id="old" hidden>This page could not refresh. It still shows the last check it received.</p><p id="heard" class="heard" role="status"></p>
<p><a class="again" href="/">Check again</a></p>
<div id="parts"><h2>Now</h2>${list(part('live'))}
<h2>Interruptions</h2>${past(status)}
<h2>Test version for app teams</h2>${list(part('test'))}<p>Apps are tried here before they go live. It stops for a minute or two each time we install a new version, often several times a day.</p></div>
<h2>What this page can tell you</h2><p>Every 30 seconds, a separate server checks whether each part of AccessLobby answers. That does not catch every problem: one account or one app can have trouble while everything here works.</p>
<p>Does sign-in fail for you while this page says it works? <a href="${HELP}">See account help</a>. App teams can read the same states as data at <a href="/status.json">status.json</a>.</p></main>
<footer><p>AccessLobby is run by BPA CETECH GLOBAL LTD, Accra, Ghana.</p></footer>
<script>${script}</script></body></html>`;
  };
  return { render, policy };
}

/** The same facts for app teams. Field names and states are a public contract: docs/runbooks/status-page.md. */
export const data = ({ checkedAt, overall, services }) => ({
  checkedAt: checkedAt && new Date(checkedAt).toISOString(), status: overall,
  services: services.map(({ id, environment, name, state, since }) => ({ id, environment, name, status: state, since: since ? new Date(since).toISOString() : null })),
});
