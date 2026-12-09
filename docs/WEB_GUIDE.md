# Krevia Panel — Web Guide (for module authors)

This is the contract for everybody who builds pages for Krevia Panel ("K-Panel"). The web foundation
(shell, router, design system, hooks) is done; **you only add a folder `web/src/modules/<key>/`**.
Follow this guide and your pages will look, read and behave exactly like the rest of the product.

Live reference: log in as super admin and open **`/admin/ui-kit`** — every component below is rendered
there in light/dark mode, desktop and mobile. Source: `web/src/pages/UiKit.tsx`.

Contents

1. Quick start
2. Folder layout & the manifest
3. Areas, URLs, groups & visibility
4. Hooks & libraries (data, forms, auth, i18n, formatting)
5. Components (props + examples)
6. Page patterns (copy-paste starters)
7. UX writing guide (Bahasa Indonesia first)
8. Visual rules
9. Accessibility & responsive rules
10. Do / do not

---

## 1. Quick start

```bash
cd web
npm run dev          # Vite on http://localhost:5173, /api proxied to the API on :2087
npx tsc --noEmit -p . # must stay green
npx vite build        # must stay green
```

Start the API first (from the repo root): `node server/src/main.ts` (seed with `node server/src/core/seed.ts --reset`).
Demo logins: in demo mode the login page lists them (source: `server/src/core/demo.ts`); `node server/src/core/seed.ts` also prints them. They are intentionally not written in this guide.

Minimal module:

```tsx
// web/src/modules/email/index.tsx
import { lazy } from 'react';
import { Mail, ListOrdered } from 'lucide-react';
import { defineModule } from '@/lib/modules';

export default defineModule({
  key: 'email',
  hosting: [
    {
      path: 'email',
      title: { id: 'Akun Email', en: 'Email Accounts' },
      description: { id: 'Buat dan kelola kotak surat untuk domain Anda.', en: 'Create and manage mailboxes for your domains.' },
      icon: Mail,
      group: 'email',
      order: 10,
      feature: 'email',
      keywords: ['mailbox', 'webmail', 'kotak surat'],
      component: lazy(() => import('./pages/EmailAccounts')),
    },
    { path: 'email/:mailboxId', title: { id: 'Detail Email', en: 'Mailbox' }, group: 'email', nav: false, component: lazy(() => import('./pages/MailboxDetail')) },
  ],
  admin: [
    { path: 'email/queue', title: { id: 'Antrean Email', en: 'Mail Queue' }, icon: ListOrdered, group: 'email', roles: ['super_admin'], component: lazy(() => import('./pages/MailQueue')) },
  ],
});
```

That is all. No router edits, no sidebar edits: the manifest is discovered automatically
(`import.meta.glob('../modules/*/index.tsx')`, loaded by `loadModules()` before the router is created; a
manifest that throws is skipped with a console error instead of blanking the panel), the page appears in the
sidebar, the command palette (Ctrl/Cmd+K), the hosting home tiles and the topbar breadcrumbs. Never import the
router or read `PAGES` at the top level of a manifest.

---

## 2. Folder layout & the manifest

```
web/src/modules/<key>/
  index.tsx            # the manifest (default export defineModule({...})) — keep it tiny, eager-loaded
  pages/               # one file per page, default export, loaded lazily
    EmailAccounts.tsx
    MailboxDetail.tsx
  components/          # module-private components (dialogs, forms, cards)
  api.ts               # optional: types + small helpers for your endpoints
```

Rules:
- `index.tsx` only imports `react` (`lazy`), `lucide-react` icons and `@/lib/modules`. **Every page
  component must be `lazy(() => import(...))`** so the main bundle stays small.
- Import UI only from `@/components/ui`, helpers from `@/lib/*`. Never import from another module's folder.
- Pages are default exports and take **no props** — read route params with `useParams()` / `useAccountId()`.

### `PageDef` (one entry in `admin` / `hosting` / `account`)

| field | type | notes |
|---|---|---|
| `path` | `string` | Relative to the area. `''` = area index (admin `''` is the dashboard, owned by `settings`). `:param` segments allowed. |
| `title` | `Msg` | `{ id, en }` — sidebar, palette, breadcrumbs, document title. Short (1–3 words). |
| `description` | `Msg?` | One sentence; shown on hosting-home tiles, admin welcome tiles and palette. |
| `icon` | `LucideIcon?` | Defaults to the group icon. |
| `group` | `string?` | Group key (see §3). Unknown → `advanced` (hosting) / `settings` (admin) / `profile` (account). |
| `order` | `number?` | Sort inside the group, default 100. Use 10, 20, 30… |
| `feature` | `string?` | Hosting only: package feature key. Page hidden + route blocked when the account's package disables it. |
| `keywords` | `string[]?` | Extra search words (Indonesian and English synonyms). |
| `nav` | `boolean?` | `false` = routable but not listed (detail pages). |
| `roles` | `Role[]?` | Admin only. Default `['super_admin', 'admin']`. Use `['super_admin']` for server-wide settings. |
| `permission` | `string?` | Admin only: role `admin` (reseller) additionally needs this permission. Super admin always passes. |
| `badge` | `Msg?` | Small badge in navigation, e.g. `{ id: 'Baru', en: 'New' }`. |
| `audience` | `'customer' \| 'staff'`? | Limit the page to customers or to staff (any area). Default: the group's `audience` (see §3), else everyone the area/roles allow. Hidden from nav/palette and the route shows "for customers only". |
| `component` | lazy component | `lazy(() => import('./pages/X'))`. |

---

## 3. Areas, URLs, groups & visibility

| area | URL | who | layout |
|---|---|---|---|
| `admin` | `/admin/<path>` | staff (`super_admin`, `admin` = reseller) filtered by `roles` / `permission` | WHM-like navy sidebar |
| `hosting` | `/hosting/:accountId/<path>` | the account owner, or staff that can see the account | cPanel-like, account switcher, suspended banner |
| `account` | `/account/<path>` | every logged-in user (personal profile, 2FA, API tokens…) | same shell |

Special routes owned by the foundation: `/login`, `/forgot-password`, `/reset-password`, `/setup`, `/`
(role redirect), `/hosting` (account picker), `/hosting/:accountId` (hosting home), `/admin` (fallback
welcome until a module registers admin path `''`), `/admin/ui-kit` (gallery, super admin).

Pages are guarded for you: a page your user may not see renders a friendly "no access" or "not in your
package" state instead of your component (and the sidebar highlights nothing for such a route, instead of
its parent). **The API must still enforce everything** — UI hiding is a convenience.

Sidebar: a group with exactly one visible page renders as one flat link (no "Profil › Profil"). Every group
starts **expanded**; only groups the user collapses are remembered (`localStorage kp-nav-closed-<area>`), so a
group that appears later (new module or permission, e.g. Log & Audit) is never hidden behind a closed heading. Topbar
breadcrumbs are hidden below `md` (the page title is enough); on narrow bars the middle crumbs collapse
into a "…" menu so the current page stays readable.

### Group catalogue

| area | groups (key — Indonesian label), in order |
|---|---|
| hosting | `domains` Domain · `email` Email · `files` File · `databases` Database · `security` Keamanan · `software` Software · `metrics` Statistik · `advanced` Lanjutan · `support` Bantuan · `billing` Tagihan |
| admin | `overview` Ringkasan · `accounts` Akun Hosting · `users` Pengguna · `packages` Paket · `domains` Domain · `dns` DNS · `email` Email · `databases` Database · `security` Keamanan · `software` Software · `server` Server · `metrics` Statistik · `backups` Cadangan · `support` Bantuan · `billing` Tagihan · `settings` Pengaturan · `logs` Log & Audit |
| account | `profile` Profil · `security` Keamanan · `developer` Pengembang · `notifications` Notifikasi · `billing` Tagihan · `support` Bantuan |

**Customer-only groups:** account `billing` has `audience: 'customer'` — its pages (`/account/billing*`) are
hidden for staff (super admin / reseller manage billing under `/admin/billing`) unless staff impersonate a
customer. A page's own `audience` overrides its group's.

Need a new group? Ask the foundation owner — do not invent one (it would fall back to `advanced`/`settings`).

### Linking between pages

```ts
import { adminPath, hostingPath, accountPath, pageUrl, hasPage, useAccountId } from '@/lib/modules';
adminPath('accounts/12')              // '/admin/accounts/12'
hostingPath(accountId, 'email')       // '/hosting/3/email'
accountPath('security')               // '/account/security'
hasPage('hosting', 'files')           // true when the files module registered that page — guard optional links with it
```

Use `<Button to="...">` / `<Link to="...">` from `react-router` for navigation, never `window.location`.

---

## 4. Hooks & libraries

### Data — `@/lib/query`, `@/lib/api`

```ts
// GET (cached, auto-refetch on focus). url = null disables the query.
const { data, isLoading, error, refetch } = useApi<Mailbox[]>(`/api/accounts/${accountId}/email`);
const q = useApi<Stats>('/api/admin/stats', { params: { range: '7d' }, refetchInterval: 10_000 });
// Options you omit keep the global defaults: staleTime 15 s, no refetch on focus, retry = never for
// permanent 4xx (400/401/403/404/409/422…), up to 2 retries for 408/429, 5xx and network errors.
// Pass staleTime / retry / refetchInterval only to override them (e.g. { staleTime: 0 } for live data).

// Mutations: toasts errors automatically, success toast + cache invalidation on success.
const create = useApiMutation<NewMailbox, Mailbox>({
  method: 'POST',                                  // default POST
  url: `/api/accounts/${accountId}/email`,         // or (vars) => `/api/.../${vars.id}`
  invalidate: [`/api/accounts/${accountId}/email`],// URL prefixes to refetch (see below)
  success: { id: 'Berhasil membuat akun email', en: 'Email account created' },
  errorToast: false,                               // when your form shows the errors inline
});
await create.mutateAsync(values);   // create.isPending for spinners

// invalidate entries: a string = URL prefix ('/api/x' also refetches '/api/x/5', '/api/x/5/logs'…);
// { url, exact: true } = only queries whose URL equals url (any params). After a DELETE use exact for
// the list, so the deleted record's detail query is not refetched (no 404 in the console):
const remove = useApiMutation<Row>({ method: 'DELETE', url: (r) => `/api/accounts/${id}/email/${r.id}`,
  invalidate: [{ url: `/api/accounts/${id}/email`, exact: true }, `/api/accounts/${id}/usage`] });

// Server lists: page / perPage / search / sort / order / filters (search debounced 250 ms)
const list = useListQuery<Account>('/api/admin/accounts', { perPage: 20, status: '' });
list.items; list.total; list.params; list.setParams({ status: 'suspended' }); // resets to page 1
<DataTable list={list} columns={columns} searchable />

// Background jobs (API returned 202 { job: { id } })
const job = useJob(jobId);   // polls GET /api/jobs/:id every 1 s until done/failed
<JobProgressDialog jobId={jobId} onClose={() => setJobId(null)} title={...} />

// Low level (rarely needed)
await api<T>('/api/x', { method: 'PATCH', body, query });  // throws ApiError
upload('/api/accounts/3/files/upload', formData, (pct) => ...); // XHR with progress, .abort()
invalidate('/api/accounts/3/email');                         // refetch everything under a prefix
invalidate({ url: '/api/accounts/3/email', exact: true });   // only that URL (any params)
```

`ApiError { status, code, message, fields }` — `message` is already localised by the server. 401 anywhere
redirects to `/login` automatically. Helpers: `isApiError(e)`, `errorMessage(e)`,
`isPermanentClientError(e)` (a 4xx other than 408/429 — retrying will not help).

Server validation messages (`fields`) come in the request language only: core `parse()` splits the
bilingual "Indonesia / English" issue messages using `localeOf(req)`; the web client's Accept-Language
(its current UI language) wins over the saved profile locale.

### Forms — `@/lib/useForm`

```ts
const form = useForm({ email: '', quota: 1024, forward: false }, {
  validate: (v) => ({ email: !v.email && { id: 'Wajib diisi', en: 'Required' } }),
});
<Input {...form.bind('email')} />            // value + onChange (numbers stay numbers)
<Switch {...form.bindCheck('forward')} />    // checked + onCheckedChange
form.values; form.setValue('quota', 2048); form.setValues({...});
form.errors.email                             // Msg | string — pass to <FormField error>
form.handleSubmit(async (values) => { ... }) // runs validate, sets submitting, maps ApiError.fields to errors
form.applyApiError(e)                         // manual mapping (true = every field message was shown, inline or toast)
form.dirty; form.reset(next?); form.submitting
```

`handleSubmit` catches `ApiError` with `fields` and shows them under the right inputs; any other error is shown
as a toast (exactly once, also when `useApiMutation` already toasted it). Field names must match the API's field names.

Server field mapping rules (`applyApiError`, also used by `handleSubmit`):
- Messages go through **`fieldErrorText()`** (`@/lib/fieldErrors`): machine codes (`required`, `invalid_path`,
  `current_ip_missing`, `duplicate`, … any `snake_case` code) become Indonesian/English sentences, bilingual
  `"Indonesia / English"` strings are cut to the current language, `{ id, en }` objects are localized. Modules no
  longer need their own `fe()` mappers; add module-specific codes once with
  `registerFieldErrorCodes({ quota_exceeded: ['Kuota habis', 'Quota used up'] })`. `FormField` applies the same mapping to its `error`.
- Nested keys land on their nearest field: `reminders_before.0` → `reminders_before`, `rbls[2].host` → `rbls.2.host` → `rbls`.
- A key that matches no field of the form, or a field whose `form.errors.x` the page never renders (the form
  tracks which error keys you read), is shown in a toast (title = the API message, description = the field
  messages) instead of being silently dropped. The toast replaces `useApiMutation`'s generic field-error toast.

### Auth — `@/lib/auth`

```ts
const me = useMe();          // { user, impersonator, accounts, mode: 'sim'|'linux', demo, unreadNotifications, apiToken }
isSuperAdmin(me); isStaff(me); isCustomer(me);
can('accounts.create')       // super admin always true; admin needs the permission
const allowed = useCan('dns.manage');
const meta = useMeta().data; // branding, mode, demo, version (public /api/auth/meta)
await logout(); await stopImpersonation(); await impersonate(userId);
```

### Current hosting account — `@/lib/modules`

```ts
const accountId = useAccountId();               // number from :accountId
const { account, isLoading } = useAccount();    // GET /api/accounts/:id (MODULE_GUIDE §3 contract)
account?.limits?.max_email_accounts             // 0 = unlimited
account?.usage?.email_accounts
account?.features?.includes('ssh')
account?.status === 'suspended'                 // the layout already shows a red banner
```

While the `accounts` module is not deployed, `useAccount` falls back to the `/api/auth/me` entry
(`account.partial === true`, no limits/usage) — always handle missing fields with `?.`.

### i18n — `@/lib/i18n`

Indonesian is the default; every user-facing string is bilingual.

```ts
t('Simpan perubahan', 'Save changes')               // string for the current locale
tm({ id: 'Akun Email', en: 'Email Accounts' })      // Msg | string → string
const locale = useLocale();                          // 'id' | 'en' (re-render on change)
type Msg = { id: string; en: string };
```

Components accept `Text` (`Msg | string`) for titles/labels, so you can pass `{ id, en }` objects directly.
Interpolate with template strings: `t(`${n} akun dipilih`, `${n} accounts selected`)`.

### Formatting — `@/lib/format` (Asia/Jakarta time zone, id-ID / en-US)

| function | example |
|---|---|
| `formatBytes(1536000)` | `1,5 MB` |
| `formatMB(10240)` | `10 GB` (MB number in) — `formatMB(0, { zeroIsUnlimited: true })` → `Tak terbatas` |
| `formatLimit(0, 'mb')` / `formatLimit(50)` | `Tak terbatas` / `50` |
| `formatNumber(12345)` | `12.345` |
| `formatPercent(42.5, 1)` | `42,5%` |
| `formatIDR(15000)` | `Rp 15.000` |
| `formatDate(d)` / `formatDateTime(d)` / `formatTime(d)` | `6 Des 2026` / `6 Des 2026 14.05` |
| `formatRelative(d)` | `3 menit yang lalu` |
| `formatDuration(3725)` | `1 jam 2 menit` (EN `1h 2m`) |
| `usagePercent(used, limit)` | 0–100 (0 when unlimited) |
| `unlimited()` | `Tak terbatas` / `Unlimited` |

API dates are UTC `YYYY-MM-DD HH:MM:SS` strings — pass them straight in, they are parsed as UTC.

### Misc — `@/lib/utils`, `@/lib/theme`

`cn(...classes)` (clsx + tailwind-merge), `copyText(v)`, `generatePassword(18)`, `passwordScore(pw)`,
`joinPath(...)`, `sleep(ms)`. Theme: `useTheme()` → `{ theme, resolved, setTheme, toggle }` (handled by the shell).

---

## 5. Components

Everything is exported from **`@/components/ui`**. All components are typed, keyboard accessible,
dark-mode ready and accept `className`. `Text` = `Msg | string`; `Content` = `Text | ReactNode`.

### Actions

**Button** — `variant`: `primary` (default) · `secondary` · `outline` · `ghost` · `danger` · `danger-outline` · `link`;
`size`: `xs` · `sm` · `md` · `lg`; `loading`, `icon`, `iconRight`, `block`, `to` (router link), `href` (external, new tab).
```tsx
<Button icon={Plus} onClick={open}>{t('Buat akun', 'Create account')}</Button>
<Button variant="outline" to={hostingPath(id, 'files')}>File Manager</Button>
<Button variant="danger" loading={del.isPending} icon={Trash2}>{t('Hapus', 'Delete')}</Button>
```
**IconButton** — icon-only, `label` is required (aria-label + tooltip): `<IconButton icon={Pencil} label={t('Ubah','Edit')} variant="ghost" />`.
**CopyButton** — `value`, optional `label` (renders a small outline button), `toastText`.
**ActionMenu** — "⋯" menu: `items: ActionItem[]` (`label, icon, onSelect | to, danger, disabled, hidden, separator`).
**DropdownMenu** family — `DropdownMenu, DropdownMenuTrigger (asChild), DropdownMenuContent, DropdownMenuItem (icon, danger, shortcut), DropdownMenuCheckboxItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuGroup`.

### Form controls

Wrap every control in **FormField** (`label`, `hint`, `error`, `required`, `optional`, `labelAside`, `htmlFor`).
FormField auto-generates an id and wires `id`, `aria-describedby`, `aria-invalid` and `aria-required` into its child.
With `htmlFor` and a single wrapper child (`<div><Input id="x" /><Button /></div>`), the id is **not** copied onto
the wrapper: the aria props go to the descendant with that id, and a plain layout element (`div`, `span`…) never
gets the id (no duplicate ids). `error` accepts server codes (`required`) — see `fieldErrorText` in §4.

| FormField prop | |
|---|---|
| `label`, `hint` | `Content`; the hint is replaced by `error` when there is one |
| `error` | `Text` (e.g. `form.errors.email`), rendered with `role="alert"` and marks the control `aria-invalid` |
| `required` / `optional` | red `*` + `aria-required` / "(opsional)" after the label |
| `htmlFor` | id of the control. Optional for a single element child (generated); **required** for the cases below |
| `labelAside` | node at the right of the label row (link, `InfoTip`) |

**Child rules:** props are injected only when the child is **exactly one real element** (`Input`, `Select`,
`Textarea`, `PasswordInput`, or your component that forwards `id` / `aria-*` to its control). A Fragment,
plain text or several children are rendered untouched (a Fragment is never cloned, so React does not warn
about `id` on a Fragment); then pass `htmlFor="x"` and put `id="x"` on the real control yourself.
Inputs keep their natural height and stay top-aligned when a grid row stretches the field (e.g. the
neighbouring field has a hint), so `grid sm:grid-cols-2` rows of FormFields line up.

```tsx
<FormField label={t('Alamat email', 'Email address')} hint={t('Dipakai untuk login webmail.', 'Used for webmail login.')} error={form.errors.email} required>
  <Input suffix={`@${domain}`} {...form.bind('email')} />
</FormField>
```

| component | key props |
|---|---|
| `Input` | all `<input>` props + `icon`, `prefix` ("https://"), `suffix` ("MB"), `trailing`, `inputSize` (`sm/md/lg`), `mono` |
| `Textarea` | `<textarea>` props + `mono` |
| `Select` (styled native) | `options: { value, label: Text, disabled? }[]`, `placeholder`, `selectSize`, or `<option>` children |
| `Checkbox` | `checked` (`true/false/'indeterminate'`), `onCheckedChange`, `label`, `description` |
| `Switch` | `checked`, `onCheckedChange`, `label`, `description`, `size`, `labelLeft` (settings rows) |
| `RadioGroup` | `value`, `onValueChange`, `options: { value, label, description?, icon?, disabled? }[]`, `variant: 'list' \| 'cards'`, `columns`, `orientation` |
| `PasswordInput` | Input props + `generate` (strong random + copy), `showStrength` meter, `onValueChange` |
| `SearchInput` | `value: string` + `onValueChange(value: string)` (**not** `onChange`), `debounce` ms (default 0; `useListQuery` already debounces), `slashFocus` ("/" focuses it), `placeholder` (also the aria-label), other Input props. Escape / the × button clear it |
| `ReadonlyField` | `value` — read-only mono value with copy button (keys, hostnames) |
| `Label` | `required`, `optional` (use FormField instead when possible) |

### Layout

**PageHeader** — top of every page: `title`, `description`, `icon`, `badge` (e.g. `<StatusBadge/>`),
`actions` (primary action last), `back={{ to, label }}` for detail pages, `breadcrumbs` (rarely needed —
the topbar already shows area › group › page). Sets `document.title`. Below `sm` its bottom margin is dropped when
the parent is a `grid`/`flex` column (pages use `grid gap-6`), so phones get one 24px gap before the first row;
desktop spacing is unchanged.
```tsx
<PageHeader title={t('Akun Email', 'Email Accounts')} description={t('Kotak surat untuk domain Anda.', 'Mailboxes for your domains.')}
  actions={<Button icon={Plus} onClick={() => setOpen(true)}>{t('Buat akun email', 'Create email account')}</Button>} />
```
**Topbar breadcrumbs** (shell, automatic: area › group › page from the manifest; hidden below `md`, where
the page title is enough). The full trail is shown whenever it fits; only when it really overflows the topbar
space (measured, e.g. with the account switcher and "Kembali ke Admin" visible) do the middle crumbs fold into
a "…" menu, then the first crumb too. The current page is truncated only as the last resort, so keep page
titles short.

**Card** (`interactive` for hover lift) + `CardHeader` (`title`, `description`, `icon`, `actions`) / `CardTitle` / `CardDescription` / `CardContent` / `CardFooter`.
**Section** — titled block for settings pages: `title`, `description`, `actions`, `footer`, `layout: 'split' | 'stacked'`, `plain`. Stack several with **SectionStack**.
**SaveBar** — sticky bottom bar when a form is dirty: `dirty`, `saving`, `onSave`, `onReset`, `message`, `saveLabel`.
**Toolbar** + **ToolbarSpacer** — filter rows above lists.
**Tabs** — Radix tabs with Krevia styling:

| part | props |
|---|---|
| `Tabs` | Radix root: `value` / `defaultValue` / `onValueChange(value: string)`, `orientation` |
| `TabsList` | `variant: 'underline'` (default) \| `'pills'`, `className`, `ref`. Scrolls sideways when the tabs do not fit (phones): the overflowing edge fades out, `data-overflow-left` / `data-overflow-right` are set, and the active tab is scrolled into view on mount and on every change, so the last tab (e.g. DNSSEC) is always discoverable |
| `TabsTrigger` | `value` (required), `icon`, `count` (small number pill), `disabled` |
| `TabsContent` | `value`; adds `pt-5` |

Keep tab labels short (1–2 words); never put a tab row inside another horizontally scrolling element.
**Steps** — wizard stepper: `steps: { title, description? }[]`, `current` (0-based), `orientation`, `onStepClick`.
**KeyValueList** — definition list for detail cards:

| prop / item field | |
|---|---|
| `items[].label` | `Content` (left column) |
| `items[].value` | `ReactNode` (right column; `null` / `undefined` shows "—") |
| `items[].copy` | **the string to copy** (`copy: row.ip`), not a boolean — adds a small copy button |
| `items[].mono`, `items[].hint`, `items[].hidden` | monospace value that may break anywhere (hashes, keys, paths; normal text wraps between words) · small text under the label · skip the row |
| `columns: 1 \| 2`, `dense`, `className` | two columns from `sm`, tighter rows |

### Data display

**DataTable<T>** — the list workhorse.

| prop | |
|---|---|
| `columns: Column<T>[]` | `{ key, header, render?(row,i), sortable? (true or server field), align, width, mono, primary (mobile card title), hideOnMobile, hideBelowLg, sortValue?, cardActions?, label? }` |
| `list` | result of `useListQuery()` → server pagination/search/sort |
| `rows` | client-side array (local search/sort/pagination, `pageSize` default 25, 0 = off) |
| `loading`, `error`, `onRetry` | skeleton rows / error state (automatic with `list`) |
| `rowKey` | default `row.id` |
| `onRowClick` / `rowHref` | whole row clickable / link |
| `rowActions(row) => ActionItem[]` | "⋯" menu per row |
| `selectable` + `bulkActions: { label, icon, danger, onSelect(rows, clear) }[]` | checkbox column + bulk toolbar |
| `searchable`, `searchPlaceholder`, `searchText(row)` | search box |
| `toolbar` | filters/buttons next to search |
| `empty` | `EmptyStateProps` or node — shown when there are no rows and no search |
| `dense`, `card` (default true), `caption`, `hidePagination` | |

On screens < 768 px rows render as cards automatically (title = `primary` column). The card header holds the
row's controls top-right: the `rowActions` "⋯" menu plus every column with an **empty `header`** (icon /
button-only columns such as edit, delete, "Pasang SSL") or `cardActions: true`; all other columns become
labelled rows. Set `cardActions: false` to keep an empty-header column as a row. Give icon-only columns a
`label` (Text): it becomes the screen-reader header text in the table (empty headers fall back to
"Tindakan / Actions") and the accessible name of the cell's control group in the card. Controls inside cells
still need their own names (`IconButton label`, `aria-label`).

**Pagination** — `page` (1-based), `perPage`, `total`, `onPageChange`, `onPerPageChange`, `perPageOptions`.
**Badge** — short status / category pill (single line, truncates):

| prop | |
|---|---|
| `tone` | `neutral` (default) · `primary` · `success` · `warning` · `danger` · `info` |
| `dot` / `pulse` | coloured dot before the text / animated dot for in-progress states |
| `icon` | Lucide icon (decorative, `aria-hidden`) |
| `size` | `sm` (22 px, default) · `md` (28 px) |
| `outline` | border + tone text on a transparent background |
| other | any `<span>` props (`title`, `className`…); children = the label. Prefer `StatusBadge` for record statuses |
**StatusBadge** — `status` string → colour + localised label (`active, suspended, pending, running, queued, done, failed, error, disabled, expired, …`); unknown statuses render neutral. `label` overrides the text.
Also known: in progress (pulsing) `creating, provisioning, installing, upgrading, cloning, uploading, removing, deleting, processing, in_progress`;
success `sent, ready, installed, confirmed, restored, renewed, resolved`; info `simulated, scheduled, available, info`;
warning `partial, warn, quarantined, on_hold`; danger `timeout, fail, rejected`; neutral `skipped, ignored, retired, deleted, refunded`.
Keys are case-insensitive and `-`/space are read as `_` (`in-progress` = `in_progress`). Need another? Ask the foundation owner instead of a local mapper.
**StatCard** — `label`, `value`, `icon`, `tone`, `hint`, `trend: { value: +12.5, label?, invert? }`, `to`, `loading`.
**UsageMeter** — `label`, `value`, `limit` (**0 = unlimited**), `unit: 'mb' | 'count'`, `icon`, `compact`, `to`. Colour: < 70 % green, < 90 % amber, else red.
**Progress** — `value` 0–100, `tone` (or `'auto'` = usage colours), `size`, `indeterminate`.
**Avatar** (`name`, `src`, `size`), **Kbd**, **InfoTip** (`content` — small "i" tooltip next to labels).
**CodeBlock** — `code`, `title`, `copy` (default true), `maxHeight`, `wrap`.
**Charts** (lazy recharts, theme colours): `AreaChart` / `BarChart` (`data`, `xKey`, `series: { key, label, color? }[]`, `height`, `valueFormatter` (compact: the Y axis is a fixed 56px, e.g. `1,2 jt`), `tooltipFormatter` (full value in the tooltip, e.g. `formatIDR` → `Rp 1.200.000`; defaults to `valueFormatter`), `xFormatter` (ticks + tooltip label), `stacked`, `hideLegend`, `hideGrid`; Bar: `horizontal`), `DonutChart` (`data: { label, value, color? }[]`, `centerLabel`, `centerValue`, `valueFormatter`). `CHART_COLORS`, `chartColor(i)`.

### Feedback & states

**Alert** / **Callout** — `tone` (`info/success/warning/danger/neutral`), `title`, children, `icon` (or `false`), `action`, `onDismiss`.
**EmptyState** — `icon`, `title`, `description`, `action`, `secondary`, `compact`.
**ErrorState** — `error`, `onRetry`, `title`, `backTo` (friendly message from any error). Transient errors
(5xx, network, 408/429) show "Coba lagi" when `onRetry` is given; permanent 4xx never do — 404 shows
"not found", 401/403 "no access", others "could not be processed", each with "Kembali" (`backTo` or
history back) and "Ke beranda". The server message is shown under the title only when it adds information:
it is hidden when it repeats the title or the hint (ignoring case and punctuation, either language), so a
404 reads "Data tidak ditemukan" once. Permanent 4xx are never retried by the query client, so they appear
immediately.
**Spinner** (`size`, `label`), **PageLoader** (centered spinner for a page), **Skeleton** (`className` for size).
**Toasts** — `import { toast } from 'sonner'`: `toast.success(t('Berhasil …', 'Successfully …'))`, `toast.error(...)`. Prefer `useApiMutation({ success })` which toasts for you.

### Overlays

**Dialog** / **Modal** — `open`, `onOpenChange`, `title`, `description`, `icon`, `tone` (`default/danger/warning`), `size` (`sm…2xl`), `footer`, `dismissable`, `trigger`.
**FormDialog** — Dialog that is a `<form>`: `onSubmit`, `submitting`, `submitLabel`, `cancelLabel`, `submitDisabled`, `danger`, `footerStart`. Enter submits; the dialog cannot be dismissed while submitting.
**confirm(options): Promise<boolean>** — imperative confirm, no state needed:
```ts
if (await confirm({
  title: t(`Hapus ${row.email}?`, `Delete ${row.email}?`),
  description: t('Semua email di kotak surat ini ikut terhapus dan tidak bisa dikembalikan.', 'All mail in this mailbox is deleted too and cannot be recovered.'),
  danger: true,
  confirmLabel: t('Hapus', 'Delete'),
  typeToConfirm: row.email,                      // optional: user must type this exactly
  onConfirm: () => del.mutateAsync(row),          // optional: spinner in the dialog, stays open on error
})) { /* confirmed */ }
```
**Sheet** / **Drawer** — side panel: `open`, `onOpenChange`, `title`, `description`, `side`, `size`, `footer`, `bare`.
**Tooltip** (`content`, `side`, `align`, child element), **Popover** + `PopoverTrigger` (asChild) + `PopoverContent` + `PopoverClose`.
**JobProgressDialog** — `jobId`, `onClose`, `title`, `description`, `successMessage`, `onDone(job)`, `onFailed(job)`. Shows progress, message, log tail.

### Files, code & terminal

**FileDropzone** — `url` (or `(file) => url`), `field` ('file'), `data` (extra fields), or `uploader(file, onProgress)`; `accept`, `multiple`, `maxSize` (bytes), `concurrency`, `hint`, `onUploaded(file, res)`, `onComplete(results)`, `compact`. Per-file progress, cancel (while uploading) and dismiss built in.
**CodeEditor** (lazy CodeMirror) — `value`, `onChange`, `filename` (detects language: php, js/ts, json, css, html, xml, md, py, sql, yaml…), `language`, `readOnly`, `height`, `wrap`, `onSave` (Ctrl/Cmd+S), `placeholder`. `languageFromFilename(name)`.
**Terminal** (lazy xterm) — `url` (relative `/api/...` becomes ws(s)://host/...), `reconnect` (default true, backoff), `onStatus`, `resizeMessage(cols, rows)` (default JSON `{type:'resize',cols,rows}`; `null` disables), `fontSize`, `welcome`, `height`. Text frames are written to the screen; keystrokes are sent as text.

### Brand

**BrandLogo** (`size`, `withText`, `tone: 'default' | 'light'`, `subtitle`) uses `branding.logo_url` when set; **BrandMark** (the "K" monogram); **SimModeBadge** (only renders in simulation mode).

---

## 6. Page patterns

### 6.1 List page — DataTable + create FormDialog + row actions + confirm delete

```tsx
// web/src/modules/email/pages/EmailAccounts.tsx
import { Inbox, KeyRound, Mail, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button, confirm, DataTable, FormDialog, FormField, Input, PageHeader, PasswordInput, StatusBadge, UsageMeter, type Column } from '@/components/ui';
import { formatMB } from '@/lib/format';
import { t } from '@/lib/i18n';
import { hostingPath, useAccount, useAccountId } from '@/lib/modules';
import { useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';

interface Mailbox { id: number; email: string; quota_mb: number; used_mb: number; status: string }

export default function EmailAccounts() {
  const accountId = useAccountId();
  const { account } = useAccount();
  const base = `/api/accounts/${accountId}/email`;
  const list = useListQuery<Mailbox>(base, { perPage: 20 });
  const [open, setOpen] = useState(false);

  const del = useApiMutation<Mailbox>({
    method: 'DELETE',
    url: (m) => `${base}/${m.id}`,
    invalidate: [base, `/api/accounts/${accountId}`],
    success: { id: 'Berhasil menghapus akun email', en: 'Email account deleted' },
  });

  const columns: Column<Mailbox>[] = [
    { key: 'email', header: t('Alamat', 'Address'), sortable: true, primary: true, render: (m) => <span className="font-medium">{m.email}</span> },
    { key: 'used_mb', header: t('Terpakai', 'Used'), align: 'right', render: (m) => `${formatMB(m.used_mb)} / ${formatMB(m.quota_mb, { zeroIsUnlimited: true })}` },
    { key: 'status', header: t('Status', 'Status'), render: (m) => <StatusBadge status={m.status} /> },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Mail}
        title={t('Akun Email', 'Email Accounts')}
        description={t('Buat alamat email profesional untuk domain Anda.', 'Create professional email addresses for your domains.')}
        actions={<Button icon={Plus} onClick={() => setOpen(true)}>{t('Buat akun email', 'Create email account')}</Button>}
      />
      {account?.limits && (
        <UsageMeter compact label={t('Akun email', 'Email accounts')} value={account.usage?.email_accounts} limit={account.limits.max_email_accounts} />
      )}
      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari alamat…', 'Search addresses…')}
        rowHref={(m) => hostingPath(accountId, `email/${m.id}`)}
        rowActions={(m) => [
          { label: t('Ganti kata sandi', 'Change password'), icon: KeyRound, to: hostingPath(accountId, `email/${m.id}`) },
          {
            label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true,
            onSelect: () => void confirm({
              title: t(`Hapus ${m.email}?`, `Delete ${m.email}?`),
              description: t('Semua email di kotak surat ini akan terhapus permanen.', 'All mail in this mailbox will be permanently deleted.'),
              danger: true, confirmLabel: t('Hapus', 'Delete'),
              onConfirm: () => del.mutateAsync(m),
            }),
          },
        ]}
        empty={{
          icon: Inbox,
          title: t('Belum ada akun email', 'No email accounts yet'),
          description: t('Alamat seperti info@domainanda.id membuat bisnis Anda terlihat lebih profesional.', 'An address like info@yourdomain.id makes your business look more professional.'),
          action: <Button icon={Plus} onClick={() => setOpen(true)}>{t('Buat akun email', 'Create email account')}</Button>,
        }}
      />
      <CreateMailboxDialog open={open} onOpenChange={setOpen} base={base} domain={account?.primary_domain ?? ''} />
    </div>
  );
}

function CreateMailboxDialog({ open, onOpenChange, base, domain }: { open: boolean; onOpenChange: (v: boolean) => void; base: string; domain: string }) {
  const form = useForm({ user: '', password: '', quota_mb: 1024 });
  const create = useApiMutation({ url: base, invalidate: [base], errorToast: false, success: { id: 'Berhasil membuat akun email', en: 'Email account created' } });
  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { onOpenChange(v); if (!v) form.reset(); }}
      icon={Mail}
      title={t('Buat akun email', 'Create email account')}
      submitLabel={t('Buat', 'Create')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        await create.mutateAsync({ ...v, email: `${v.user}@${domain}` });
        onOpenChange(false);
        form.reset();
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Alamat', 'Address')} error={form.errors.user} required>
          <Input suffix={`@${domain}`} autoFocus {...form.bind('user')} />
        </FormField>
        <FormField label={t('Kata sandi', 'Password')} error={form.errors.password} required>
          <PasswordInput generate showStrength value={form.values.password} onValueChange={(v) => form.setValue('password', v)} />
        </FormField>
        <FormField label={t('Kuota', 'Quota')} hint={t('0 = tak terbatas', '0 = unlimited')}>
          <Input type="number" min={0} suffix="MB" {...form.bind('quota_mb')} />
        </FormField>
      </div>
    </FormDialog>
  );
}
```

### 6.2 Detail page with tabs

```tsx
export default function MailboxDetail() {
  const accountId = useAccountId();
  const { mailboxId } = useParams();
  const { data, isLoading, error, refetch } = useApi<Mailbox>(`/api/accounts/${accountId}/email/${mailboxId}`);
  if (isLoading) return <PageLoader />;
  if (error || !data) return <ErrorState error={error} onRetry={refetch} />;
  return (
    <div className="grid gap-6">
      <PageHeader back={{ to: hostingPath(accountId, 'email'), label: t('Semua akun email', 'All email accounts') }}
        title={data.email} badge={<StatusBadge status={data.status} />} />
      <Tabs defaultValue="overview">
        <TabsList>
          <TabsTrigger value="overview">{t('Ringkasan', 'Overview')}</TabsTrigger>
          <TabsTrigger value="forwarders" count={data.forwarders?.length}>{t('Penerusan', 'Forwarders')}</TabsTrigger>
          <TabsTrigger value="settings">{t('Pengaturan', 'Settings')}</TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className="pt-6">
          <Card><CardContent><KeyValueList columns={2} items={[{ label: t('Kuota', 'Quota'), value: formatMB(data.quota_mb) }]} /></CardContent></Card>
        </TabsContent>
        {/* … */}
      </Tabs>
    </div>
  );
}
```

### 6.3 Settings page — Sections + SaveBar

```tsx
export default function MailSettings() {
  const { data } = useApi<Settings>('/api/admin/email/settings');
  return data ? <SettingsForm initial={data} /> : <PageLoader />;
}

function SettingsForm({ initial }: { initial: Settings }) {
  const form = useForm(initial);
  const save = useApiMutation({ method: 'PUT', url: '/api/admin/email/settings', invalidate: ['/api/admin/email/settings'], errorToast: false,
    success: { id: 'Berhasil menyimpan pengaturan email', en: 'Email settings saved' } });
  return (
    <div className="grid gap-6 pb-24">
      <PageHeader title={t('Pengaturan Email', 'Email Settings')} />
      <SectionStack>
        <Section title={t('Batas pengiriman', 'Sending limits')} description={t('Mencegah akun yang diretas mengirim spam massal.', 'Stops hacked accounts from sending mass spam.')}>
          <FormField label={t('Maks. email per jam per domain', 'Max emails per hour per domain')} error={form.errors.max_per_hour}>
            <Input type="number" {...form.bind('max_per_hour')} />
          </FormField>
        </Section>
        <Section title="Greylisting" description={t('Menunda email dari pengirim tak dikenal beberapa menit.', 'Delays mail from unknown senders for a few minutes.')}>
          <Switch {...form.bindCheck('greylisting')} label={t('Aktifkan greylisting', 'Enable greylisting')} />
        </Section>
      </SectionStack>
      <SaveBar dirty={form.dirty} saving={form.submitting} onReset={() => form.reset()}
        onSave={form.handleSubmit(async (v) => { const res = await save.mutateAsync(v); form.reset(res); })} />
    </div>
  );
}
```

### 6.4 Wizard

```tsx
const STEPS = [{ title: t('Domain', 'Domain') }, { title: t('Paket', 'Package') }, { title: t('Tinjau', 'Review') }];
const [step, setStep] = useState(0);
<Card>
  <CardContent className="grid gap-6">
    <Steps steps={STEPS} current={step} onStepClick={(i) => i < step && setStep(i)} />
    {step === 0 && <DomainStep form={form} />}
    {step === 1 && <PackageStep form={form} />}
    {step === 2 && <ReviewStep values={form.values} />}
  </CardContent>
  <CardFooter className="justify-between">
    <Button variant="outline" disabled={step === 0} onClick={() => setStep(step - 1)}>{t('Kembali', 'Back')}</Button>
    {step < 2 ? <Button onClick={() => setStep(step + 1)}>{t('Lanjut', 'Next')}</Button>
              : <Button loading={form.submitting} onClick={form.handleSubmit(submit)}>{t('Buat akun', 'Create account')}</Button>}
  </CardFooter>
</Card>
```
Use `RadioGroup variant="cards"` for choices with descriptions (packages, PHP versions, app types).

### 6.5 Background job with progress

```tsx
const [jobId, setJobId] = useState<number | null>(null);
const install = useApiMutation<{ path: string }, { job: { id: number } }>({
  url: `/api/accounts/${accountId}/apps/wordpress`,
  onSuccess: (res) => setJobId(res.job.id),
});
<Button icon={Download} loading={install.isPending} onClick={() => install.mutate({ path: '/' })}>{t('Pasang WordPress', 'Install WordPress')}</Button>
<JobProgressDialog
  jobId={jobId}
  onClose={() => setJobId(null)}
  title={t('Memasang WordPress', 'Installing WordPress')}
  successMessage={t('WordPress berhasil dipasang', 'WordPress installed successfully')}
  onDone={() => invalidate(`/api/accounts/${accountId}/apps`)}
/>
```

When the job finishes the dialog shows `successMessage` **and** toasts it (`toast.success`) before calling
`onDone`, so the user still gets feedback when `onDone` closes the dialog, navigates or unmounts the page. Do not
add your own success toast in `onDone` when you pass `successMessage` (it would show twice).

### 6.6 Admin dashboard widgets

Use a responsive grid of `StatCard`s (`grid gap-4 sm:grid-cols-2 xl:grid-cols-4`), then cards with charts
(`AreaChart` inside `Card > CardHeader + CardContent`). Never fetch more than you display; poll with
`refetchInterval` only for live metrics (≥ 5 s).

---

## 7. UX writing guide

- **Bahasa Indonesia first, natural and friendly** — like a helpful colleague, not a manual. Use "Anda".
  Avoid stiff translations ("Silakan melakukan penghapusan") → write "Hapus akun ini?".
- **Short titles, sentence case:** "Akun email", "Buat database". Buttons are verbs: *Buat*, *Simpan*, *Hapus*, *Pasang*, *Mulai ulang*.
- **Explain consequences** before destructive or disruptive actions: what happens, whether it can be undone.
  "Semua file, email dan database akan dihapus permanen. Tindakan ini tidak bisa dibatalkan."
- **Success toasts start with "Berhasil …"** (EN "… successfully" / past tense): "Berhasil membuat akun email".
- **Errors are human:** say what went wrong and what to do next. Never show raw codes, stack traces or
  `ERR_SOMETHING`. The server already localises `message`; inline field errors come from `fields`.
- **Empty states teach:** what this feature is for, why it is useful, and one primary action.
- **Hints instead of manuals:** one-line `hint` under fields ("0 = tak terbatas", "Contoh: blog.domainanda.id").
- Technical terms that users know stay in English: DNS, SSL, FTP, cron, PHP, WordPress, backup, record.
- Units and numbers via `format*` helpers only (1.024 MB → "1 GB", "Rp 15.000").
- Every string needs both languages: `t('…', '…')` or `{ id, en }`. No lorem ipsum, no "TODO" in UI.

---

## 8. Visual rules

- **Spacing:** 8 px grid. Page sections `gap-6`, inside cards `gap-4`, form fields `gap-4`, inline controls `gap-2`/`gap-3`.
- **Page width:** the shell sets the content container (max ~1400 px) and padding — do not add your own outer
  padding or `max-w-*` wrappers except for narrow forms (`max-w-2xl`).
- **Every page starts with `<PageHeader>`** inside `<div className="grid gap-6">`.
- **Tables vs cards:** lists of homogeneous records → `DataTable`. Few rich items (≤ 8: apps, plans, servers) → grid of `Card interactive`.
  Settings → `Section`s. Key facts → `KeyValueList`. Numbers → `StatCard` / `UsageMeter`.
- **Colours:** use theme tokens only — `text-fg`, `text-fg-muted`, `text-fg-subtle`, `bg-surface`, `bg-surface-2`,
  `bg-canvas`, `border-line`, `text-primary-text`, `bg-primary-soft`, `text-success|warning|danger|info`, `bg-*-soft`.
  Never hard-code hex colours — dark mode depends on the tokens.
- **Status colours mean something:** green = healthy/active, amber = attention, red = error/destructive/suspended, blue = info/primary.
- **Icons:** `lucide-react` only, 16 px in buttons (handled), 20 px in headers/tiles. One icon per concept, consistent across pages
  (Mail = email, Globe = domains, Database, FolderOpen = files, ShieldCheck = security, HardDrive = disk/backups).
- **Typography:** Plus Jakarta Sans for UI, JetBrains Mono (`font-mono` or `mono` props) for paths, IPs, hashes, code.
- **One primary button per view.** Secondary actions are `outline`/`ghost`; destructive are `danger` (in confirm dialogs) or menu items with `danger`.
- **Motion:** use what the components provide; no custom animations. All motion respects `prefers-reduced-motion`.

---

## 9. Accessibility & responsive

- Use the provided components — they handle focus rings (`focus-visible`), labels, roles and keyboard support.
- Every input has a label (FormField); icon-only buttons use `IconButton` with `label`.
- Do not use colour as the only signal: StatusBadge has text; meters show numbers.
- Text contrast meets WCAG AA in both themes when you use tokens; never put `text-fg-subtle` on `bg-surface-3` for body text.
- Keyboard: dialogs trap focus and close on Escape; tables rows are reachable by Tab; Ctrl/Cmd+K opens the palette — don't override it.
- Responsive: test at 375 px. Use `sm:` / `lg:` grids (`grid gap-4 sm:grid-cols-2 lg:grid-cols-3`), let DataTable switch to cards,
  wrap action groups (`flex flex-wrap gap-2`), avoid fixed widths > 320 px.
- Images need `alt`; decorative icons get `aria-hidden` (lucide icons inside components already do).

### QA scripts (curl / Playwright against a dev stack)

- Non-browser API calls must send the CSRF header `x-kp-client: web` (the exact value `web/src/lib/api.ts`
  sends; the server rejects mutations without an `x-kp-client` header). Add `accept-language: en` for English.
- Git Bash rewrites arguments that look like absolute paths (`/api/...`, `/hosting/1/...`) into
  `C:/Program Files/Git/...`. Run such scripts with `MSYS_NO_PATHCONV=1` (e.g. `export MSYS_NO_PATHCONV=1`).
- `KeyValueList` item `copy` takes the **string to copy** (`copy: row.password`), not a boolean.
- Screenshot flows: copy the team `shot.mjs` and add steps between `goto` and `screenshot`
  (`page.getByRole('tab', { name: 'DNSSEC' }).click()`, `page.getByLabel(...).fill(...)`); in `page.evaluate`
  read layout facts (`[role=tablist]` `data-overflow-*`, `header nav ol` text, `[role=alert]` text) instead of
  only eyeballing PNGs. Check 1440 / 1280 / 390 px, light + dark, ID + EN.
- Measure instead of looking: for overflow list `main *` elements whose `getBoundingClientRect().right > innerWidth`
  (a nowrap/`truncate` child inside a `grid` whose implicit column is `auto` widens the column — give such grids
  `grid-cols-[minmax(0,1fr)]`); for spacing compare the topbar bottom, `main header` bottom and its next sibling top.
- A flow that changes server policy (e.g. "require 2FA for staff" as a user without 2FA) redirects the session to
  `/account/security?required=1`; reseed your private data dir afterwards (`seed.ts --reset`) before other checks.

---

## 10. Do / do not

**Do**
- Keep everything for your module inside `web/src/modules/<key>/`.
- Lazy-load every page; keep the manifest tiny.
- Use `useApi` / `useApiMutation` / `useListQuery` (never raw `fetch`) so auth, errors, toasts and cache work.
- Invalidate both your list and `/api/accounts/:id` when usage counters change.
- Handle loading, empty and error states on every page.
- Check `can('<perm>')` before showing staff-only actions; the API enforces it anyway.
- Run `npx tsc --noEmit -p .` and `npx vite build` before handing over.

**Do not**
- Add npm dependencies (everything you need is installed: radix-ui, cmdk, sonner, lucide-react, recharts, CodeMirror, xterm, date-fns, qrcode).
- Add global CSS, `<style>` tags, or edit `web/src/styles/app.css`. Use Tailwind utility classes with theme tokens.
- Edit core files (`web/src/lib/*`, `web/src/components/*`, `web/src/app/*`, `web/src/layouts/*`, `web/src/pages/*`).
  Need something? Ask the foundation owner, or build it module-private in `components/`.
- Import from another module's folder.
- Use `window.alert/confirm/prompt` — use `confirm()` and toasts.
- Hard-code colours, fonts, Indonesian-only or English-only strings, or show raw API error codes.
- Put secrets in the URL or localStorage.
