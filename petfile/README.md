# Pet File by Mylopaws
Pet parents sign in with a mobile code, add pets and store vaccination cards, prescriptions, lab reports and bills.

- Vercel project `mylopaws-petfile`, root directory `petfile`, deploys from `main`.
- Same Supabase project and accounts as mylopaws.app: `customers`, `pets`, plus `pet_files` and the private bucket `pet-files`.
- Files are visible to their owner only (row-level security); staff have no access. 10 MB a file, 100 files an account.
- Removing a pet elsewhere keeps its files (`pet_id` becomes null) and shows them on the home screen.
- Hidden from search engines until launch: `robots` in `app/layout.tsx`.
