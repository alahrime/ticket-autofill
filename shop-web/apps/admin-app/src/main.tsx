// The admin app's entry: one QueryClient for the page; a reply saying the session is gone goes back to
// /admin to sign in again (the server sends a signed-out /bills there too). Every request goes through
// confirmedFetch: a sensitive action asks for the passkey, an admin with none goes to /passkey.
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ApiError, sendThrough } from '@shop/api-client';
import { App } from './App';
import { confirmedFetch } from './lib/confirm';
import './styles.css';

sendThrough(confirmedFetch);

/** A 401 that isn't a passkey confirmation the admin cancelled: signed out. */
const signedOut = (e: unknown): void => {
  if (e instanceof ApiError && e.status === 401 && e.data?.error !== 'confirm') window.location.assign('/admin');
};

const client = new QueryClient({
  queryCache: new QueryCache({ onError: signedOut }),
  mutationCache: new MutationCache({ onError: signedOut }),
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      // a refusal (4xx) won't change by asking again; a dropped connection might
      retry: (n, e) => n < 2 && !(e instanceof ApiError && e.status < 500),
    },
  },
});

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
