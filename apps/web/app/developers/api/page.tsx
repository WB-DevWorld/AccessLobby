import { DeveloperPage } from '@/components/developer-docs';
import { endpoints, errorHelp } from '@/lib/developer-docs';

export const metadata = { title: 'API and errors', description: 'Every AccessLobby endpoint a connected app can call, and what each error means.' };

/** Descriptions mark code with backticks, as OpenAPI's Markdown does. */
const text = (value: string) => value.split('`').map((part, index) => index % 2 ? <code key={index}>{part}</code> : part);

export default function DeveloperApi() {
  return <DeveloperPage current="/developers/api" title="API and errors"
    lede="Call these from your server. Every answer names its contract and carries a request ID for support.">
    <section><h2>For tools and code generators</h2>
      <p>The same information as a file: <a href="/developers/openapi.json">OpenAPI 3.1 description</a>.</p></section>
    <section id="endpoints"><h2>Endpoints</h2>
      {endpoints.map(endpoint => <section key={endpoint.id} id={endpoint.id} className="developer-endpoint">
        <h3><code>{endpoint.method} {endpoint.path}</code></h3>
        <p><strong>{endpoint.summary}.</strong> {text(endpoint.description)}</p>
        <dl><div><dt>Send</dt><dd>{endpoint.credential === 'None' ? 'Nothing: open to everyone' : endpoint.credential}</dd></div>
          {endpoint.errors.map(error => <div key={error.status}><dt>{error.status}</dt><dd>{error.codes.map(code =>
            <a key={code} href={`#error-${code}`}><code>{code}</code></a>)}</dd></div>)}</dl>
      </section>)}</section>
    <section id="errors"><h2>Errors</h2>
      <p>An error looks like <code>{'{ "error": "session_ended", "requestId": "…" }'}</code>. New codes can appear. Treat one you do not know as a fault, never as permission.</p>
      <dl className="developer-errors">{Object.entries(errorHelp).map(([code, help]) => <div key={code} id={`error-${code}`}>
        <dt><code>{code}</code></dt><dd><p>{help.meaning}</p><p><strong>Do this:</strong> {help.action}</p></dd></div>)}</dl></section>
    <section id="changes"><h2>What can change</h2>
      <p>This is version 0.1. Optional fields may be added, so ignore fields you do not know. The meaning of a person’s ID will not change within this version.</p></section>
  </DeveloperPage>;
}
