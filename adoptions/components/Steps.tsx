import { Paw } from './Site';
/** Progress as paw prints, carried over from the first Mylopaws adoption app. */
export const Steps = ({ at, of }: { at: number; of: number }) => (
  <div role="progressbar" aria-valuemin={1} aria-valuemax={of} aria-valuenow={at + 1} aria-label="Progress" className="mb-6 flex gap-3">{Array.from({ length: of }, (_, i) => <Paw key={i} className={`h-6 w-6 ${i <= at ? 'text-plum' : 'text-[#dcd2d9]'} ${i % 2 ? 'translate-y-1.5 rotate-12' : 'rotate-12'}`} />)}</div>
);
