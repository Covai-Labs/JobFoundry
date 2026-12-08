import React, { useState, useRef, useEffect } from 'react';
import { Search, Compass, ChevronDown } from 'lucide-react';
import type { ExtensionScanState } from './useExtensionBridge';

interface DiscoverSplitButtonProps {
  onDiscoverJobs: () => void;
  onSearchBoards?: () => void;
  onScanPortals?: () => void;
  scanState?: ExtensionScanState | null;
  isScanning?: boolean;
  variant?: 'primary' | 'secondary';
}

export const DiscoverSplitButton: React.FC<DiscoverSplitButtonProps> = ({
  onDiscoverJobs,
  onSearchBoards,
  onScanPortals,
  scanState,
  isScanning,
  variant = 'secondary',
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const busy = Boolean(isScanning ?? scanState?.inProgress);

  useEffect(() => {
    if (!menuOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
    };
  }, [menuOpen]);

  const primaryLabel = busy
    ? scanState?.type === 'search'
      ? 'Searching Boards...'
      : scanState?.type === 'scan'
        ? 'Scanning Portals...'
        : 'Finding Jobs...'
    : 'Find Jobs Now';

  const btnClass = variant === 'primary' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm';

  return (
    <div
      ref={containerRef}
      className="feed-discovery-actions"
      style={{ position: 'relative', display: 'inline-flex', alignItems: 'stretch' }}
    >
      <button
        type="button"
        onClick={() => {
          setMenuOpen(false);
          onDiscoverJobs();
        }}
        disabled={busy}
        className={btnClass}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '0.35rem',
          whiteSpace: 'nowrap',
          borderTopRightRadius: onSearchBoards || onScanPortals ? 0 : undefined,
          borderBottomRightRadius: onSearchBoards || onScanPortals ? 0 : undefined,
        }}
        title="Search job boards and scan portal feeds in parallel"
      >
        <Search size={13} />
        <span>{primaryLabel}</span>
      </button>

      {(onSearchBoards || onScanPortals) && (
        <button
          type="button"
          onClick={() => {
            setMenuOpen((prev) => !prev);
          }}
          disabled={busy}
          className={btnClass}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          title="Run only job boards or only portals"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            paddingLeft: '0.4rem',
            paddingRight: '0.4rem',
            borderTopLeftRadius: 0,
            borderBottomLeftRadius: 0,
            borderLeft:
              variant === 'primary'
                ? '1px solid var(--border-subtle)'
                : '1px solid var(--border-subtle)',
          }}
        >
          <ChevronDown size={13} />
        </button>
      )}

      {menuOpen && !busy && (
        <div
          role="menu"
          style={{
            position: 'absolute',
            top: 'calc(100% + 4px)',
            right: 0,
            minWidth: '185px',
            zIndex: 40,
            background: 'var(--bg-card)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius-md)',
            padding: '0.25rem',
            boxShadow: '0 8px 24px color-mix(in srgb, var(--text-primary) 14%, transparent)',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.15rem',
          }}
        >
          {onSearchBoards && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                onSearchBoards();
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.45rem',
                width: '100%',
                textAlign: 'left',
                padding: '0.45rem 0.6rem',
                border: 'none',
                borderRadius: 'var(--radius-sm, 6px)',
                background: 'transparent',
                color: 'var(--text-primary)',
                fontSize: '0.8rem',
                fontWeight: 500,
                cursor: 'pointer',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = 'var(--btn-secondary-hover-bg)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = 'transparent';
              }}
            >
              <Search size={13} style={{ color: 'var(--accent-primary)' }} />
              <span>Search Boards Only</span>
            </button>
          )}
          {onScanPortals && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                onScanPortals();
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.45rem',
                width: '100%',
                textAlign: 'left',
                padding: '0.45rem 0.6rem',
                border: 'none',
                borderRadius: 'var(--radius-sm, 6px)',
                background: 'transparent',
                color: 'var(--text-primary)',
                fontSize: '0.8rem',
                fontWeight: 500,
                cursor: 'pointer',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = 'var(--btn-secondary-hover-bg)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = 'transparent';
              }}
            >
              <Compass size={13} style={{ color: 'var(--accent-primary)' }} />
              <span>Scan Portals Only</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};
