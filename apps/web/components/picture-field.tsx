'use client';

import { useEffect, useRef, useState } from 'react';

const maximumBytes = 262_144, longest = 1600, shortest = 320;
type Drawn = { file: File; width: number; height: number };

/** The browser turns the photo upright, leaves its hidden details behind and saves it small enough to send. */
async function drawn(file: File): Promise<Drawn | string> {
  const source = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const { width, height } = source, short = Math.min(width, height), long = Math.max(width, height);
    if (short < shortest) return `This picture is ${width} by ${height} pixels. Choose one of at least ${shortest} pixels on each side.`;
    if (long > 3 * short) return 'This picture is too long and narrow. Choose one no more than three times as long as it is wide.';
    // A small PNG, such as a screenshot, stays exactly as sharp as it is.
    if (file.type === 'image/png' && file.size <= maximumBytes && long <= 2048) return { file, width, height };
    const canvas = document.createElement('canvas'), pen = canvas.getContext('2d');
    if (!pen) throw new Error('no canvas');
    for (const [side, quality] of [[longest, .86], [longest, .72], [1280, .72], [1280, .55], [1024, .5]] as const) {
      const scale = Math.min(1, Math.max(side / long, shortest / short));
      canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale);
      pen.fillStyle = '#fff'; pen.fillRect(0, 0, canvas.width, canvas.height);
      pen.drawImage(source, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, 'image/jpeg', quality));
      if (blob && blob.size <= maximumBytes) return { file: new File([blob], 'picture.jpg', { type: 'image/jpeg' }), width: canvas.width, height: canvas.height };
    }
    return 'This picture is too detailed to send. Choose a simpler or smaller one.';
  } finally { source.close(); }
}

/** A file field that also works without JavaScript; then only a picture that is already small enough can be sent. */
export function PictureField() {
  const turn = useRef(0), [ready, setReady] = useState<{ url: string; text: string } | null>(null), [status, setStatus] = useState('');
  useEffect(() => () => { if (ready) URL.revokeObjectURL(ready.url); }, [ready]);

  async function choose(field: HTMLInputElement) {
    const mine = ++turn.current, file = field.files?.[0];
    setReady(null); setStatus(''); field.setCustomValidity('');
    if (!file) return;
    field.setCustomValidity('The picture is still being prepared. Try again in a moment.'); setStatus('Preparing the picture…');
    let result: Drawn | string;
    try { result = await drawn(file); } catch { result = 'This file could not be opened as a picture. Choose a PNG or JPEG.'; }
    // Another picture was chosen meanwhile.
    if (mine !== turn.current) return;
    if (typeof result === 'string') { field.setCustomValidity(result); setStatus(result); return; }
    const list = new DataTransfer(); list.items.add(result.file); field.files = list.files;
    field.setCustomValidity(''); setStatus('');
    // The form takes its earlier message about this field away when it hears of input.
    field.dispatchEvent(new Event('input', { bubbles: true }));
    setReady({ url: URL.createObjectURL(result.file), text: `Ready to add: ${result.width} by ${result.height} pixels, ${Math.ceil(result.file.size / 1024)} KB.` });
  }

  return <>
    <label htmlFor="app-picture">Picture</label>
    <input id="app-picture" name="picture" type="file" accept="image/png,image/jpeg" required aria-describedby="app-picture-help app-picture-status"
      onChange={event => void choose(event.currentTarget)} />
    <small id="app-picture-help">PNG or JPEG, at least {shortest} pixels on each side. A large picture is made smaller on your device before it is sent. Details such as where a photo was taken are removed.
      <noscript> Your browser cannot make pictures smaller here, so choose one of at most 256 KB.</noscript></small>
    <p id="app-picture-status" className="picture-status" role="status">{ready?.text ?? status}</p>
    {/* eslint-disable-next-line @next/next/no-img-element -- a preview of a file on the person's own device */}
    {ready && <img className="picture-preview" src={ready.url} alt="The picture you chose" />}
  </>;
}
