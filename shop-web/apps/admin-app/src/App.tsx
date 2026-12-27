// The admin app's shell: the header (AppHeader: back to the board, New ticket, Bill history, the menu) and the page for
// location.pathname. /bills, /jobs, /tax-report, /estimates, /settings, /people, /audit, /passkey, /bills/<no>/print and /estimates/<id>/print are served by the shop server to a signed-in admin only.
// The print pages are bare (no header): they are what goes to the printer. So is /passkey (an admin's passkeys,
// and the first sign-in's enrolment). ConfirmPasskey is on every page.
import { AppHeader } from './AppHeader';
import { AuditLog } from './audit/AuditLog';
import { BillHistory } from './bills/BillHistory';
import { Estimates } from './estimates/Estimates';
import { JobMapping } from './jobs/JobMapping';
import { useDocumentTitle } from './lib/useDocumentTitle';
import { usePathname } from './lib/useQueryState';
import { People } from './people/People';
import { BillPrint, EstimatePrint } from './print/BillPrint';
import { TaxReport } from './reports/TaxReport';
import { ShopSettings } from './settings/ShopSettings';
import { ConfirmPasskey } from './signin/ConfirmPasskey';
import { EnrolPasskey } from './signin/EnrolPasskey';

const PAGES = [
  { path: '/bills', title: 'Bill history', Page: BillHistory },
  { path: '/estimates', title: 'Saved estimates', Page: Estimates },
  { path: '/jobs', title: 'Job mapping', Page: JobMapping },
  { path: '/tax-report', title: 'Monthly Tax Gross Income', Page: TaxReport },
  { path: '/settings', title: 'Shop settings', Page: ShopSettings },
  { path: '/people', title: 'People', Page: People },
  { path: '/audit', title: 'Audit log', Page: AuditLog },
] as const;

function NotFound() {
  return (
    <p>
      There is no such page here. <a href="/bills">Go to Bill history</a>.
    </p>
  );
}

function Shell({ path }: { path: string }) {
  const page = PAGES.find((p) => p.path === path);
  const title = page?.title ?? 'Page not found';
  useDocumentTitle(title);
  const Page = page?.Page ?? NotFound;

  return (
    <>
      <AppHeader path={path} />
      <main>
        <h1>{title}</h1>
        <Page />
      </main>
    </>
  );
}

const PRINT = /^\/bills\/(\d{1,7})\/print$/;
const PRINT_ESTIMATE = /^\/estimates\/(\d{1,9})\/print$/;

function Page({ path }: { path: string }) {
  if (path === '/passkey') return <EnrolPasskey />; // bare: before enrolment it is the only page they can reach
  const estimate = PRINT_ESTIMATE.exec(path);
  if (estimate) return <EstimatePrint id={estimate[1]} />;
  const print = PRINT.exec(path);
  return print ? <BillPrint no={print[1]} /> : <Shell path={path} />;
}

/** The page, and the passkey confirmation any page's sensitive action may ask for. */
export function App() {
  const path = usePathname();
  return (
    <>
      <Page path={path} />
      <ConfirmPasskey />
    </>
  );
}
