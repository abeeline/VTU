import { useTheme } from '../../hooks/useTheme';
import './index.less';

export const LogoUrl = '/favicon.ico';

export const Logo = ({ hideLogo = false }: { hideLogo?: boolean }) => {
  const { isDarkMode } = useTheme();

  if (hideLogo) {
    return null;
  }

  return (
    <div
      className="logo"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        cursor: 'pointer',
        userSelect: 'none',
      }}
    >
      <img
        alt="Midscene logo"
        src={LogoUrl}
        style={{ height: '24px', width: '24px', borderRadius: '6px' }}
      />
      <span
        style={{
          fontSize: '16px',
          fontWeight: 700,
          fontFamily: 'system-ui, -apple-system, sans-serif',
          background: isDarkMode
            ? 'linear-gradient(90deg, #f3f4f6, #9ca3af)'
            : 'linear-gradient(90deg, #1f2937, #4b5563)',
          WebkitBackgroundClip: 'text',
          WebkitTextFillColor: 'transparent',
          letterSpacing: '-0.01em',
        }}
      >
        Vsion Test Unit
      </span>
    </div>
  );
};
