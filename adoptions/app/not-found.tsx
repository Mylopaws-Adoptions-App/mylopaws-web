import Link from 'next/link';
import { Shell } from '@/components/ui';
import { linkBtn } from '@/lib/styles';
export default function NotFound() { return <Shell title="This page has wandered off" sub="The pet may have been taken off the site."><Link href="/" className={`${linkBtn} bg-plum text-white`}>See pets looking for a home</Link></Shell>; }
