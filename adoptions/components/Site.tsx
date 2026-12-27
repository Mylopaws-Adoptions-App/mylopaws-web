import Link from 'next/link';
import { PAW, WORD, WORD_BOX } from '@/lib/brand';
export const Paw = ({ className }: { className?: string }) => <svg className={className} viewBox="-500 -500 1000 1000" aria-hidden fill="currentColor" dangerouslySetInnerHTML={{ __html: PAW }} />;
const Word = ({ className }: { className?: string }) => <svg className={className} viewBox={WORD_BOX} role="img" aria-label="Mylopaws" fill="currentColor" dangerouslySetInnerHTML={{ __html: WORD }} />;
/** Header and footer in the mylopaws.com format. */
export const Header = () => (
  <header className="site-header"><div className="wrap">
    <Link href="/" className="brand" aria-label="Mylopaws Adoptions home"><Word className="brand-word" /><small>Adoptions</small></Link>
    <nav aria-label="Main" className="flex items-center gap-2"><Link href="/rules" className="plain hidden px-3 text-[15px] font-semibold text-body md:block">Adoption rules</Link><Link href="/mine" className="btn btn-ghost">My pets</Link><Link href="/new" className="btn btn-primary !hidden md:!inline-flex">Add a pet</Link></nav>
  </div></header>
);
const M = 'https://www.mylopaws.com', Q = '?utm_source=adoptions&utm_medium=footer';
export const Footer = () => (
  <footer className="site-footer"><div className="wrap">
    <div className="foot-grid">
      <div className="foot-brand"><Word /><p style={{ maxWidth: '36ch', color: '#cdb8c5' }}>Finding families for Bengaluru’s rescued dogs and cats. Adoption here is always free.</p></div>
      <div><h2 className="foot-h">Adoptions</h2><ul><li><Link href="/">Pets looking for a family</Link></li><li><Link href="/new">Find a rescue a home</Link></li><li><Link href="/rules">Adoption rules</Link></li><li><Link href="/privacy">Privacy</Link></li></ul></div>
      <div><h2 className="foot-h">Mylopaws</h2><ul><li><a href={`${M}/travel/${Q}`}>Travel: pet cabs</a></li><li><a href={`${M}/dermacare/${Q}`}>Dermacare: skin &amp; fur</a></li><li><a href={`${M}/homes/${Q}`}>Homes: cat boarding</a></li><li><a href={`${M}/shopping/${Q}`}>Shopping: pet supplies</a></li></ul></div>
      <div><h2 className="foot-h">Reach us</h2><ul><li><a href="mailto:customercare@mylopaws.com">customercare@mylopaws.com</a></li><li><a href={`${M}/contact/${Q}`}>HSR Layout, Bengaluru</a></li></ul></div>
    </div>
    <p className="foot-vision" aria-hidden>Strong, tightly bonded <span>pawfamilies.</span></p>
    <div className="foot-base"><span>&copy; {new Date().getFullYear()} Mylopaws, a brand of Prescom Technologies Private Limited.</span></div>
  </div></footer>
);
