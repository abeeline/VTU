import {
  CheckCircleFilled,
  CloseCircleFilled,
  InfoCircleFilled,
  LoadingOutlined,
} from '@ant-design/icons';
import { noReplayAPIs } from '@midscene/playground';
import { Spin } from 'antd';
import type React from 'react';
import type {
  PlaygroundResult as PlaygroundResultType,
  ReportDownloadHandler,
  ServiceModeType,
} from '../../types';
import type { ReplayScriptsInfo } from '../../utils/replay-scripts';
import { emptyResultTip, serverLaunchTip } from '../misc';
import { Player } from '../player';
import ShinyText from '../shiny-text';
import './index.less';

const renderResultOutput = (resultVal: any, type?: string) => {
  if (resultVal === undefined || resultVal === null) {
    if (type === 'aiWaitFor') {
      return (
        <div
          style={{
            border: '1px solid #b7eb8f',
            backgroundColor: '#f6ffed',
            borderRadius: '8px',
            padding: '16px',
            boxShadow: '0 2px 8px rgba(0, 0, 0, 0.05)',
            width: '100%',
            display: 'flex',
            alignItems: 'flex-start',
            gap: '12px',
          }}
        >
          <CheckCircleFilled
            style={{ color: '#52c41a', fontSize: '20px', marginTop: '2px' }}
          />
          <div style={{ flex: 1 }}>
            <div
              style={{
                fontWeight: 600,
                fontSize: '16px',
                color: '#1b5e20',
                marginBottom: '4px',
              }}
            >
              Verification Succeeded / 校验成功
            </div>
            <div
              style={{
                fontSize: '14px',
                color: 'rgba(0, 0, 0, 0.65)',
                lineHeight: '1.5',
                marginTop: '8px',
                padding: '10px',
                backgroundColor: 'rgba(0, 0, 0, 0.02)',
                borderRadius: '4px',
                borderLeft: '3px solid #52c41a',
                fontStyle: 'italic',
              }}
            >
              <strong>AI Status:</strong> The expected UI state/condition
              appeared within the timeout limit.
            </div>
          </div>
        </div>
      );
    }
    return null;
  }

  // Handle Assert / WaitFor
  if (
    type === 'aiAssert' ||
    type === 'aiWaitFor' ||
    (typeof resultVal === 'object' && 'pass' in resultVal)
  ) {
    const isPass = resultVal.pass !== false;
    const thought = resultVal.thought;

    return (
      <div
        style={{
          border: isPass ? '1px solid #b7eb8f' : '1px solid #ffccc7',
          backgroundColor: isPass ? '#f6ffed' : '#fff2f0',
          borderRadius: '8px',
          padding: '16px',
          boxShadow: '0 2px 8px rgba(0, 0, 0, 0.05)',
          width: '100%',
          display: 'flex',
          alignItems: 'flex-start',
          gap: '12px',
        }}
      >
        {isPass ? (
          <CheckCircleFilled
            style={{ color: '#52c41a', fontSize: '20px', marginTop: '2px' }}
          />
        ) : (
          <CloseCircleFilled
            style={{ color: '#ff4d4f', fontSize: '20px', marginTop: '2px' }}
          />
        )}
        <div style={{ flex: 1 }}>
          <div
            style={{
              fontWeight: 600,
              fontSize: '16px',
              color: isPass ? '#1b5e20' : '#c62828',
              marginBottom: '4px',
            }}
          >
            {isPass
              ? 'Assertion Passed / 校验成功'
              : 'Assertion Failed / 校验失败'}
          </div>
          {thought && (
            <div
              style={{
                fontSize: '14px',
                color: 'rgba(0, 0, 0, 0.65)',
                lineHeight: '1.5',
                marginTop: '8px',
                padding: '10px',
                backgroundColor: 'rgba(0, 0, 0, 0.02)',
                borderRadius: '4px',
                borderLeft: isPass ? '3px solid #52c41a' : '3px solid #ff4d4f',
                fontStyle: 'italic',
              }}
            >
              <strong>AI Reasoning:</strong> {thought}
            </div>
          )}
        </div>
      </div>
    );
  }

  // Handle Data Extraction (aiQuery, aiString, aiNumber, aiBoolean, aiAsk)
  if (
    type &&
    ['aiQuery', 'aiString', 'aiNumber', 'aiBoolean', 'aiAsk'].includes(type)
  ) {
    let contentNode: React.ReactNode;
    let typeLabel = 'Extracted Data';

    if (type === 'aiBoolean') {
      const boolVal = Boolean(resultVal);
      typeLabel = 'Boolean Verification';
      contentNode = (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            fontSize: '18px',
            fontWeight: 'bold',
          }}
        >
          {boolVal ? (
            <>
              <CheckCircleFilled style={{ color: '#52c41a' }} />
              <span style={{ color: '#52c41a' }}>TRUE / 是</span>
            </>
          ) : (
            <>
              <CloseCircleFilled style={{ color: '#ff4d4f' }} />
              <span style={{ color: '#ff4d4f' }}>FALSE / 否</span>
            </>
          )}
        </div>
      );
    } else {
      const formattedJson =
        typeof resultVal === 'string'
          ? resultVal
          : JSON.stringify(resultVal, null, 2);
      contentNode = (
        <pre
          style={{
            margin: 0,
            maxHeight: '200px',
            overflow: 'auto',
            fontSize: '13px',
            fontFamily: 'monospace',
            backgroundColor: '#f8fafc',
            border: '1px solid #e2e8f0',
            borderRadius: '6px',
            padding: '12px',
          }}
        >
          {formattedJson}
        </pre>
      );
    }

    return (
      <div
        style={{
          borderRadius: '8px',
          boxShadow: '0 2px 8px rgba(0, 0, 0, 0.05)',
          border: '1px solid #e2e8f0',
          backgroundColor: '#fff',
          width: '100%',
        }}
      >
        <div
          style={{
            fontSize: '14px',
            fontWeight: 600,
            color: '#475569',
            padding: '12px 16px',
            borderBottom: '1px solid #e2e8f0',
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
          }}
        >
          <InfoCircleFilled style={{ color: '#0ea5e9' }} />
          {typeLabel} ({type})
        </div>
        <div style={{ padding: '16px' }}>{contentNode}</div>
      </div>
    );
  }

  // Fallback to default raw output
  return typeof resultVal === 'string' ? (
    <pre>{resultVal}</pre>
  ) : (
    <pre>{JSON.stringify(resultVal, null, 2)}</pre>
  );
};

interface PlaygroundResultProps {
  result: PlaygroundResultType | null;
  loading: boolean;
  serverValid?: boolean;
  serviceMode: ServiceModeType;
  replayScriptsInfo: ReplayScriptsInfo | null;
  replayCounter: number;
  loadingProgressText: string;
  verticalMode?: boolean;
  notReadyMessage?: React.ReactNode | string;
  fitMode?: 'width' | 'height';
  autoZoom?: boolean;
  actionType?: string; // The action type that was executed
  canDownloadReport?: boolean;
  onDownloadReport?: ReportDownloadHandler;
}

export const PlaygroundResultView: React.FC<PlaygroundResultProps> = ({
  result,
  loading,
  serverValid,
  serviceMode,
  replayScriptsInfo,
  replayCounter,
  loadingProgressText,
  verticalMode = false,
  notReadyMessage,
  fitMode,
  autoZoom,
  actionType,
  canDownloadReport,
  onDownloadReport,
}) => {
  let resultWrapperClassName = 'result-wrapper';
  if (verticalMode) {
    resultWrapperClassName += ' vertical-mode-result';
  }
  if (replayScriptsInfo && verticalMode) {
    resultWrapperClassName += ' result-wrapper-compact';
  }

  let resultDataToShow: React.ReactNode = emptyResultTip;

  // Determine if this is a data extraction API that should prioritize result output
  const shouldPrioritizeResult =
    actionType && noReplayAPIs.includes(actionType);

  if (!serverValid && serviceMode === 'Server') {
    resultDataToShow = serverLaunchTip(notReadyMessage);
  } else if (loading) {
    resultDataToShow = (
      <div className="loading-container">
        <Spin spinning={loading} indicator={<LoadingOutlined spin />} />
        <div className="loading-progress-text loading-progress-text-progress">
          <ShinyText text={loadingProgressText} speed={3} />
        </div>
      </div>
    );
  } else if (result?.error) {
    // Show errors first
    const errorNode = (
      <pre style={{ color: '#ff4d4f', whiteSpace: 'pre-wrap' }}>
        {result?.error}
      </pre>
    );

    if (result.reportHTML || replayScriptsInfo) {
      resultDataToShow = (
        <div className="combined-result-layout">
          <div style={{ flex: '0 0 auto', maxHeight: '40%', overflow: 'auto' }}>
            <div style={{ fontWeight: 'bold', marginBottom: '8px' }}>
              Error:
            </div>
            {errorNode}
          </div>
          <div className="combined-result-section">
            <div style={{ fontWeight: 'bold', marginBottom: '8px' }}>
              Report:
            </div>
            <div className="combined-result-player">
              <Player
                key={replayCounter}
                replayScripts={replayScriptsInfo?.scripts}
                imageWidth={replayScriptsInfo?.width}
                imageHeight={replayScriptsInfo?.height}
                reportFileContent={result.reportHTML || null}
                fitMode={fitMode}
                autoZoom={autoZoom}
                canDownloadReport={
                  canDownloadReport ?? serviceMode !== 'In-Browser'
                }
                onDownloadReport={onDownloadReport}
              />
            </div>
          </div>
        </div>
      );
    } else {
      resultDataToShow = errorNode;
    }
  } else if (
    shouldPrioritizeResult &&
    result?.result !== undefined &&
    replayScriptsInfo
  ) {
    // For data extraction APIs: show both result output and replay/report
    const resultOutput = renderResultOutput(result?.result, actionType);

    const reportContent = result?.reportHTML || null;

    resultDataToShow = (
      <div className="combined-result-layout">
        <div style={{ flex: '0 0 auto' }}>
          <div style={{ fontWeight: 'bold', marginBottom: '8px' }}>Output:</div>
          {resultOutput}
        </div>
        <div className="combined-result-section">
          <div style={{ fontWeight: 'bold', marginBottom: '8px' }}>Report:</div>
          <div className="combined-result-player">
            <Player
              key={replayCounter}
              replayScripts={replayScriptsInfo.scripts}
              imageWidth={replayScriptsInfo.width}
              imageHeight={replayScriptsInfo.height}
              reportFileContent={reportContent}
              fitMode={fitMode}
              autoZoom={autoZoom}
              canDownloadReport={
                canDownloadReport ?? serviceMode !== 'In-Browser'
              }
              onDownloadReport={onDownloadReport}
            />
          </div>
        </div>
      </div>
    );
  } else if (replayScriptsInfo) {
    // Has replay scripts (non-noReplayAPI) - show Player with replay and report
    const reportContent = result?.reportHTML || null;

    resultDataToShow = (
      <Player
        key={replayCounter}
        replayScripts={replayScriptsInfo.scripts}
        imageWidth={replayScriptsInfo.width}
        imageHeight={replayScriptsInfo.height}
        reportFileContent={reportContent}
        fitMode={fitMode}
        autoZoom={autoZoom}
        canDownloadReport={canDownloadReport ?? serviceMode !== 'In-Browser'}
        onDownloadReport={onDownloadReport}
      />
    );
  } else if (
    shouldPrioritizeResult &&
    result?.result !== undefined &&
    result?.reportHTML
  ) {
    // For data extraction APIs: show both result output and reportHTML
    const resultOutput = renderResultOutput(result?.result, actionType);

    resultDataToShow = (
      <div className="combined-result-layout">
        <div style={{ flex: '0 0 auto' }}>
          <div style={{ fontWeight: 'bold', marginBottom: '8px' }}>Output:</div>
          {resultOutput}
        </div>
        <div className="combined-result-section">
          <div style={{ fontWeight: 'bold', marginBottom: '8px' }}>Report:</div>
          <div className="combined-result-player">
            <Player
              key={replayCounter}
              reportFileContent={result.reportHTML}
              fitMode={fitMode}
              autoZoom={autoZoom}
              canDownloadReport={
                canDownloadReport ?? serviceMode !== 'In-Browser'
              }
              onDownloadReport={onDownloadReport}
            />
          </div>
        </div>
      </div>
    );
  } else if (shouldPrioritizeResult && result?.result !== undefined) {
    // For data extraction APIs without reportHTML: show result output only
    resultDataToShow = renderResultOutput(result?.result, actionType);
  } else if (result?.reportHTML) {
    // No replay scripts but has report - show Player with report only
    resultDataToShow = (
      <Player
        key={replayCounter}
        reportFileContent={result.reportHTML}
        fitMode={fitMode}
        autoZoom={autoZoom}
        canDownloadReport={canDownloadReport ?? serviceMode !== 'In-Browser'}
        onDownloadReport={onDownloadReport}
      />
    );
  } else if (result?.result !== undefined) {
    // Fallback: show result output
    resultDataToShow = renderResultOutput(result?.result, actionType);
  }

  return (
    <div
      className={resultWrapperClassName}
      style={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        flex: '1 1 auto',
        justifyContent: 'center',
      }}
    >
      {resultDataToShow}
    </div>
  );
};
