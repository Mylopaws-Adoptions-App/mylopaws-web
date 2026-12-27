import { supabase } from './supabase';

export type Pet = { id: string; name: string; species: 'dog' | 'cat' | null; breed: string | null; age_years: number | null; weight_kg: number | null };
export type Kind = 'vaccination' | 'prescription' | 'report' | 'bill' | 'other';
export type PetFile = { id: string; pet_id: string | null; kind: Kind; title: string; file_date: string | null; note: string | null; path: string; mime: string; size_bytes: number; created_at: string };

export const PET_COLS = 'id, name, species, breed, age_years, weight_kg';
export const FILE_COLS = 'id, pet_id, kind, title, file_date, note, path, mime, size_bytes, created_at';
export const KINDS: { id: Kind; label: string; plural: string }[] = [
  { id: 'vaccination', label: 'Vaccination', plural: 'Vaccinations' },
  { id: 'prescription', label: 'Prescription', plural: 'Prescriptions' },
  { id: 'report', label: 'Lab report', plural: 'Lab reports' },
  { id: 'bill', label: 'Bill', plural: 'Bills' },
  { id: 'other', label: 'Other', plural: 'Other files' },
];
const BUCKET = 'pet-files';
const MAX = 10 * 1024 * 1024;
const OK = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };

/** Phone photos are large, and iPhone photos can be HEIC: re-save them as a readable JPEG before upload. */
async function prepare(file: File): Promise<Blob> {
  if (file.type === 'application/pdf') {
    if (file.size > MAX) throw new Error('This PDF is over 10 MB. Please upload a smaller one.');
    return file;
  }
  if (file.type && !file.type.startsWith('image/')) throw new Error('Please choose a photo or a PDF.');
  if (OK.includes(file.type) && file.size <= 1.5 * 1024 * 1024) return file;
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch { throw new Error('We couldn’t read this photo. Please take a screenshot of it and upload that.'); }
  const k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const out = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.86));
  if (!out) throw new Error('We couldn’t read this photo. Please try another one.');
  return out;
}

export async function addFile(userId: string, petId: string, file: File, meta: { kind: Kind; title: string; file_date: string | null; note: string | null }) {
  const blob = await prepare(file);
  const mime = blob.type;
  const path = `${userId}/${petId}/${crypto.randomUUID()}.${EXT[mime]}`;
  const up = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: mime, cacheControl: '3600' });
  if (up.error) throw new Error(/security policy|unauthor/i.test(up.error.message) ? 'You’ve reached the 100-file limit. Delete some files to add more.' : 'The upload didn’t finish. Check your internet and try again.');
  const ins = await supabase.from('pet_files').insert({ pet_id: petId, ...meta, path, mime, size_bytes: blob.size });
  if (ins.error) {
    await supabase.storage.from(BUCKET).remove([path]); // never leave a stored file nobody can see
    throw new Error('The file couldn’t be saved. Please try again.');
  }
}
export async function removeFile(f: PetFile) {
  const s = await supabase.storage.from(BUCKET).remove([f.path]);
  if (s.error) throw new Error('This file couldn’t be deleted. Please try again.');
  const d = await supabase.from('pet_files').delete().eq('id', f.id);
  if (d.error) throw new Error('This file couldn’t be deleted. Please try again.');
}
export async function openUrl(f: PetFile): Promise<string> {
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(f.path, 600);
  if (error || !data) throw new Error('This file couldn’t be opened. Please try again.');
  return data.signedUrl;
}
export const day = (d: string) => new Date(d.length === 10 ? d + 'T00:00:00' : d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
export const today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
