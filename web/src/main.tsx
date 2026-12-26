import { SessionProvider } from '@jpkell/auth-client';
import { configureStyleNonce, EmptyState, ThemeProvider, ToastProvider, TooltipProvider } from '@jpkell/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { IssuerPage, issuerState, Notice } from './issuer/Issuer';
import { pageFor } from './routes';
import { SHELL_PATH } from './shell/path';
import { ConsoleShell } from './shell/ConsoleShell';
import { saveForAccount } from './shell/theme';
import './main.css';

configureStyleNonce();

// A node waking, or Turnstile restarting, answers 503 dependency_unavailable: wait and try again.
const queries = new QueryClient({ defaultOptions: { queries: { retry: (n, e) => n < 3 && (e as { isWaiting?: boolean }).isWaiting === true } } });

const path = SHELL_PATH;
const Page = pageFor(path);

// The issuer's signed-out pages (sign-in, consent, signed out) carry their state in a data block and have no session:
// they are drawn without the console's frame, its session and its queries.
// A notice (not found, refused, failed, a service not answering) is drawn in the console's frame for someone signed in.
const issuer = issuerState();
const notice = issuer && (issuer.view === 'error' || issuer.view === 'off') && issuer.signed_in ? issuer : null;

createRoot(document.getElementById('root')!).render(issuer && !notice ? (
  <StrictMode>
    <ThemeProvider app="weight-room" defaultDensity="comfortable">
      <IssuerPage state={issuer} />
    </ThemeProvider>
  </StrictMode>
) : (
  <StrictMode>
    <ThemeProvider app="weight-room" defaultDensity="comfortable" onChange={saveForAccount}>
      <SessionProvider>
        <QueryClientProvider client={queries}>
          <TooltipProvider>
            <ToastProvider>
              <ConsoleShell path={path}>
                {notice ? <Notice state={notice} /> : Page ? <Page /> : <EmptyState title="This page has not moved yet" description="Open it from the navigation to use the current page." />}
              </ConsoleShell>
            </ToastProvider>
          </TooltipProvider>
        </QueryClientProvider>
      </SessionProvider>
    </ThemeProvider>
  </StrictMode>
));
