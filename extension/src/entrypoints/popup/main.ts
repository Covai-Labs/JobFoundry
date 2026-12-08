import { getConfig, setConfig } from '../../shared/config.ts';
import type { Config } from '../../shared/config.ts';
import { sendMessage } from '../../shared/messaging.ts';
import { getScanState, watchScanState } from '../../shared/scan-state.ts';
import type { ScanState } from '../../shared/scan-state.ts';

export const DOM = {
  connBadge: '#popup-conn-badge',
  unpairedBox: '#unpaired-box',
  pairedBox: '#paired-box',
  userEmail: '#user-email',
  scrapersCount: '#active-scrapers-count',
  autoConnect: '#auto-connect',
  captureTab: '#capture-tab',
  discoverNow: '#discover-now',
  discoverMenuToggle: '#discover-menu-toggle',
  discoverMenu: '#discover-menu',
  searchBoardsNow: '#search-boards-now',
  scanNow: '#scan-now',
  passiveMode: '#passive-mode',
  activeMode: '#active-mode',
  status: '#status',
  openOptions: '#open-options',
  openExtOptions: '#open-ext-options',
  openSidebar: '#open-sidebar',
  closeSidebarBtn: '#close-sidebar-btn',
  openDashboard: '#open-dashboard',
  openDashboardSync: '#open-dashboard-sync',
  reconnectBtn: '#reconnect-btn',
};

function $<T extends HTMLElement>(doc: Document, selector: string): T {
  return doc.querySelector(selector) as T;
}

/** Base URL for opening dashboard UI routes (settings, dashboard). Prefers
 *  the connected tab's origin; API traffic always uses config.serverUrl. */
export function uiBase(config: Config): string {
  return (config.dashboardUrl || config.serverUrl || 'http://localhost:8080').replace(/\/+$/, '');
}

export async function hydrate({
  doc = document,
  getConfig: gc = getConfig,
}: {
  doc?: Document;
  getConfig?: () => Promise<Config>;
} = {}) {
  const config = await gc();

  const isConnected = Boolean(config.serverUrl && config.apiKey);
  const connBadge = $<HTMLElement>(doc, DOM.connBadge);
  const unpairedBox = $<HTMLElement>(doc, DOM.unpairedBox);
  const pairedBox = $<HTMLElement>(doc, DOM.pairedBox);
  const scrapersCount = $<HTMLElement>(doc, DOM.scrapersCount);
  const passiveMode = $<HTMLInputElement>(doc, DOM.passiveMode);
  const activeMode = $<HTMLInputElement>(doc, DOM.activeMode);
  const userEmailEl = $<HTMLElement>(doc, DOM.userEmail);

  if (connBadge) {
    if (isConnected) {
      connBadge.className = 'badge badge-connected';
      connBadge.textContent = '🟢 Connected';
    } else {
      connBadge.className = 'badge badge-disconnected';
      connBadge.textContent = '🔴 Disconnected';
    }
  }

  if (unpairedBox) unpairedBox.style.display = isConnected ? 'none' : 'flex';
  if (pairedBox) pairedBox.style.display = isConnected ? 'block' : 'none';

  if (userEmailEl && config.userEmail) {
    userEmailEl.textContent = config.userEmail;
  }

  if (scrapersCount) {
    const activePortals = Object.values(config.portals || {}).filter(Boolean).length;
    const trackedCo = (config.trackedCompanies || []).filter((c) => c.enabled !== false).length;
    scrapersCount.textContent = `${activePortals + trackedCo} scrapers active`;
  }

  if (passiveMode) passiveMode.checked = Boolean(config.passiveMode);
  if (activeMode) activeMode.checked = Boolean(config.activeMode);

  // Detect if running inside sidepanel (e.g. sidepanel.html or embedded sidebar)
  const isSidepanel =
    typeof window !== 'undefined' &&
    (window.location?.pathname?.includes('sidepanel') ||
      doc.title?.toLowerCase().includes('sidebar') ||
      doc.body?.classList?.contains('sidepanel'));

  const mainEl = doc.querySelector('main.popup');
  if (isSidepanel && mainEl) {
    mainEl.classList.add('sidepanel');
  }

  // Restore persistent scan / search state if active or recent
  try {
    const scanState = await getScanState();
    applyScanStateToUI(doc, scanState);
  } catch {
    // ignore storage read failure
  }

  return config;
}

export function applyScanStateToUI(doc: Document, state: ScanState) {
  const status = $<HTMLElement>(doc, DOM.status);
  const discoverBtn = $<HTMLButtonElement>(doc, DOM.discoverNow);
  const discoverToggle = $<HTMLButtonElement>(doc, DOM.discoverMenuToggle);
  const searchBtn = $<HTMLButtonElement>(doc, DOM.searchBoardsNow);
  const scanBtn = $<HTMLButtonElement>(doc, DOM.scanNow);
  const captureBtn = $<HTMLButtonElement>(doc, DOM.captureTab);

  if (state.inProgress) {
    if (discoverBtn) {
      discoverBtn.disabled = true;
      if (state.type === 'discover') {
        discoverBtn.textContent = '⏳ Finding Jobs...';
      } else if (state.type === 'search') {
        discoverBtn.textContent = '⏳ Searching Boards...';
      } else if (state.type === 'scan') {
        discoverBtn.textContent = '⏳ Scanning Portals...';
      }
    }
    if (discoverToggle) discoverToggle.disabled = true;
    if (searchBtn) {
      searchBtn.disabled = true;
      if (state.type === 'search') {
        searchBtn.textContent = '⏳ Searching Boards...';
      }
    }
    if (scanBtn) {
      scanBtn.disabled = true;
      if (state.type === 'scan') {
        scanBtn.textContent = '⏳ Scanning Portals...';
      }
    }
    if (captureBtn) captureBtn.disabled = true;
    if (status) {
      status.textContent = state.statusMessage || 'Processing...';
      status.style.color = 'var(--accent, #6366f1)';
    }
  } else {
    if (discoverBtn) {
      discoverBtn.disabled = false;
      discoverBtn.textContent = '🔍 Find Jobs Now';
    }
    if (discoverToggle) discoverToggle.disabled = false;
    if (searchBtn) {
      searchBtn.disabled = false;
      searchBtn.textContent = '🔍 Search Boards Only';
    }
    if (scanBtn) {
      scanBtn.disabled = false;
      scanBtn.textContent = '🚀 Scan Portals Only';
    }
    if (captureBtn) captureBtn.disabled = false;
    if (status && state.statusMessage && state.statusMessage !== 'Ready') {
      status.textContent = state.statusMessage;
      if (state.errors?.length && !state.newIngested) {
        status.style.color = 'var(--red, var(--red, #ef4444))';
      } else if (state.newIngested && state.newIngested > 0) {
        status.style.color = 'var(--green, var(--green, #10b981))';
      } else {
        status.style.color = '';
      }
    }
  }
}

export async function autoConnect({
  doc = document,
  sendMessage: send = sendMessage,
}: {
  doc?: Document;
  sendMessage?: (type: 'popup:autoConnect', payload?: any) => Promise<any>;
} = {}) {
  const status = $<HTMLElement>(doc, DOM.status);
  if (status) {
    status.textContent = 'Verifying JobFoundry dashboard tab...';
    status.style.color = '';
  }
  try {
    const response = await send('popup:autoConnect', undefined);
    if (response?.ok) {
      await hydrate({ doc });
      const userLabel = response.email || 'Logged In User';
      const userEmailEl = $<HTMLElement>(doc, DOM.userEmail);
      if (userEmailEl) userEmailEl.textContent = userLabel;
      if (status) {
        status.textContent = `✅ Connected as ${userLabel}!`;
        status.style.color = 'var(--green, #10b981)';
      }
    } else {
      if (status) {
        status.textContent = response?.error || 'Auto-connect failed.';
        status.style.color = 'var(--red, #ef4444)';
      }
    }
    return response;
  } catch (err: any) {
    if (status) {
      status.textContent = `Auto-connect error: ${err?.message ?? err}`;
      status.style.color = 'var(--red, #ef4444)';
    }
    return { ok: false, error: err?.message ?? String(err) };
  }
}

export async function captureCurrentTab({
  doc = document,
  sendMessage: send = sendMessage,
}: {
  doc?: Document;
  sendMessage?: (type: 'popup:captureActiveTab', payload?: any) => Promise<any>;
} = {}) {
  const status = $<HTMLElement>(doc, DOM.status);
  if (status) {
    status.textContent = 'Capturing current page...';
    status.style.color = '';
  }
  try {
    const api = (globalThis as any).browser ?? (globalThis as any).chrome;
    let tabId: number | undefined;
    try {
      const tabs = await api?.tabs?.query?.({ active: true, currentWindow: true });
      tabId = tabs?.[0]?.id;
    } catch {}
    const response = await send(
      'popup:captureActiveTab',
      typeof tabId === 'number' ? { tabId } : undefined
    );
    if (response?.ok) {
      const job = response.job;
      const label = job?.title
        ? `"${job.title}" (${job.company || 'Company'})`
        : `${response.count ?? 1} job(s)`;
      if (status) {
        status.textContent = `✓ Ingested: ${label}!`;
        status.style.color = 'var(--green, #10b981)';
      }
    } else {
      if (status) {
        status.textContent = `Capture failed: ${response?.error ?? 'No job detected'}`;
        status.style.color = 'var(--red, #ef4444)';
      }
    }
    return response;
  } catch (err: any) {
    if (status) {
      status.textContent = `Capture error: ${err?.message ?? err}`;
      status.style.color = 'var(--red, #ef4444)';
    }
    return { ok: false, error: err?.message ?? String(err) };
  }
}

export async function scanNow({
  doc = document,
  sendMessage: send = sendMessage,
}: {
  doc?: Document;
  sendMessage?: (type: 'popup:scanNow', payload?: any) => Promise<any>;
} = {}) {
  const status = $<HTMLElement>(doc, DOM.status);
  const scanBtn = $<HTMLButtonElement>(doc, DOM.scanNow);
  if (status) {
    status.textContent = 'Scanning portals & filtering...';
    status.style.color = '';
  }
  if (scanBtn) {
    scanBtn.disabled = true;
    scanBtn.textContent = '⏳ Scanning Portals...';
  }
  try {
    const response = await send('popup:scanNow', undefined);
    if (response?.ok) {
      if (status) {
        status.textContent = `✓ Scan complete: ${response.scanned ?? 0} job(s) matched keywords and queued`;
        status.style.color = 'var(--green, #10b981)';
      }
    } else if (response && !response.ok) {
      if (status) {
        status.textContent = `Scan failed: ${response.error ?? 'unknown error'}`;
        status.style.color = 'var(--red, #ef4444)';
      }
    } else {
      if (status) status.textContent = 'Scan triggered';
    }
    return response;
  } catch (err: any) {
    if (status) {
      status.textContent = `Scan error: ${err?.message ?? err}`;
      status.style.color = 'var(--red, #ef4444)';
    }
    return { ok: false, error: err?.message ?? String(err) };
  } finally {
    if (scanBtn) {
      scanBtn.disabled = false;
      scanBtn.textContent = '🚀 Scan Portals Only';
    }
  }
}

export async function discoverNow({
  doc = document,
  sendMessage: send = sendMessage,
}: {
  doc?: Document;
  sendMessage?: (type: 'popup:discoverNow', payload?: any) => Promise<any>;
} = {}) {
  const status = $<HTMLElement>(doc, DOM.status);
  const discoverBtn = $<HTMLButtonElement>(doc, DOM.discoverNow);
  const discoverToggle = $<HTMLButtonElement>(doc, DOM.discoverMenuToggle);
  if (status) {
    status.textContent = 'Finding jobs across job boards & portals...';
    status.style.color = '';
  }
  if (discoverBtn) {
    discoverBtn.disabled = true;
    discoverBtn.textContent = '⏳ Finding Jobs...';
  }
  if (discoverToggle) {
    discoverToggle.disabled = true;
  }
  try {
    const response = await send('popup:discoverNow', undefined);
    if (response?.ok) {
      if (status) {
        status.textContent = `✓ Found ${response.newIngested ?? 0} new job(s) (${response.boardIngested ?? 0} boards, ${response.portalIngested ?? 0} portals)`;
        status.style.color = 'var(--green, #10b981)';
      }
    } else if (response && !response.ok) {
      if (status) {
        status.textContent = `Find jobs failed: ${response.error || response.errors?.[0] || 'No jobs found'}`;
        status.style.color = 'var(--red, #ef4444)';
      }
    }
    return response;
  } catch (err: any) {
    if (status) {
      status.textContent = `Find jobs error: ${err?.message ?? err}`;
      status.style.color = 'var(--red, #ef4444)';
    }
    return { ok: false, error: err?.message ?? String(err) };
  } finally {
    if (discoverBtn) {
      discoverBtn.disabled = false;
      discoverBtn.textContent = '🔍 Find Jobs Now';
    }
    if (discoverToggle) {
      discoverToggle.disabled = false;
    }
  }
}

export async function searchBoardsNow({
  doc = document,
  sendMessage: send = sendMessage,
}: {
  doc?: Document;
  sendMessage?: (type: 'popup:searchBoardsNow', payload?: any) => Promise<any>;
} = {}) {
  const status = $<HTMLElement>(doc, DOM.status);
  const searchBtn = $<HTMLButtonElement>(doc, DOM.searchBoardsNow);

  // Check if keywords are configured before launching search
  try {
    let config = await getConfig();
    if (config?.serverUrl && config?.apiKey) {
      await syncConfigFromServer(config.serverUrl, config.apiKey).catch(() => {});
      config = await getConfig();
    }
    const positiveTerms = config?.titleFilter?.positive || [];
    if (!positiveTerms || positiveTerms.length === 0) {
      if (status) {
        status.innerHTML = `⚠️ No target keywords configured.<br/><a href="#" id="link-setup-keywords" style="color: var(--accent); text-decoration: underline; font-weight: 600;">Open Settings to add role titles</a>`;
        status.style.color = 'var(--amber, #f59e0b)';
        doc.getElementById('link-setup-keywords')?.addEventListener('click', (e) => {
          e.preventDefault();
          const url = `${uiBase(config)}/settings?tab=scrapers`;
          const api = (globalThis as any).browser ?? (globalThis as any).chrome;
          if (api?.tabs?.create) api.tabs.create({ url });
          else window.open(url, '_blank');
        });
      }
      return { ok: false, error: 'No target role keywords configured' };
    }
  } catch {
    // proceed if config check fails
  }

  if (status) {
    status.textContent = 'Searching enabled job boards...';
    status.style.color = '';
  }
  if (searchBtn) {
    searchBtn.disabled = true;
    searchBtn.textContent = '⏳ Searching Boards...';
  }
  try {
    const response = await send('popup:searchBoardsNow', undefined);
    if (response?.ok) {
      if (status) {
        status.textContent = `✓ Search complete: ${response.newIngested ?? 0} new job(s) ingested (${response.totalFound ?? 0} found)`;
        status.style.color = 'var(--green, #10b981)';
      }
    } else if (response && !response.ok) {
      if (status) {
        status.textContent = `Search failed: ${response.error || response.errors?.[0] || 'No jobs found'}`;
        status.style.color = 'var(--red, #ef4444)';
      }
    }
    return response;
  } catch (err: any) {
    if (status) {
      status.textContent = `Search error: ${err?.message ?? err}`;
      status.style.color = 'var(--red, #ef4444)';
    }
    return { ok: false, error: err?.message ?? String(err) };
  } finally {
    if (searchBtn) {
      searchBtn.disabled = false;
      searchBtn.textContent = '🔍 Search Boards Only';
    }
  }
}

export async function verifyConnection({
  doc = document,
  config,
  fetchImpl = globalThis.fetch,
}: {
  doc?: Document;
  config: Config;
  fetchImpl?: typeof fetch;
}) {
  const connBadge = $<HTMLElement>(doc, DOM.connBadge);
  const status = $<HTMLElement>(doc, DOM.status);
  const userEmailEl = $<HTMLElement>(doc, DOM.userEmail);

  if (!config.serverUrl || !config.apiKey) {
    if (connBadge) {
      connBadge.className = 'badge badge-disconnected';
      connBadge.textContent = '🔴 Disconnected';
    }
    return { ok: false, error: 'Extension not configured' };
  }

  const cleanUrl = config.serverUrl.replace(/\/+$/, '');
  const authUrl = `${cleanUrl}/api/v1/auth/me`;

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeout = controller ? setTimeout(() => controller.abort(), 4000) : null;
  try {
    const res = await fetchImpl(authUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        Accept: 'application/json',
      },
      signal: controller?.signal,
    });

    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (connBadge) {
        connBadge.className = 'badge badge-connected';
        connBadge.textContent = '🟢 Connected';
      }
      if (data?.user?.email) {
        if (userEmailEl) userEmailEl.textContent = data.user.email;
        if (data.user.email !== config.userEmail) {
          setConfig({ userEmail: data.user.email }).catch(() => {});
        }
      }
      return { ok: true, user: data?.user };
    }

    if (res.status === 401 || res.status === 403) {
      if (connBadge) {
        connBadge.className = 'badge badge-disconnected';
        connBadge.textContent = '🔴 Invalid API Key';
      }
      if (status) {
        status.textContent = 'Stored API Key is invalid or expired. Reconnect or update Options.';
        status.style.color = 'var(--red, #ef4444)';
      }
      return { ok: false, error: 'Invalid API Key' };
    }

    if (connBadge) {
      connBadge.className = 'badge badge-disconnected';
      connBadge.textContent = `🔴 HTTP ${res.status}`;
    }
    return { ok: false, error: `HTTP ${res.status}` };
  } catch (err: any) {
    if (connBadge) {
      connBadge.className = 'badge badge-disconnected';
      connBadge.textContent = '🔴 Server Offline';
    }
    return { ok: false, error: err?.message || 'Server offline' };
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export function init(opts: { doc?: Document; [key: string]: any } = {}) {
  const { doc = document } = opts;
  const hydrated = hydrate(opts)
    .then((config) => {
      if (config?.serverUrl && config?.apiKey) {
        verifyConnection({ doc, config, fetchImpl: opts.fetchImpl }).catch(() => {});
      }
      return config;
    })
    .catch((err) => {
      const status = $<HTMLElement>(doc, DOM.status);
      if (status) status.textContent = `Error loading config: ${err.message}`;
    });

  $<HTMLButtonElement>(doc, DOM.autoConnect)?.addEventListener('click', () => {
    autoConnect(opts).catch(() => {});
  });

  $<HTMLButtonElement>(doc, DOM.reconnectBtn)?.addEventListener('click', async () => {
    const status = $<HTMLElement>(doc, DOM.status);
    if (status) {
      status.textContent = 'Reconnecting...';
      status.style.color = '';
    }
    const autoRes = await autoConnect(opts).catch(() => null);
    if (autoRes?.ok) return;

    // If autoConnect didn't find an open dashboard tab, test existing server credentials
    const currentConfig = await getConfig();
    if (currentConfig.serverUrl && currentConfig.apiKey) {
      const verifyRes = await verifyConnection({
        doc,
        config: currentConfig,
        fetchImpl: opts.fetchImpl,
      });
      if (verifyRes.ok) {
        if (status) {
          status.textContent = `✅ Connection verified with ${currentConfig.serverUrl}!`;
          status.style.color = 'var(--green, #10b981)';
        }
      } else {
        if (status) {
          status.textContent = autoRes?.error || verifyRes.error || 'Connection failed';
          status.style.color = 'var(--red, #ef4444)';
        }
      }
    }
  });

  $<HTMLButtonElement>(doc, DOM.captureTab)?.addEventListener('click', () => {
    captureCurrentTab(opts).catch(() => {});
  });

  const discoverMenu = $<HTMLElement>(doc, DOM.discoverMenu);
  const discoverToggle = $<HTMLButtonElement>(doc, DOM.discoverMenuToggle);
  const getMenuItems = () =>
    discoverMenu
      ? (Array.from(
          discoverMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
        ) as HTMLButtonElement[])
      : [];

  const closeDiscoverMenu = (restoreFocus = false) => {
    if (discoverMenu) discoverMenu.hidden = true;
    discoverToggle?.setAttribute('aria-expanded', 'false');
    if (restoreFocus) discoverToggle?.focus();
  };

  $<HTMLButtonElement>(doc, DOM.discoverNow)?.addEventListener('click', () => {
    closeDiscoverMenu();
    discoverNow(opts).catch(() => {});
  });

  discoverToggle?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!discoverMenu) return;
    const willOpen = discoverMenu.hidden;
    discoverMenu.hidden = !willOpen;
    discoverToggle.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    if (willOpen && (e as MouseEvent).detail === 0) {
      getMenuItems()[0]?.focus();
    }
  });

  discoverToggle?.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && discoverMenu) {
      e.preventDefault();
      discoverMenu.hidden = false;
      discoverToggle.setAttribute('aria-expanded', 'true');
      getMenuItems()[0]?.focus();
    } else if (e.key === 'Escape' && discoverMenu && !discoverMenu.hidden) {
      e.preventDefault();
      closeDiscoverMenu(true);
    }
  });

  discoverMenu?.addEventListener('keydown', (e) => {
    const items = getMenuItems();
    if (e.key === 'Escape') {
      e.preventDefault();
      closeDiscoverMenu(true);
      return;
    }
    if (items.length === 0) return;
    const currentIndex = items.indexOf(doc.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(currentIndex + 1) % items.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(currentIndex - 1 + items.length) % items.length]?.focus();
    }
  });

  doc.addEventListener('click', (e) => {
    const target = e.target as Node | null;
    if (
      discoverMenu &&
      !discoverMenu.hidden &&
      target &&
      !discoverMenu.contains(target) &&
      target !== discoverToggle
    ) {
      closeDiscoverMenu();
    }
  });

  $<HTMLButtonElement>(doc, DOM.scanNow)?.addEventListener('click', () => {
    closeDiscoverMenu();
    scanNow(opts).catch(() => {});
  });

  $<HTMLButtonElement>(doc, DOM.searchBoardsNow)?.addEventListener('click', () => {
    closeDiscoverMenu();
    searchBoardsNow(opts).catch(() => {});
  });

  $<HTMLInputElement>(doc, DOM.passiveMode)?.addEventListener('change', (e: any) => {
    setConfig({ passiveMode: e.target.checked }).catch(() => {});
  });

  $<HTMLInputElement>(doc, DOM.activeMode)?.addEventListener('change', (e: any) => {
    setConfig({ activeMode: e.target.checked }).catch(() => {});
  });

  $<HTMLButtonElement>(doc, DOM.openOptions)?.addEventListener('click', async () => {
    const config = await getConfig();
    const api = (globalThis as any).browser ?? (globalThis as any).chrome;
    const openLocalOptions = () => {
      if (api?.runtime?.openOptionsPage) {
        api.runtime.openOptionsPage();
      } else if (api?.tabs?.create) {
        api.tabs.create({ url: 'options.html' });
      } else {
        window.open('options.html', '_blank');
      }
    };

    if (!config.serverUrl || !config.apiKey) {
      openLocalOptions();
      return;
    }
    try {
      const url = `${uiBase(config)}/settings?tab=scrapers`;
      new URL(url);
      if (api?.tabs?.create) {
        api.tabs.create({ url });
      } else {
        window.open(url, '_blank');
      }
    } catch {
      openLocalOptions();
    }
  });

  $<HTMLButtonElement>(doc, DOM.openExtOptions)?.addEventListener('click', async () => {
    // Always opens the *extension's own* options (server URL, API key,
    // boards) — unlike Filters & Scrapers, which opens the web dashboard.
    const api = (globalThis as any).browser ?? (globalThis as any).chrome;
    const openFallback = () => {
      if (api?.tabs?.create && api?.runtime?.getURL) {
        api.tabs.create({ url: api.runtime.getURL('options.html') });
      } else if (api?.tabs?.create) {
        api.tabs.create({ url: 'options.html' });
      } else {
        window.open('options.html', '_blank');
      }
    };

    if (api?.runtime?.openOptionsPage) {
      try {
        await api.runtime.openOptionsPage();
        return;
      } catch {
        // Fall through to the manual fallback sequence below.
      }
    }

    openFallback();
  });

  $<HTMLButtonElement>(doc, DOM.closeSidebarBtn)?.addEventListener('click', () => {
    try {
      window.close();
    } catch {
      // ignore
    }
  });

  $<HTMLButtonElement>(doc, DOM.openSidebar)?.addEventListener('click', async () => {
    const api = (globalThis as any).browser ?? (globalThis as any).chrome;
    try {
      // 1. Try closing sidepanel if open by broadcasting to sidepanel instances
      let wasClosed = false;
      try {
        const pingRes = await api?.runtime?.sendMessage?.({ type: 'sidepanel:close' });
        if (pingRes?.closed) {
          wasClosed = true;
        }
      } catch {
        // No listener active or sidepanel was not open
      }

      if (wasClosed) return;

      // 2. Otherwise open sidepanel
      if (api?.sidePanel?.open) {
        const tabs = await api.tabs?.query({ active: true, currentWindow: true });
        const tabId = tabs?.[0]?.id;
        const windowId = tabs?.[0]?.windowId;
        if (windowId !== undefined) {
          await api.sidePanel.open({ windowId, tabId });
        }
      } else if (api?.sidebarAction?.open) {
        await api.sidebarAction.open();
      }
    } catch {
      // ignore if sidepanel opening without gesture fails
    }
  });

  $<HTMLButtonElement>(doc, DOM.openDashboard)?.addEventListener('click', async () => {
    const config = await getConfig();
    const url = uiBase(config);
    const api = (globalThis as any).browser ?? (globalThis as any).chrome;
    if (api?.tabs?.create) {
      api.tabs.create({ url });
    } else {
      window.open(url, '_blank');
    }
  });

  $<HTMLButtonElement>(doc, DOM.openDashboardSync)?.addEventListener('click', async () => {
    const config = await getConfig();
    const url = `${uiBase(config)}/settings?tab=sync`;
    const api = (globalThis as any).browser ?? (globalThis as any).chrome;
    if (api?.tabs?.create) {
      api.tabs.create({ url });
    } else {
      window.open(url, '_blank');
    }
  });

  // If this window is a sidepanel, listen for toggle close messages from popup
  const api = (globalThis as any).browser ?? (globalThis as any).chrome;
  if (api?.runtime?.onMessage?.addListener) {
    try {
      api.runtime.onMessage.addListener((msg: any, _sender: any, sendResponse: any) => {
        if (msg?.type === 'sidepanel:close') {
          try {
            sendResponse?.({ closed: true });
            window.close();
          } catch {
            // ignore
          }
          return true;
        }
      });
    } catch {
      // ignore
    }
  }

  // Watch for scan state updates while popup/sidepanel remains open
  try {
    watchScanState((state) => applyScanStateToUI(doc, state));
  } catch {
    // ignore
  }

  return hydrated;
}

const inNode = typeof process !== 'undefined' && process.versions?.node;
if (typeof document !== 'undefined' && !inNode) {
  document.addEventListener('DOMContentLoaded', () => init());
}
