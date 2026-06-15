import { globalThemeConfig, useGlobalPreference } from '@midscene/visualizer';
import { ConfigProvider, theme } from 'antd';
import type { PropsWithChildren } from 'react';

export function PlaygroundThemeProvider({ children }: PropsWithChildren) {
  const { darkModeEnabled } = useGlobalPreference();
  return (
    <ConfigProvider
      theme={{
        ...globalThemeConfig(),
        algorithm: darkModeEnabled
          ? theme.darkAlgorithm
          : theme.defaultAlgorithm,
      }}
    >
      {children}
    </ConfigProvider>
  );
}
