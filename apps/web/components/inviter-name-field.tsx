/** INV-002: optional, so nobody has to share a name to invite someone. */
export function InviterNameField({ id }: { id: string }) {
  return <>
    <label htmlFor={id}>Your name (optional)</label>
    <input id={id} name="inviterName" type="text" minLength={2} maxLength={80} autoComplete="name" aria-describedby={`${id}-help`} />
    <p id={`${id}-help`} className="hero-note">Shown on the invitation page so they know who invited them. We erase it 30 days after the invitation ends.</p>
  </>;
}
