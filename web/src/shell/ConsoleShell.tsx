import { useSession } from '@jpkell/auth-client';
import { Alert, Badge, Button, cn, Drawer, DropdownMenu, Icon, IconButton, Modal, ThemePicker, useTheme, type IconName } from '@jpkell/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { shellQuery, type Category, type NavLink, type Shell, type UnavailableNode } from '../api';
import { usePolling } from '../hooks/polling';
import { SessionForm } from '../components/SessionForm';
import { TelemetryStrip } from './TelemetryStrip';
import { accountChoice, inherit, signedIn, siteDefault } from './theme';

/** Each category's icon in the bar. */
const CATEGORY_ICONS: Record<string, IconName> = {
  Interact: 'agent', Models: 'model', Benchmark: 'trophy', Logs: 'log', System: 'server', Apps: 'app-switcher',
  Settings: 'settings', Docs: 'book', 'My account': 'user',
};
const RAIL_KEY = 'weightroom-sidebar'; // the old console's key, so the rail stays as it was left

/** The console's frame around every page: its categories, rail, menu and notices. */
export function ConsoleShell({ path, children }: { path: string; children: ReactNode }) {
  const shell = useQuery({ ...shellQuery(path), refetchInterval: 60_000 });
  const [menuOpen, setMenuOpen] = useState(false);
  const [railOpen, setRailOpen] = useState(() => {
    try { return localStorage.getItem(RAIL_KEY) !== 'closed'; } catch { return true; }
  });
  const theme = useTheme();
  const data = shell.data;

  useEffect(() => {
    if (!data) return;
    const page = data.links.flatMap((link) => [link, ...link.children]).find((link) => link.href === data.active);
    document.title = page ? `${page.label} · ${data.site_name}` : data.site_name;
    signedIn(data.person.identity);
    // Text size and motion follow the account (My account → Appearance).
    document.documentElement.dataset.textSize = data.preferences.text_size === 'large' ? 'large' : 'standard';
    document.documentElement.dataset.motion = data.preferences.motion === 'reduce' ? 'reduce' : 'system';
    // The account's theme in this browser, when it differs; an account that has chosen none follows the
    // site's default (Settings → General), which may change.
    const chosen = accountChoice(data.person.identity, data.theme_defaults.palette);
    const site = chosen ? null : siteDefault(data.theme_defaults);
    if (chosen && (chosen.theme !== theme.theme || chosen.mode !== theme.mode)) theme.set(chosen);
    else if (site && (site.theme !== theme.theme || site.mode !== theme.mode)) inherit(theme.set, site);
    // `theme` changes after set(); reading it here once per shell load is enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  // A theme saved in another tab reaches this one at once.
  const setTheme = useRef(theme.set);
  setTheme.current = theme.set;
  const who = data?.person.identity ?? '';
  useEffect(() => {
    if (!who) return;
    const follow = (event: StorageEvent) => {
      if (event.key !== `weightroom-theme-v2:${encodeURIComponent(who)}`) return;
      const chosen = accountChoice(who);
      if (chosen) setTheme.current(chosen);
    };
    window.addEventListener('storage', follow);
    return () => window.removeEventListener('storage', follow);
  }, [who]);

  const toggleRail = () => {
    setRailOpen((open) => {
      try { localStorage.setItem(RAIL_KEY, open ? 'closed' : 'open'); } catch { /* storage blocked */ }
      return !open;
    });
  };

  return (
    <div className="flex min-h-dvh flex-col bg-bg text-text">
      <a href="#page-content" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-surface-raised focus:p-2">Skip to content</a>
      <header className="sticky top-0 z-30 border-b border-border bg-surface">
        <nav aria-label="Categories" className="flex h-14 items-center gap-2 px-3">
          <a href="/status" className="flex min-w-0 items-center gap-2 font-semibold text-text" aria-label={`${data?.site_name ?? 'openWeightGym'} status`}>
            <img src="/static/favicon.svg" alt="" className="size-6 shrink-0" />
            <span className="truncate">{data?.site_name ?? 'openWeightGym'}</span>
          </a>
          <span className="md:hidden"><IconButton icon="menu" label="Menu" onClick={() => setMenuOpen(true)} /></span>
          <div className="hidden min-w-0 items-center gap-1 overflow-x-auto md:flex">
            {data?.categories.map((category) => (
              <a key={category.name} href={category.href} aria-current={data.section === category.name ? 'true' : undefined}
                className={cn('flex h-control items-center gap-2 whitespace-nowrap rounded-md px-3 text-sm transition-ui',
                  data.section === category.name ? 'bg-highlight-soft font-semibold text-text' : 'text-text-muted hover:bg-surface-sunken hover:text-text')}>
                <Icon name={CATEGORY_ICONS[category.name] ?? 'folder'} size={16} active={data.section === category.name} />{category.name}
              </a>
            ))}
          </div>
          <div className="grow" />
          {data && <AccountMenu shell={data} />}
        </nav>
        {data?.strip && <TelemetryStrip />}
      </header>
      {shell.error && <div className="p-4"><Alert tone="danger" title="The console could not load">{(shell.error as Error).message}</Alert></div>}
      <div className="flex grow">
        {data && data.links.length > 0 && (
          <>
            <aside aria-label="Section pages" className={cn('hidden shrink-0 border-r border-border bg-surface md:block', railOpen ? 'w-60' : 'w-0 overflow-hidden')}>
              {railOpen && <SectionRail title={data.section ?? ''} links={data.links} active={data.active} />}
            </aside>
            <span className="hidden self-end md:block"><IconButton icon={railOpen ? 'sidebar-close' : 'sidebar-open'} label="Toggle section pages" onClick={toggleRail} /></span>
          </>
        )}
        <main id="page-content" className="mx-auto w-full min-w-0 grow p-4 md:p-6">
          {data?.banner && <SiteBanner banner={data.banner} />}
          {data && data.unavailable_nodes.length > 0 && <NodeNotices nodes={data.unavailable_nodes} path={path} />}
          {data && data.storage_down.length > 0 && <StorageNotice folders={data.storage_down} />}
          <ConnectionNotice />
          {children}
        </main>
      </div>
      {data && (
        <Drawer open={menuOpen} onOpenChange={setMenuOpen} title="Navigation">
          <nav aria-label="All pages" className="flex flex-col gap-1">
            {data.categories.map((category) => <MobileCategory key={category.name} category={category} open={data.section === category.name} active={data.active} />)}
            {data.section !== 'My account' && <a className="rounded-md px-3 py-2 text-sm text-text hover:bg-surface-sunken" href="/account">My account</a>}
          </nav>
        </Drawer>
      )}
    </div>
  );
}

/** The open section's pages, with a heading before each group and the open page's sub-pages beneath it. */
export function SectionRail({ title, links, active }: { title: string; links: NavLink[]; active: string | null }) {
  return (
    <div className="p-2">
      <div className="px-3 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-text-faint">{title}</div>
      <nav aria-label={`${title} pages`} className="flex flex-col gap-0.5">
        {links.map((link) => (
          <div key={link.href}>
            {link.heading && <div className="px-3 pb-1 pt-3 text-xs font-semibold text-text-muted">{link.heading}</div>}
            <RailLink href={link.href} label={link.label} active={link.href === active} />
            {link.children.length > 0 && (
              <div className="ml-3 flex flex-col gap-0.5 border-l border-border pl-2">
                {link.children.map((child) => <RailLink key={child.href} href={child.href} label={child.label} active={child.href === active} />)}
              </div>
            )}
          </div>
        ))}
      </nav>
    </div>
  );
}

function RailLink({ href, label, active }: { href: string; label: string; active: boolean }) {
  return (
    <a href={href} aria-current={active ? 'page' : undefined}
      className={cn('flex min-h-control items-center rounded-md px-3 text-sm transition-ui', active ? 'bg-highlight-soft font-semibold text-text' : 'text-text-muted hover:bg-surface-sunken hover:text-text')}>
      {label}
    </a>
  );
}

function MobileCategory({ category, open, active }: { category: Category; open: boolean; active: string | null }) {
  return (
    <details open={open} className="rounded-md">
      <summary className="cursor-pointer px-3 py-2 text-sm font-semibold text-text">{category.name}</summary>
      <SectionRail title={category.name} links={category.links} active={active} />
    </details>
  );
}

/** The signed-in person's menu: My account, Notices with the unread count, Appearance, Back to jpk.sh (UI-008) and Sign out. */
function AccountMenu({ shell }: { shell: Shell }) {
  const { signOut } = useSession();
  const [appearance, setAppearance] = useState(false);
  const notices = useQuery({
    queryKey: ['notices'],
    queryFn: async () => {
      const answer = await fetch('/account/notices', { cache: 'no-store', credentials: 'same-origin' });
      if (answer.redirected || !answer.ok) throw new Error('Notices are temporarily unavailable.');
      return (await answer.json()) as { unread: number };
    },
    refetchInterval: usePolling(60_000),
    retry: false,
  });
  const unread = notices.data?.unread ?? 0;
  return (
    <>
      {unread > 0 && <a href="/account/privacy" aria-label={`Notices: ${unread} unread`}><Badge tone="info" icon="info">{unread > 49 ? '50+' : unread}</Badge></a>}
      <DropdownMenu align="end"
        trigger={<Button variant={shell.section === 'My account' ? 'primary' : 'secondary'} icon="user">{shell.person.name}</Button>}
        items={[
          { label: 'My account', icon: 'user', onSelect: () => location.assign('/account') },
          { label: unread ? `Notices (${unread > 49 ? '50+' : unread} unread)` : 'Notices', icon: 'info', onSelect: () => location.assign('/account/privacy') },
          { label: 'Appearance', icon: 'sun', onSelect: () => setAppearance(true) },
          { label: 'Back to jpk.sh', icon: 'home', onSelect: () => location.assign('https://jpk.sh'), separatorBefore: true },
          { label: 'Sign out', icon: 'sign-out', onSelect: () => void signOut(), separatorBefore: true },
        ]} />
      <Modal open={appearance} onOpenChange={setAppearance} title="Appearance" description="Theme, light or dark, and density, for this account in this browser.">
        <ThemePicker />
      </Modal>
    </>
  );
}

/** The site announcement, until its end time. */
export function SiteBanner({ banner }: { banner: NonNullable<Shell['banner']> }) {
  const [shown, setShown] = useState(() => banner.ends_at === null || banner.ends_at * 1000 > Date.now());
  useEffect(() => {
    if (banner.ends_at === null) return;
    const left = banner.ends_at * 1000 - Date.now();
    if (left <= 0) { setShown(false); return; }
    const timer = setTimeout(() => setShown(false), Math.min(left, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [banner.ends_at]);
  if (!shown) return null;
  return <div id="site-banner" className="mb-4 break-words"><Alert tone={banner.level} title={banner.text} /></div>;
}

/** One notice per node that is not answering, with its Wake button when the person may wake it. Pages never wake a node themselves. */
export function NodeNotices({ nodes, path }: { nodes: UnavailableNode[]; path: string }) {
  return (
    <div className="mb-4 flex flex-col gap-2">
      {nodes.map((node) => (
        <Alert key={node.name} tone="warning"
          title={`${node.name} is not answering${node.age !== null ? `; last seen ${Math.round(node.age / 60)} min ago` : '; no contact recorded'}.`}
          action={node.wake ? <WakeButton name={node.name} path={path} /> : undefined}>
          Its live controls are unavailable. Unpinned requests can use another node with verified matching weights.
        </Alert>
      ))}
    </div>
  );
}

/** Says which control node model storage folders (a NAS) cannot be reached, until they answer again. */
export function StorageNotice({ folders }: { folders: string[] }) {
  return (
    <div className="mb-4">
      <Alert tone="warning" title={`Model storage at ${folders.join(' and ')} cannot be reached.`}>
        Check that the NAS or drive is on and mounted on the control node. Everything else keeps working, and the files return by themselves when it is back.
      </Alert>
    </div>
  );
}

/** The existing Wake form (POST /telemetry/nodes/NAME/wake), sent with this session's safety token. */
function WakeButton({ name, path }: { name: string; path: string }) {
  return (
    <SessionForm action={`/telemetry/nodes/${encodeURIComponent(name)}/wake`} fields={{ return_to: path }}>
      {(ready) => <Button type="submit" variant="secondary" icon="wake" disabled={!ready}>Wake {name}</Button>}
    </SessionForm>
  );
}

/** "Connection lost — retrying" while the console's requests or streams are failing. */
function ConnectionNotice() {
  const [lost, setLost] = useState(false);
  useEffect(() => {
    const changed = (event: Event) => setLost(!(event as CustomEvent<{ okay: boolean }>).detail.okay);
    const offline = () => setLost(true);
    const online = () => setLost(false);
    document.addEventListener('suite:connection', changed);
    window.addEventListener('offline', offline);
    window.addEventListener('online', online);
    return () => {
      document.removeEventListener('suite:connection', changed);
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', online);
    };
  }, []);
  if (!lost) return null;
  return <div role="status" aria-live="polite" className="mb-4"><Alert tone="warning" title="Connection lost — retrying" /></div>;
}
