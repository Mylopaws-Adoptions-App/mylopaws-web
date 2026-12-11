/** Travel team's booking terms (11 Dec 2026). Shown before booking and on the success screen. */
export default function RideRules() {
  const rules = [
    'Booking is subject to confirmation, based on availability. Our team may adjust the pickup time; you\u2019ll see it in My Bookings.',
    'Fare is shared on WhatsApp and may change with the vehicle model.',
    'No door pickup: please bring your pet down to the cab, and collect them at the cab on drop.',
    'Your pet must wear a collar and leash (cats in a carrier).',
    'Our driver handles your pet; there\u2019s no separate pet handler on the ride.',
  ];
  return (
    <div className="rounded-card border border-plum/20 bg-plum-soft p-4">
      <p className="text-[15px] font-bold text-plum">Before you book</p>
      <ul className="mt-2 space-y-2">
        {rules.map(r => <li key={r} className="flex gap-2 text-[13px] leading-[1.5] text-body"><span aria-hidden className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-plum" />{r}</li>)}
      </ul>
    </div>
  );
}
