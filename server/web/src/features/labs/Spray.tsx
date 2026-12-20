import { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';

function useSpray() {
  const { user } = useAuth();
  const key = 'jf.spray.' + (user?.email ?? 'local');
  const read = () => localStorage.getItem(key) === 'on';
  const [enabled, setEnabled] = useState(read);
  useEffect(() => {
    const refresh = () => {
      setEnabled(read());
    };
    refresh();
    window.addEventListener('jf-labs', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('jf-labs', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, [key]);
  return {
    enabled,
    toggle: () => {
      if (enabled) localStorage.removeItem(key);
      else localStorage.setItem(key, 'on');
      window.dispatchEvent(new Event('jf-labs'));
    },
  };
}

function Launch({ nav = false }: { nav?: boolean }) {
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const finish = (failed: boolean) => {
      setWaiting(false);
      setError(failed);
    };
    const listen = (event: MessageEvent) => {
      if (
        event.origin === location.origin &&
        event.source === window &&
        event.data?.type === 'JF_SPRAY_OPENED'
      )
        finish(!event.data.ok);
    };
    window.addEventListener('message', listen);
    const timer = setTimeout(() => {
      finish(true);
    }, 3000);
    window.postMessage({ type: 'JF_OPEN_SPRAY' }, location.origin);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('message', listen);
    };
  }, [waiting]);
  return (
    <>
      <button
        type="button"
        className={nav ? 'nav-tab' : 'btn btn-primary'}
        disabled={waiting}
        onClick={() => {
          setWaiting(true);
        }}
      >
        {waiting ? 'Opening…' : nav ? 'Spray-n-Pray' : 'Open Spray-n-Pray ↗'}
      </button>
      {error && (
        <dialog
          open
          role="alertdialog"
          aria-label="Extension unavailable"
          style={{
            margin: 'auto',
            padding: '1.5rem',
            color: 'var(--text-primary)',
            background: 'var(--bg-card)',
            zIndex: 1000,
          }}
        >
          <p>Connect the latest JobFoundry extension to this dashboard, then reload this page.</p>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setError(false);
            }}
          >
            Close
          </button>
        </dialog>
      )}
    </>
  );
}

export function SprayNav() {
  return useSpray().enabled ? <Launch nav /> : null;
}

export function Labs() {
  const { enabled, toggle } = useSpray();
  return (
    <section
      className="settings-card"
      style={{ padding: '1.5rem', display: 'grid', gap: '1rem', justifyItems: 'start' }}
    >
      <h3>Spray-n-Pray · Experimental</h3>
      <p>
        Apply in batches on Foundit, Naukri, LinkedIn, Indeed India, IIMJobs and Hirist using the
        résumé already on each site. No scoring or tailoring. Your account could get blocked.
      </p>
      <label>
        <input type="checkbox" checked={enabled} onChange={toggle} /> Show Spray-n-Pray in this
        browser’s navigation
      </label>
      {enabled && (
        <>
          <Launch />
          <small>
            Opening the workspace won’t submit anything. Hiding this shortcut won’t stop a run. Use
            Stop in the workspace.
          </small>
        </>
      )}
    </section>
  );
}
