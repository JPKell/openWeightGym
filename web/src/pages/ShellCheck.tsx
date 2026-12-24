import { Card, PageHeader } from '@jpkell/ui';

/** Wave 0's only React page: the shell with nothing moved into it yet, to check it on the live console. */
export function ShellCheck() {
  return (
    <>
      <PageHeader title="Console shell" description="The React console's frame, before any page has moved into it." />
      <Card>
        <p className="text-sm text-text-muted">
          The categories, section pages, account menu, notices and telemetry above are the React console's.
          Pages move here one at a time; until a page has moved, its link opens the page you know.
        </p>
      </Card>
    </>
  );
}
