import Link from 'next/link';
import { Shell } from '@/components/ui';
export default function NotFound() { return <Shell title="This page has wandered off" sub="The pet may have been taken off the site."><Link href="/" className="btn btn-primary btn-full">See pets looking for a home</Link></Shell>; }
