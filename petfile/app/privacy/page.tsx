import Link from 'next/link';
export const metadata = { title: 'Your files and privacy | Pet File by Mylopaws' };
export default function Privacy() {
  const a = 'font-semibold text-plum underline';
  return (
    <main className="mx-auto max-w-[480px] px-5 pb-14 pt-8 text-[16px] leading-relaxed">
      <Link href="/" className="inline-flex min-h-[48px] items-center font-semibold text-plum">Back to Pet File</Link>
      <h1 className="mb-5 mt-2 text-[30px] font-extrabold leading-tight text-ink">Your files and privacy</h1>
      <h2 className="mb-1 mt-6 text-[19px] font-bold text-ink">Who can open your files</h2>
      <p>Only someone signed in with your mobile number. Your files don’t appear on the Mylopaws team’s dashboard. A small number of administrators manage the database, and open a file only to fix a problem you report or if the law requires it.</p>
      <h2 className="mb-1 mt-6 text-[19px] font-bold text-ink">What the team can see</h2>
      <p>Pet File shares one account with other Mylopaws services. Our team can see your number and your pet’s name, breed and age, which helps when you book with us.</p>
      <h2 className="mb-1 mt-6 text-[19px] font-bold text-ink">Where files are kept</h2>
      <p>In private storage run by Supabase, on servers in Japan. Vercel hosts this website and counts visits without cookies. Twilio sends your sign-in code. We don’t sell your data.</p>
      <h2 className="mb-1 mt-6 text-[19px] font-bold text-ink">Deleting</h2>
      <p>You can delete any file yourself, and it’s removed from storage. To delete your whole account, write to <a className={a} href="mailto:customercare@mylopaws.com">customercare@mylopaws.com</a>.</p>
      <p className="mt-6">Pet File stores records. It doesn’t give medical advice. See also the <a className={a} href="https://www.mylopaws.app/privacy">Mylopaws privacy policy</a>.</p>
    </main>
  );
}
