import {
  type DeviceType,
  Logo,
  NavActions,
  type PlaygroundBranding,
  type UniversalPlaygroundConfig,
  useGlobalPreference,
} from '@midscene/visualizer';
import { Layout, Segmented, message } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import { AgentDeviceConsole } from './AgentDeviceConsole';
import { DisconnectedPreview } from './DisconnectedPreview';
import { PlaygroundPreview } from './PlaygroundPreview';
import { PlaygroundThemeProvider } from './PlaygroundThemeProvider';
import { usePlaygroundController } from './controller/usePlaygroundController';
import ServerOfflineBackground from './icons/server-offline-background.svg';
import ServerOfflineForeground from './icons/server-offline-foreground.svg';
import { PlaygroundConversationPanel } from './panels/PlaygroundConversationPanel';
import './PlaygroundApp.less';

const { Content } = Layout;

export interface PlaygroundAppProps {
  serverUrl: string;
  appVersion: string;
  title?: string;
  defaultDeviceType?: DeviceType;
  branding?: Partial<PlaygroundBranding>;
  playgroundConfig?: Partial<UniversalPlaygroundConfig>;
  offlineTitle?: string;
  offlineStatusText?: string;
  pollIntervalMs?: number;
  enableAgentDevice?: boolean;
}

export function PlaygroundApp({
  serverUrl,
  appVersion,
  title = 'Playground',
  defaultDeviceType = 'web',
  branding,
  playgroundConfig,
  offlineTitle = 'VTU Playground',
  offlineStatusText = 'Server offline...',
  pollIntervalMs = 5000,
  enableAgentDevice = false,
}: PlaygroundAppProps) {
  const [isNarrowScreen, setIsNarrowScreen] = useState(false);
  const [automationMode, setAutomationMode] = useState<
    'midscene' | 'agent-device'
  >('midscene');
  const [modeSwitching, setModeSwitching] = useState(false);
  const [agentDeviceBusy, setAgentDeviceBusy] = useState(false);
  const [agentPlannerRefreshToken, setAgentPlannerRefreshToken] = useState(0);
  const { darkModeEnabled } = useGlobalPreference();

  useEffect(() => {
    document.documentElement.setAttribute(
      'data-theme',
      darkModeEnabled ? 'dark' : 'light',
    );
  }, [darkModeEnabled]);

  const controller = usePlaygroundController({
    serverUrl,
    defaultDeviceType,
    countdownSeconds: playgroundConfig?.executionUx?.countdownSeconds,
    pollIntervalMs,
  });

  const refreshAutomationMode = useCallback(async () => {
    if (!enableAgentDevice || !controller.state.serverOnline) return;
    try {
      const response = await fetch(`${serverUrl}/agent-device/status`);
      const payload = await response.json();
      if (response.ok && payload?.mode) {
        setAutomationMode(payload.mode);
        setAgentDeviceBusy(Boolean(payload.busy));
      }
    } catch {
      // The regular server poll owns connectivity feedback.
    }
  }, [controller.state.serverOnline, enableAgentDevice, serverUrl]);

  useEffect(() => {
    void refreshAutomationMode();
    const timer = window.setInterval(refreshAutomationMode, 3000);
    return () => window.clearInterval(timer);
  }, [refreshAutomationMode]);

  const switchAutomationMode = useCallback(
    async (mode: string | number) => {
      if (mode !== 'midscene' && mode !== 'agent-device') return;
      setModeSwitching(true);
      try {
        const response = await fetch(`${serverUrl}/agent-device/mode`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode }),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || payload?.error) {
          throw new Error(payload?.error || 'Failed to switch automation mode');
        }
        setAutomationMode(mode);
      } catch (error) {
        message.error(error instanceof Error ? error.message : String(error));
      } finally {
        setModeSwitching(false);
      }
    },
    [serverUrl],
  );

  useEffect(() => {
    const handleResize = () => {
      setIsNarrowScreen(window.innerWidth <= 1024);
    };

    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  if (!controller.state.serverOnline) {
    return (
      <PlaygroundThemeProvider>
        <div className="server-offline-container">
          <div className="server-offline-message">
            <Logo />
            <div className="server-offline-content">
              <div className="server-offline-icon">
                <ServerOfflineBackground className="icon-background" />
                <ServerOfflineForeground className="icon-foreground" />
              </div>
              <h1>{offlineTitle}</h1>
              <p className="connection-status">{offlineStatusText}</p>
            </div>
          </div>
        </div>
      </PlaygroundThemeProvider>
    );
  }

  return (
    <PlaygroundThemeProvider>
      <Layout className="app-container playground-container">
        <Content className="app-content">
          <PanelGroup
            autoSaveId="playground-layout"
            direction={isNarrowScreen ? 'vertical' : 'horizontal'}
          >
            <Panel
              defaultSize={isNarrowScreen ? 67 : 32}
              maxSize={isNarrowScreen ? 85 : 60}
              minSize={isNarrowScreen ? 67 : 25}
              className="app-panel left-panel"
            >
              <div className="panel-content left-panel-content">
                <div className="playground-panel-header">
                  <div className="header-row">
                    <Logo />
                    {enableAgentDevice &&
                      controller.state.sessionViewState.connected && (
                        <Segmented
                          size="small"
                          value={automationMode}
                          disabled={modeSwitching}
                          options={[
                            { label: 'Midscene', value: 'midscene' },
                            { label: 'Agent Device', value: 'agent-device' },
                          ]}
                          onChange={(value) => void switchAutomationMode(value)}
                        />
                      )}
                    <NavActions
                      showTooltipWhenEmpty={false}
                      showModelName={false}
                      playgroundSDK={controller.state.playgroundSDK}
                    />
                  </div>
                </div>

                <div className="playground-panel-playground">
                  {enableAgentDevice && automationMode === 'agent-device' ? (
                    <AgentDeviceConsole
                      serverUrl={serverUrl}
                      onCaseSaved={() =>
                        setAgentPlannerRefreshToken((value) => value + 1)
                      }
                    />
                  ) : (
                    <PlaygroundConversationPanel
                      controller={controller}
                      appVersion={appVersion}
                      branding={branding}
                      playgroundConfig={playgroundConfig}
                      title={title}
                    />
                  )}
                </div>
              </div>
            </Panel>

            <PanelResizeHandle className="panel-resize-handle" />

            <Panel
              defaultSize={isNarrowScreen ? 33 : 68}
              minSize={isNarrowScreen ? 15 : 40}
              className="app-panel right-panel"
            >
              <div className="panel-content right-panel-content">
                {controller.state.sessionViewState.connected ? (
                  <PlaygroundPreview
                    playgroundSDK={controller.state.playgroundSDK}
                    runtimeInfo={controller.state.runtimeInfo}
                    serverUrl={serverUrl}
                    serverOnline={controller.state.serverOnline}
                    isUserOperating={controller.state.isUserOperating}
                    automationMode={automationMode}
                    agentDeviceBusy={agentDeviceBusy}
                    agentPlannerRefreshToken={agentPlannerRefreshToken}
                  />
                ) : (
                  <DisconnectedPreview />
                )}
              </div>
            </Panel>
          </PanelGroup>
        </Content>
      </Layout>
    </PlaygroundThemeProvider>
  );
}
