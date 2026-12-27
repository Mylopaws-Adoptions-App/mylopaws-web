'use client';
import { useState, type FormEvent } from 'react';
import { track } from '@vercel/analytics';
import { supabase } from '@/lib/supabase';
import { PET_COLS, type Pet } from '@/lib/files';
import { Button, Chips, Field, Panel, Problem } from './ui';

export default function PetForm({ uid, pet, onClose, onSaved }: { uid: string; pet?: Pet; onClose: () => void; onSaved: (p: Pet) => void }) {
  const [name, setName] = useState(pet?.name ?? '');
  const [species, setSpecies] = useState<'dog' | 'cat' | null>(pet?.species ?? null);
  const [breed, setBreed] = useState(pet?.breed ?? '');
  const [age, setAge] = useState(pet?.age_years?.toString() ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setErr('Please add your pet’s name.');
    if (!species) return setErr('Please choose dog or cat.');
    const years = age ? Number(age) : null;
    if (years !== null && !(years >= 0 && years <= 40)) return setErr('Please check the age.');
    setBusy(true); setErr('');
    const row = { name: name.trim(), species, breed: breed.trim() || null, age_years: years };
    const q = pet ? supabase.from('pets').update(row).eq('id', pet.id) : supabase.from('pets').insert({ ...row, customer_id: uid });
    const { data, error } = await q.select(PET_COLS).single();
    setBusy(false);
    if (error || !data) return setErr('That didn’t save. Check your internet and try again.');
    if (!pet) track('pet_added', { species });
    onSaved(data as Pet);
  };
  return (
    <Panel title={pet ? `Edit ${pet.name}` : 'Add your pet'} onClose={onClose}>
      <form onSubmit={save} noValidate>
        <Field label="Name" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        <Chips label="Pet" options={[{ id: 'dog', label: 'Dog' }, { id: 'cat', label: 'Cat' }]} value={species} onChange={setSpecies} />
        <Field label="Breed (optional)" value={breed} maxLength={60} placeholder="Indie, Shih Tzu…" onChange={(e) => setBreed(e.target.value)} />
        <Field label="Age in years (optional)" inputMode="decimal" value={age} maxLength={4} onChange={(e) => setAge(e.target.value.replace(/[^\d.]/g, ''))} />
        <Problem>{err}</Problem>
        <Button type="submit" busy={busy}>{busy ? 'Saving…' : pet ? 'Save changes' : 'Add pet'}</Button>
      </form>
    </Panel>
  );
}
