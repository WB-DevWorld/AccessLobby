import type { Pool, PoolClient } from 'pg';
import { ApplicationError, applicationDescription } from './applications.js';
import { validId } from './organizations.js';

/** DIR-005: pictures on an app's directory page. */
export const maximumPictures = 4;
export const maximumPictureBytes = 262_144;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };

export interface Picture { type: 'image/png' | 'image/jpeg'; image: Buffer; width: number; height: number }
export interface PictureRow { id: string; description: string; width: number; height: number }
export const pictureView = (row: PictureRow) => ({ id: row.id, description: row.description, width: row.width, height: row.height });

const invalid = () => fail(400, 'invalid_application_picture');
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
/** What draws a still picture. Text, time, camera and location details are not in the list. */
const pngChunks = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'pHYs']);

function cleanPng(file: Buffer): Picture {
  const kept: Buffer[] = [pngSignature];
  let at = 8, width = 0, height = 0, data = false;
  while (at + 12 <= file.length) {
    const end = at + 12 + file.readUInt32BE(at), name = file.toString('latin1', at + 4, at + 8);
    if (end > file.length || (at === 8) !== (name === 'IHDR')) return invalid();
    if (name === 'IHDR') {
      if (end !== 33) return invalid();
      width = file.readUInt32BE(at + 8); height = file.readUInt32BE(at + 12);
    }
    data ||= name === 'IDAT';
    if (pngChunks.has(name)) kept.push(file.subarray(at, end));
    // Whatever follows the end of the picture is not part of it.
    if (name === 'IEND') return data ? { type: 'image/png', image: Buffer.concat(kept), width, height } : invalid();
    at = end;
  }
  return invalid();
}

/** How a camera says that a picture must be turned. 1 means as it is. */
function orientation(segment: Buffer): number {
  if (segment.toString('latin1', 0, 6) !== 'Exif\0\0') return 1;
  const tiff = segment.subarray(6), little = tiff.toString('latin1', 0, 2) === 'II';
  const short = (at: number) => at + 2 > tiff.length ? 0 : little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at);
  if (tiff.length < 8) return 1;
  const start = little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4), count = short(start);
  for (let index = 0; index < count && start + 14 + index * 12 <= tiff.length; index++) {
    if (short(start + 2 + index * 12) === 0x0112) return short(start + 10 + index * 12);
  }
  return 1;
}

function cleanJpeg(file: Buffer): Picture {
  const kept: Buffer[] = [file.subarray(0, 2)];
  let at = 2, width = 0, height = 0, data = false;
  while (at + 4 <= file.length || (at + 2 <= file.length && file[at + 1] === 0xd9)) {
    if (file[at] !== 0xff) return invalid();
    const marker = file[at + 1]!;
    if (marker === 0xff) { at++; continue; }
    if (marker === 0xd9) return data && width ? { type: 'image/jpeg', image: Buffer.concat([...kept, Buffer.from([0xff, 0xd9])]), width, height } : invalid();
    let end = at + 2 + file.readUInt16BE(at + 2);
    if (end < at + 4 || end > file.length) return invalid();
    const body = file.subarray(at + 4, end), label = body.toString('latin1', 0, 12);
    // Baseline and progressive frames only; those are what browsers draw.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (marker > 0xc2 || width || body.length < 6) return invalid();
      height = body.readUInt16BE(1); width = body.readUInt16BE(3);
    }
    if (marker === 0xe1 && orientation(body) > 1) return fail(400, 'application_picture_turned');
    const wanted = marker < 0xe0 || (marker === 0xe0 && label.startsWith('JFIF\0')) || (marker === 0xe2 && label === 'ICC_PROFILE\0') ||
      (marker === 0xee && label.startsWith('Adobe'));
    if (marker === 0xda) {
      data = true;
      // The picture's data runs to the next marker that is neither a stuffed byte nor a restart.
      while (end + 1 < file.length && !(file[end] === 0xff && file[end + 1] !== 0 && !(file[end + 1]! >= 0xd0 && file[end + 1]! <= 0xd7))) end++;
    }
    if (wanted) kept.push(file.subarray(at, end));
    at = end;
  }
  return invalid();
}

/** PNG or JPEG only, rebuilt from the parts that draw it, so where and when it was taken never becomes public. */
export function applicationPicture(value: unknown): Picture {
  if (typeof value !== 'string' || value.length > Math.ceil(maximumPictureBytes / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return invalid();
  const file = Buffer.from(value, 'base64');
  if (file.length < 57 || file.length > maximumPictureBytes) return invalid();
  const picture = file.subarray(0, 8).equals(pngSignature) ? cleanPng(file) : file[0] === 0xff && file[1] === 0xd8 ? cleanJpeg(file) : invalid();
  const short = Math.min(picture.width, picture.height), long = Math.max(picture.width, picture.height);
  if (short < 320 || long > 2048 || long > 3 * short) return fail(400, 'invalid_application_picture_size');
  return picture;
}
export function pictureDescription(value: unknown): string {
  try { const text = applicationDescription(value); if (text !== null) return text; } catch { /* The same answer below. */ }
  return fail(400, 'invalid_application_picture_description');
}

export async function readPictures(db: Pool | PoolClient, appId: string) {
  return (await db.query<PictureRow>('SELECT id,description,width,height FROM application_pictures WHERE application_id=$1 ORDER BY added_at,id', [appId])).rows;
}
/** SQL: true unless an operator has taken the pictures of application a down. */
export const allowedPictures = 'NOT EXISTS (SELECT 1 FROM application_picture_decisions b WHERE b.application_id=a.id AND b.blocked)';
export async function publicPictures(db: Pool, appId: string) {
  return (await db.query<PictureRow>(`SELECT p.id,p.description,p.width,p.height FROM application_pictures p JOIN applications a ON a.id=p.application_id
    WHERE a.id=$1 AND ${allowedPictures} ORDER BY p.added_at,p.id`, [appId])).rows;
}
export async function picturesBlocked(db: PoolClient, appId: string) {
  return (await db.query<{ blocked: boolean }>('SELECT blocked FROM application_picture_decisions WHERE application_id=$1', [appId])).rows[0]?.blocked ?? false;
}
export interface PictureFile { type: string; image: Buffer }
export async function readPictureFile(db: PoolClient, appId: string, pictureId: unknown): Promise<PictureFile> {
  const file = validId(pictureId) && (await db.query<PictureFile>('SELECT content_type AS type,image FROM application_pictures WHERE application_id=$1 AND id=$2', [appId, pictureId])).rows[0];
  return file || fail(404, 'application_picture_not_found');
}
