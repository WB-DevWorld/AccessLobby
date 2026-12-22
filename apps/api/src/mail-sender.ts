import { createTransport } from 'nodemailer';

/**
 * AccessLobby's own outgoing email. Only the private mail worker uses it: the
 * public API never receives the mail account (ADR 037). Verification and
 * password emails stay with the sign-in service.
 */
export interface MailConfig { host: string; port: number; username: string; password: string; from: string }
export interface MailMessage { to: string; subject: string; text: string; html: string; messageId: string }
/** `refused`: this address will not work. `retry`: a passing problem with this message.
 * `unavailable`: the mail account itself is not working, so nothing can be sent now. */
export type MailOutcome = 'sent' | 'refused' | 'retry' | 'unavailable';
export type SendMail = (message: MailMessage) => Promise<MailOutcome>;

const names = ['MAIL_SMTP_HOST', 'MAIL_SMTP_USERNAME', 'MAIL_SMTP_PASSWORD', 'MAIL_FROM'] as const;

/** All four values or none: a half-filled account is a mistake worth stopping for. Never prints a value. */
export function mailConfig(env: NodeJS.ProcessEnv = process.env): MailConfig | null {
  const missing = names.filter(name => !env[name]);
  if (missing.length === names.length) return null;
  if (missing.length) throw new Error(`Missing ${missing.join(', ')}`);
  const port = env.MAIL_SMTP_PORT || '587';
  if (port !== '587' && port !== '465') throw new Error('MAIL_SMTP_PORT must be 587 or 465');
  const host = env.MAIL_SMTP_HOST!, from = env.MAIL_FROM!;
  if (!/^[a-z0-9.-]{1,253}$/i.test(host)) throw new Error('MAIL_SMTP_HOST must be a host name');
  if (!/^[^\s@<>",;:()[\]\\]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(from)) throw new Error('MAIL_FROM must be one plain email address');
  return { host, port: Number(port), username: env.MAIL_SMTP_USERNAME!, password: env.MAIL_SMTP_PASSWORD!, from };
}

/** Which failures belong to the address, the moment or the account. */
export function mailFailure(error: unknown): Exclude<MailOutcome, 'sent'> {
  const { code, responseCode, command: step } = (error ?? {}) as { code?: unknown; responseCode?: unknown; command?: unknown };
  const command = typeof step === 'string' ? step : '';
  if (code === 'EENVELOPE' && command !== 'MAIL FROM') {
    return typeof responseCode === 'number' && responseCode < 500 ? 'retry' : 'refused';
  }
  // Only failures from before the message was handed over leave no doubt that it
  // was not sent. Anything later counts as an attempt, so it cannot repeat without end.
  return command === 'CONN' || command === 'MAIL FROM' || command.startsWith('AUTH') ||
    ['EAUTH', 'EDNS', 'ETLS'].includes(code as string) ? 'unavailable' : 'retry';
}

export function smtpSender(config: MailConfig, tls: { ca?: string } = {}): SendMail {
  const transport = createTransport({
    host: config.host, port: config.port, secure: config.port === 465,
    // Never send the account or a message without TLS and a valid certificate.
    requireTLS: true, tls: { minVersion: 'TLSv1.2', ...tls },
    auth: { user: config.username, pass: config.password },
    connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
    disableFileAccess: true, disableUrlAccess: true,
  });
  return async message => {
    try {
      await transport.sendMail({ from: { name: 'AccessLobby', address: config.from }, to: { name: '', address: message.to },
        subject: message.subject, text: message.text, html: message.html,
        messageId: `<${message.messageId}@${config.from.split('@')[1]}>`,
        // Stops out-of-office replies and marks this as sent by a system.
        headers: { 'Auto-Submitted': 'auto-generated', 'X-Auto-Response-Suppress': 'All' } });
      return 'sent';
    } catch (error) { return mailFailure(error); }
  };
}
