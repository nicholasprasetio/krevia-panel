import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { Providers } from '@/app/providers';
import { createAppRouter } from '@/app/router';
import { loadModules } from '@/lib/modules';
import '@/styles/app.css';

// A page's code or stylesheet failed to load: either an update replaced the hashed files this tab still points at,
// or the connection dropped mid-load. One fresh page load fixes both; a second failure within a minute is left to the
// error screen instead of reloading in a loop.
window.addEventListener('vite:preloadError', (event) => {
  const key = 'kp-preload-reload';
  const last = Number(sessionStorage.getItem(key) ?? 0);
  if (Date.now() - last < 60_000) return;
  sessionStorage.setItem(key, String(Date.now()));
  event.preventDefault();
  window.location.reload();
});

// Routes are built from the module registry, so every module manifest is registered before the router exists.
// (A manifest that fails to load is skipped with a console error; the rest of the panel still works.)
await loadModules();
const router = createAppRouter();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Providers>
      <RouterProvider router={router} />
    </Providers>
  </StrictMode>,
);
