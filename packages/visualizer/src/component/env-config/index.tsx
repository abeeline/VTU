import { SettingOutlined } from '@ant-design/icons';
import type { ConnectivityTestResult } from '@midscene/core';
import { Alert, Button, Input, Modal, Tooltip, message } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { useEnvConfig } from '../../store/store';
import type { PlaygroundSDKLike } from '../../types';
import { notifyError } from '../../utils';

export function EnvConfig({
  showTooltipWhenEmpty = true,
  showModelName = true,
  tooltipPlacement = 'bottom',
  mode = 'icon',
  playgroundSDK,
}: {
  showTooltipWhenEmpty?: boolean;
  showModelName?: boolean;
  tooltipPlacement?: 'bottom' | 'top';
  mode?: 'icon' | 'text';
  playgroundSDK?: PlaygroundSDKLike | null;
}) {
  const { config, configString, loadConfig, syncFromStorage } = useEnvConfig();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [tempConfigString, setTempConfigString] = useState(configString);
  const [connectivityResult, setConnectivityResult] =
    useState<ConnectivityTestResult | null>(null);
  const [connectivityLoading, setConnectivityLoading] = useState(false);
  const midsceneModelName = config.MIDSCENE_MODEL_NAME;
  const canRunConnectivityTest =
    !!playgroundSDK?.runConnectivityTest && !!playgroundSDK?.overrideConfig;
  const componentRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<number | null>(null);

  const clearCloseTimer = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const showModal = (e: React.MouseEvent) => {
    // every time open modal, sync from localStorage
    syncFromStorage();

    clearCloseTimer();
    setIsModalOpen(true);
    e.preventDefault();
    e.stopPropagation();
  };

  const handleOk = () => {
    clearCloseTimer();
    setIsModalOpen(false);
    loadConfig(tempConfigString);
  };

  const handleSaveAndRun = async () => {
    const sdk = playgroundSDK;

    if (!sdk?.overrideConfig || !sdk?.runConnectivityTest) {
      return;
    }

    try {
      setConnectivityLoading(true);
      setConnectivityResult(null);
      loadConfig(tempConfigString);
      const nextConfig = useEnvConfig.getState().config;
      await sdk.overrideConfig(nextConfig);
      const result = await sdk.runConnectivityTest();
      setConnectivityResult(result);
      const allChecksPassed = result.checks.every((item) => item.passed);
      if (allChecksPassed) {
        message.success('Model saved and all checks passed');
        clearCloseTimer();
        closeTimerRef.current = window.setTimeout(() => {
          setIsModalOpen(false);
          closeTimerRef.current = null;
        }, 2000);
      } else if (result.passed) {
        message.warning('Model saved with compatibility warnings');
      } else {
        message.warning('Model saved, but the connection check failed');
      }
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      notifyError(error, { title: 'Model verification failed' });
      setConnectivityResult({
        passed: false,
        checks: [
          {
            name: 'text',
            intent: 'default',
            modelName: useEnvConfig.getState().config.MIDSCENE_MODEL_NAME || '',
            modelFamily: undefined,
            required: true,
            passed: false,
            durationMs: 0,
            message: errorMessage,
          },
        ],
      });
    } finally {
      setConnectivityLoading(false);
    }
  };

  const handleCancel = () => {
    clearCloseTimer();
    setIsModalOpen(false);
  };

  // when modal is open, use the latest config string
  useEffect(() => {
    if (isModalOpen) {
      setTempConfigString(configString);
      setConnectivityResult(null);
    }
  }, [isModalOpen, configString]);

  useEffect(() => {
    return () => {
      clearCloseTimer();
    };
  }, []);

  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'flex-end',
        gap: '10px',
        alignItems: 'center',
        height: '100%',
        minHeight: '32px',
      }}
      ref={componentRef}
    >
      {showModelName ? midsceneModelName : null}
      <Tooltip
        title="Please set up your environment variables before using."
        placement={tooltipPlacement}
        align={{ offset: [-10, 5] }}
        getPopupContainer={() => componentRef.current as HTMLElement}
        open={
          // undefined for default behavior of tooltip, hover for show
          // close tooltip when modal is open
          isModalOpen
            ? false
            : showTooltipWhenEmpty
              ? Object.keys(config).length === 0
              : undefined
        }
      >
        {mode === 'icon' ? (
          <SettingOutlined onClick={showModal} />
        ) : (
          <span
            onClick={showModal}
            style={{ color: '#006AFF', cursor: 'pointer' }}
          >
            set up
          </span>
        )}
      </Tooltip>
      <Modal
        title="Model Env Config"
        open={isModalOpen}
        onOk={handleOk}
        onCancel={handleCancel}
        footer={
          <div
            style={{
              display: 'flex',
              justifyContent: 'flex-end',
              alignItems: 'center',
              gap: 8,
            }}
          >
            {canRunConnectivityTest ? (
              <Button
                key="save-and-run"
                type="primary"
                ghost
                loading={connectivityLoading}
                onClick={handleSaveAndRun}
              >
                Save and Test Model
              </Button>
            ) : null}
            <Button key="save" type="primary" onClick={handleOk}>
              Save
            </Button>
          </div>
        }
        style={{ width: '800px', height: '100%', marginTop: '10%' }}
        destroyOnClose={true}
        maskClosable={true}
        centered={true}
      >
        <Input.TextArea
          rows={7}
          placeholder={
            'MIDSCENE_MODEL_API_KEY=sk-...\nMIDSCENE_MODEL_NAME=gpt-4o-2024-08-06\n...'
          }
          value={tempConfigString}
          onChange={(e) => setTempConfigString(e.target.value)}
          style={{ whiteSpace: 'nowrap', wordWrap: 'break-word' }}
        />
        <div>
          <p>The format is KEY=VALUE and separated by new lines.</p>
          <p>
            These data will be saved <strong>locally in your browser</strong>.
          </p>
        </div>
        {connectivityResult ? (
          <Alert
            type={
              connectivityResult.checks.every((item) => item.passed)
                ? 'success'
                : 'warning'
            }
            showIcon
            message={
              connectivityResult.checks.every((item) => item.passed)
                ? 'Model saved and all checks passed'
                : connectivityResult.passed
                  ? 'Model saved with compatibility warnings'
                  : 'Model saved, but connection checks failed'
            }
            description={
              <div>
                {connectivityResult.checks.map((item) => (
                  <div key={item.name}>
                    {item.modelName} ({item.intent},{' '}
                    {item.required ? 'required' : 'compatibility'}):{' '}
                    {item.passed
                      ? 'OK.'
                      : `${item.required ? 'Failed.' : 'Warning.'}${
                          item.message ? ` ${item.message}` : ''
                        }`}
                  </div>
                ))}
              </div>
            }
            style={{ marginTop: 16 }}
          />
        ) : null}
      </Modal>
    </div>
  );
}
