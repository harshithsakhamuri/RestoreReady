import { useEffect, useRef } from 'react';
import { Link, Route, Routes, useLocation, useParams } from 'react-router';
import Dashboard from './pages/Dashboard.jsx';
import DatabasePage from './pages/DatabasePage.jsx';
import ReportPage from './pages/ReportPage.jsx';
import { useTitle } from './useTitle.js';

// A new key for each ID, so nothing of one record is shown on the page of another.
function ById({ page: Page }) {
  const { id } = useParams();
  return <Page key={id} />;
}

function NotFound() {
  useTitle('Page not found');
  return (
    <>
      <h1>There is no page at this address</h1>
      <Link to="/">All databases</Link>
    </>
  );
}

// After following a link, the keyboard and screen readers start at the new page.
function useFocusOnNavigation() {
  const ref = useRef(null);
  const { pathname } = useLocation();
  const shown = useRef(pathname);

  useEffect(() => {
    if (shown.current === pathname) return;
    shown.current = pathname;
    ref.current.focus();
  }, [pathname]);

  return ref;
}

export default function App() {
  const main = useFocusOnNavigation();
  return (
    <>
      <header>
        <Link to="/">RestoreReady</Link>
      </header>
      <main ref={main} tabIndex={-1}>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/databases/:id" element={<ById page={DatabasePage} />} />
          <Route path="/reports/:id" element={<ById page={ReportPage} />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </main>
    </>
  );
}
