import { useEffect, useState, useRef } from 'react';
import { NavLink, Link, useLocation, useNavigate } from 'react-router-dom';
import { SprayNav } from '../features/labs/Spray';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { getModKey } from '../lib/platform';
import {
  Briefcase,
  Kanban,
  Plus,
  RefreshCw,
  Settings,
  LogOut,
  Search,
  Laptop,
  Moon,
  Sun,
  Heart,
  ChevronDown,
} from 'lucide-react';

interface HeaderProps {
  loading: boolean;
  onRefresh: () => void;
  setIsAddJobOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setIsPaletteOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setIsSupportOpen: React.Dispatch<React.SetStateAction<boolean>>;
}
export function DashboardHeader({
  loading,
  onRefresh,
  setIsPaletteOpen,
  setIsAddJobOpen,
  setIsSupportOpen,
}: HeaderProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const isSettingsOpen = location.pathname === '/settings';
  const { user, logout } = useAuth();
  const { colorMode, setColorMode } = useTheme();
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  const userMenuRef = useRef<HTMLDivElement>(null);
  const userTriggerRef = useRef<HTMLButtonElement>(null);

  // Click outside and escape handler for user menu dropdown
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(event.target as Node)) {
        setIsUserMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsUserMenuOpen(false);
        userTriggerRef.current?.focus();
      }
    };

    if (isUserMenuOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('keydown', handleKeyDown);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isUserMenuOpen]);

  const userInitials = (() => {
    const name = user ? user.name.trim() : '';
    if (name) {
      const parts = name.split(/\s+/);
      if (parts.length >= 2) {
        return (parts[0][0] + parts[1][0]).toUpperCase();
      }
      return parts[0].slice(0, 2).toUpperCase();
    }
    const email = user ? user.email.trim() : '';
    if (email) {
      return email.slice(0, 2).toUpperCase();
    }
    return 'U';
  })();

  const userDisplayName = (() => {
    const name = user ? user.name.trim() : '';
    if (name) return name;
    if (user) {
      const prefix = user.email.split('@')[0];
      if (prefix) return prefix;
    }
    return 'Account';
  })();

  return (
    <header className="navbar">
      <Link
        to="/feed"
        className="nav-brand"
        style={{ textDecoration: 'none', color: 'inherit', cursor: 'pointer' }}
        title="JobFoundry Feed"
      >
        <img
          src="/icons/logo.webp"
          alt="JobFoundry Logo"
          style={{ width: 26, height: 26, borderRadius: 6, objectFit: 'contain' }}
        />
        <span>
          <span>Job</span>
          <span className="brand-gradient">Foundry</span>
        </span>
      </Link>

      <nav className="nav-tabs">
        <NavLink
          to="/feed"
          className={({ isActive }) =>
            `nav-tab ${isActive || location.pathname.startsWith('/jobs') ? 'active' : ''}`
          }
        >
          <Briefcase size={16} /> Job Feed
        </NavLink>
        <NavLink
          to="/tracker"
          className={({ isActive }) =>
            `nav-tab ${
              isActive ||
              location.pathname.startsWith('/tracker') ||
              location.pathname.startsWith('/pipeline')
                ? 'active'
                : ''
            }`
          }
        >
          <Kanban size={16} /> Tracker
        </NavLink>
        <SprayNav />
      </nav>

      <div className="nav-actions">
        <button
          type="button"
          onClick={() => {
            setIsPaletteOpen(true);
          }}
          className="cmd-k-btn"
          title={`Open Command Palette (${getModKey().label} + K)`}
          aria-label="Command Palette"
        >
          <Search size={14} />
          <span>Search</span>
          <kbd className="cmd-k-badge">{getModKey().text}</kbd>
        </button>

        <button
          type="button"
          onClick={() => {
            setIsAddJobOpen(true);
          }}
          className="btn btn-primary btn-sm add-job-btn"
          aria-label="Add job"
          title="Add job manually"
          style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}
        >
          <Plus size={15} /> <span>Add Job</span>
        </button>

        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="btn btn-secondary btn-sm"
          title="Refresh jobs from server"
          aria-label="Refresh jobs from server"
          style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}
        >
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
        </button>

        <div className="nav-divider" />

        {/* User Account & Settings Dropdown */}
        <div
          className="user-menu-container"
          ref={userMenuRef}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setIsUserMenuOpen(false);
            }
          }}
        >
          <button
            ref={userTriggerRef}
            type="button"
            onClick={() => {
              setIsUserMenuOpen((prev) => !prev);
            }}
            className={`user-menu-trigger ${isUserMenuOpen ? 'active' : ''}`}
            aria-expanded={isUserMenuOpen}
            aria-label="User account and settings menu"
          >
            <div className="user-avatar-badge">{userInitials}</div>
            <span className="user-display-name">{userDisplayName}</span>
            <ChevronDown
              size={14}
              className={`user-menu-chevron ${isUserMenuOpen ? 'open' : ''}`}
            />
          </button>

          {isUserMenuOpen && (
            <div className="user-menu-dropdown">
              <div className="user-menu-profile-header">
                <div className="user-avatar-badge lg">{userInitials}</div>
                <div className="user-menu-profile-info">
                  <div className="user-menu-name">{userDisplayName}</div>
                  <div className="user-menu-email">{user ? user.email : 'Logged in'}</div>
                </div>
              </div>

              <div className="user-menu-section">
                <div className="user-menu-section-label">Appearance</div>
                <div className="theme-toggle-group" aria-label="Theme mode">
                  <button
                    type="button"
                    className={`theme-chip ${colorMode === 'light' ? 'active' : ''}`}
                    onClick={() => {
                      setColorMode('light');
                    }}
                    aria-pressed={colorMode === 'light'}
                    title="Light theme"
                  >
                    <Sun size={13} />
                    <span>Light</span>
                  </button>
                  <button
                    type="button"
                    className={`theme-chip ${colorMode === 'dark' ? 'active' : ''}`}
                    onClick={() => {
                      setColorMode('dark');
                    }}
                    aria-pressed={colorMode === 'dark'}
                    title="Dark theme"
                  >
                    <Moon size={13} />
                    <span>Dark</span>
                  </button>
                  <button
                    type="button"
                    className={`theme-chip ${colorMode === 'system' ? 'active' : ''}`}
                    onClick={() => {
                      setColorMode('system');
                    }}
                    aria-pressed={colorMode === 'system'}
                    title="System theme"
                  >
                    <Laptop size={13} />
                    <span>System</span>
                  </button>
                </div>
              </div>

              <div className="user-menu-divider" />

              <button
                type="button"
                className={`user-menu-item ${isSettingsOpen ? 'active' : ''}`}
                onClick={() => {
                  setIsUserMenuOpen(false);
                  navigate('/settings');
                }}
              >
                <Settings size={15} />
                <span>Settings & Themes</span>
              </button>

              <button
                type="button"
                className="user-menu-item"
                onClick={() => {
                  setIsUserMenuOpen(false);
                  setIsSupportOpen(true);
                }}
              >
                <Heart size={15} style={{ color: 'var(--color-red, #ef4444)' }} />
                <span>Support JobFoundry</span>
              </button>

              <div className="user-menu-divider" />

              <button
                type="button"
                className="user-menu-item user-menu-item-danger"
                onClick={() => {
                  setIsUserMenuOpen(false);
                  logout();
                }}
              >
                <LogOut size={15} />
                <span>Sign out</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
