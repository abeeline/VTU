import './index.less';

export const LogoUrl = '/favicon.ico';

export const Logo = ({ hideLogo = false }: { hideLogo?: boolean }) => {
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
        alt="VTU logo"
        src={LogoUrl}
        style={{ height: '24px', width: '24px', borderRadius: '6px' }}
      />
      <span
        style={{
          fontSize: '16px',
          fontWeight: 700,
          fontFamily: 'system-ui, -apple-system, sans-serif',
          color: 'var(--midscene-text-primary, #1f2937)',
          letterSpacing: 0,
        }}
      >
        VTU
      </span>
    </div>
  );
};
