import { SessionProvider } from '@jpkell/auth-client';
import { configureStyleNonce, EmptyState, ThemeProvider, ToastProvider, TooltipProvider } from '@jpkell/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { pageFor } from './routes';
import { SHELL_PATH } from './shell/path';
import { ConsoleShell } from './shell/ConsoleShell';
import { saveForJinja } from './shell/theme';
import './main.css';

configureStyleNonce();

// A node waking, or Turnstile restarting, answers 503 dependency_unavailable: wait and try again.
const queries = new QueryClient({ defaultOptions: { queries: { retry: (n, e) => n < 3 && (e as { isWaiting?: boolean }).isWaiting === true } } });

const path = SHELL_PATH;
const Page = pageFor(path);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider app="weight-room" defaultDensity="comfortable" onChange={saveForJinja}>
      <SessionProvider>
        <QueryClientProvider client={queries}>
          <TooltipProvider>
            <ToastProvider>
              <ConsoleShell path={path}>
                {Page ? <Page /> : <EmptyState title="This page has not moved yet" description="Open it from the navigation to use the current page." />}
              </ConsoleShell>
            </ToastProvider>
          </TooltipProvider>
        </QueryClientProvider>
      </SessionProvider>
    </ThemeProvider>
  </StrictMode>,
);
