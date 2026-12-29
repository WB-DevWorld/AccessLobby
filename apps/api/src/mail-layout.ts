import { dark, font, light } from './mail-tokens.js';

const escape = (value: string) => value.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

export interface MailLayout { title: string; before: string[]; button: { label: string; link: string }; after: string[]; note: string }

/** One look for every email AccessLobby sends itself: some lines, one button, some lines, a quiet note. */
export function mailLayout({ title, before, button, after, note }: MailLayout): { text: string; html: string } {
  const text = ['AccessLobby', title, ...before, `${button.label}:\n${button.link}`, ...after, note].join('\n\n') + '\n';
  // The last line before the button and before the note leaves more room.
  const p = (values: string[]) => values.map((value, index) =>
    `<p style="margin:0 0 ${index === values.length - 1 ? 24 : 12}px;overflow-wrap:anywhere">${escape(value)}</p>`).join('\n');
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escape(title)}</title>
<style>
@media (prefers-color-scheme: dark) {
  .al-page { background: ${dark['canvas']} !important; color: ${dark['text']} !important; }
  .al-card { background: ${dark['surface']} !important; border-color: ${dark['border-strong']} !important; }
  .al-button { background: ${dark['action-primary']} !important; color: ${dark['on-action-primary']} !important; }
  .al-note { color: ${dark['text-muted']} !important; border-color: ${dark['border-strong']} !important; }
}
</style>
</head>
<body class="al-page" style="margin:0;padding:24px;background:${light['canvas']};color:${light['text']};font-family:${font};font-size:16px;line-height:1.5">
<div class="al-card" style="max-width:520px;margin:0 auto;padding:32px;background:${light['surface']};border:1px solid ${light['border-strong']};border-radius:16px">
<p style="margin:0 0 20px;font-size:28px;font-weight:bold;line-height:1.2">AccessLobby</p>
<h1 style="margin:0 0 12px;font-size:20px">${escape(title)}</h1>
${p(before)}
<p style="margin:0 0 24px"><a class="al-button" href="${escape(button.link)}" style="display:inline-block;padding:12px 24px;background:${light['action-primary']};color:${light['on-action-primary']};border-radius:10px;font-weight:bold;text-decoration:none">${escape(button.label)}</a></p>
${p(after)}
<p class="al-note" style="margin:0;padding-top:16px;border-top:1px solid ${light['border-strong']};color:${light['text-muted']};font-size:14px">${escape(note)}</p>
</div>
</body>
</html>
`;
  return { text, html };
}
