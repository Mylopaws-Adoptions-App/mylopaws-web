import { supabase } from './supabase';
/** Re-saving every photo as a fresh JPEG shrinks it and strips the hidden location phones add to pictures. */
export async function shrink(file: File): Promise<Blob> {
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch { throw new Error('We couldn’t read that photo. Take a screenshot of it and add the screenshot.'); }
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
  const x = c.getContext('2d')!; x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
  for (const q of [0.84, 0.7, 0.5]) { const b = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', q)); if (b && b.size < 2.9e6) return b; }
  throw new Error('That photo is too large. Please try another one.');
}
export async function upload(uid: string, b: Blob): Promise<string> {
  const path = `${uid}/${crypto.randomUUID()}.jpg`;
  const { error } = await supabase.storage.from('adopt-photos').upload(path, b, { contentType: 'image/jpeg', cacheControl: '31536000' });
  if (error) throw new Error('A photo didn’t upload. Check your internet and try again.');
  return path;
}
export const dropPhotos = (paths: string[]) => (paths.length ? supabase.storage.from('adopt-photos').remove(paths) : null);
