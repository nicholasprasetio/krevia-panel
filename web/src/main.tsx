import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { Providers } from '@/app/providers';
import { createAppRouter } from '@/app/router';
import { loadModules } from '@/lib/modules';
import '@/styles/app.css';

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
