import { MoonOutlined, SunOutlined } from '@ant-design/icons';
import { useGlobalPreference } from '../../store/store';
import type { PlaygroundSDKLike } from '../../types';
import { EnvConfig } from '../env-config';
import './style.less';

export interface NavActionsProps {
  showEnvConfig?: boolean;
  showTooltipWhenEmpty?: boolean;
  showModelName?: boolean;
  githubUrl?: string;
  helpUrl?: string;
  className?: string;
  playgroundSDK?: PlaygroundSDKLike | null;
}

export function NavActions({
  showEnvConfig = true,
  showTooltipWhenEmpty = false,
  showModelName = false,
  className = '',
  playgroundSDK,
}: NavActionsProps) {
  const { darkModeEnabled, setDarkModeEnabled } = useGlobalPreference();

  return (
    <div className={`nav-actions ${className}`}>
      {showEnvConfig && (
        <EnvConfig
          showTooltipWhenEmpty={showTooltipWhenEmpty}
          showModelName={showModelName}
          playgroundSDK={playgroundSDK}
        />
      )}
      <div className="theme-divider" />
      <button
        type="button"
        className="nav-icon theme-toggle-btn"
        onClick={() => setDarkModeEnabled(!darkModeEnabled)}
        aria-label="Toggle theme"
        style={{
          background: 'none',
          border: 'none',
          padding: '4px',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: '4px',
          transition: 'all 0.3s',
        }}
      >
        {darkModeEnabled ? <SunOutlined /> : <MoonOutlined />}
      </button>
    </div>
  );
}
