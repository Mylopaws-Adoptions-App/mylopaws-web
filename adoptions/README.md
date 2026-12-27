# Mylopaws Adoptions (mylopaws.co, Bengaluru only for now)
Rescuers add a pet, get a page and share images; adopters answer five questions, then WhatsApp opens to the rescuer.
- Separate Next.js app in this repo. Vercel root directory: `adoptions`. Region: hnd1, next to the database.
- Same Supabase project and phone accounts as mylopaws.app. Database: `supabase/adoptions_v1.sql` (must be applied before launch).
- Browsers never touch the tables; everything goes through the `adopt_*` functions.
- Approvals and reports: mylopaws.app/ops/adoptions (admins).
- `LIVE` in `lib/site.ts` stays false until launch, which keeps Google out.
