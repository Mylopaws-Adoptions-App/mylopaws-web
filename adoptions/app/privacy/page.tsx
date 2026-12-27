import type { Metadata } from 'next';
import { Shell } from '@/components/ui';
export const metadata: Metadata = { title: 'Privacy' };
const H = ({ children }: { children: string }) => <h2 className="mb-2 mt-7 text-[18px] font-bold text-ink">{children}</h2>;
export default function Privacy() {
  return <Shell title="Privacy" sub="What we keep, and who sees it."><div className="text-[15px] leading-relaxed">
    <h2 className="mb-2 text-[18px] font-bold text-ink">Rescuers</h2>
    <ul className="list-disc space-y-2 pl-5"><li>Everyone can see the pet’s photos and details, your first name and your group’s name.</li><li>Your mobile number is never shown on the page. We give it only to people who answer the adoption questions, so they can message you.</li><li>We remove the hidden location that phones add to photos.</li></ul>
    <H>Adopters</H>
    <ul className="list-disc space-y-2 pl-5"><li>Your name, number and answers go to the rescuer of that pet.</li><li>We delete your request 180 days after you send it, or sooner if the rescuer deletes the page.</li><li>We send you tips or offers only if you tick that box. Reply STOP to end them.</li></ul>
    <H>Mylopaws</H>
    <p>Mylopaws is a brand of Prescom Technologies, Bengaluru. Our team can see pet pages, reports and rescuers’ numbers so we can keep the site safe. We keep visit counts without cookies. We don’t sell your details.</p>
    <H>Your choices</H>
    <p>You can edit or delete a page at any time from “My pets”. To delete your whole account or ask a question, use our <a className="font-semibold text-plum underline" href="https://www.mylopaws.com/data-deletion/">data deletion page</a>. If you use the Mylopaws app with the same number, it’s the same account. Read the full <a className="font-semibold text-plum underline" href="https://www.mylopaws.com/privacy-policy/">Mylopaws privacy policy</a>.</p></div></Shell>;
}
