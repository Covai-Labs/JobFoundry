import type React from 'react';
import { NavLink } from 'react-router-dom';
import { Kanban, Activity } from 'lucide-react';

export const TrackerLayout: React.FC<{
  currentView: 'board' | 'pipeline';
  children: React.ReactNode;
}> = ({ currentView, children }) => {
  return (
    <div className="tracker-page">
      <div className="tracker-view-header">
        <nav className="tracker-view-switcher" aria-label="Tracker views">
          <NavLink
            to="/tracker"
            end
            className={() => `tracker-view-tab ${currentView === 'board' ? 'active' : ''}`}
          >
            <Kanban size={15} />
            <span>Board</span>
          </NavLink>
          <NavLink
            to="/tracker/pipeline"
            className={() => `tracker-view-tab ${currentView === 'pipeline' ? 'active' : ''}`}
          >
            <Activity size={15} />
            <span>Pipeline & Analytics</span>
          </NavLink>
        </nav>
      </div>
      <div className="tracker-view-content">{children}</div>
    </div>
  );
};
