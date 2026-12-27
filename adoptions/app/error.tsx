'use client';
import { Button, Problem, Shell } from '@/components/ui';
export default function Err({ reset }: { reset: () => void }) { return <Shell title="Something went wrong"><Problem>We couldn’t load this page. Check your internet and try again.</Problem><Button onClick={reset}>Try again</Button></Shell>; }
