import type { Metadata } from 'next';
import Link from 'next/link';
import { Shell } from '@/components/ui';
import { linkBtn } from '@/lib/styles';
export const metadata: Metadata = { title: 'Adoption rules' };
const H = ({ children }: { children: string }) => <h2 className="mb-2 mt-7 text-[18px] font-bold text-ink">{children}</h2>;
export default function Rules() {
  return <Shell title="Adoption rules" sub="Short, and there to protect the pets."><div className="text-[15px] leading-relaxed">
    <h2 className="mb-2 text-[18px] font-bold text-ink">If you’re finding a home for a pet</h2>
    <ul className="list-disc space-y-2 pl-5"><li>Adoption is free. No price, no “fee”, no deposit.</li><li>No breeding and no selling, ever.</li><li>Pets must be in Bengaluru for now.</li><li>Post only pets in your care, or with the carer’s permission.</li><li>Be honest about health and behaviour. “Not sure” is a fine answer.</li><li>Meet the family before you say yes, and check in after the pet goes home.</li></ul>
    <H>If you’re adopting</H>
    <ul className="list-disc space-y-2 pl-5"><li>You’re 18 or older, and everyone at home agrees.</li><li>Meet the pet first, and ask to see vet papers.</li><li>Never send money for a pet.</li><li>If it doesn’t work out, go back to the rescuer. Never abandon the pet.</li></ul>
    <H>What Mylopaws does</H>
    <p>We give rescuers a page and a way to be found. We look at pages before they join the public list, but we don’t meet the pets or the people, so please make your own checks. We take down pages that break these rules.</p>
    <p className="mt-4">Seen something wrong? Use “Report this page” at the bottom of any pet’s page.</p>
    <Link href="/" className={`${linkBtn} mt-8 bg-plum text-white`}>See the pets</Link></div></Shell>;
}
