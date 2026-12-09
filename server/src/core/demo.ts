/**
 * Demo credentials (sim/demo installs only). Shown on the login page when KP_DEMO is on.
 * Never used in linux (production) mode unless the operator runs `npm run seed` explicitly.
 */
export const DEMO_CREDENTIALS = [
  { role: 'super_admin', username: 'superadmin', password: 'Krevia#2026', label: { id: 'Super Admin', en: 'Super Admin' } },
  { role: 'admin', username: 'reseller', password: 'Reseller#2026', label: { id: 'Admin / Reseller', en: 'Admin / Reseller' } },
  { role: 'customer', username: 'demo', password: 'Demo#2026', label: { id: 'Pelanggan', en: 'Customer' } },
] as const;

/** Password used for every other seeded customer and for the seeded hosting accounts' system users. */
export const DEMO_CUSTOMER_PASSWORD = 'Demo#2026';
export const DEMO_ACCOUNT_PASSWORD = 'Hosting#2026';
