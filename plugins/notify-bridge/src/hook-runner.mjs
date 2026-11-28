import fs from 'node:fs';
import path from 'node:path';
import {
  appendHistory,
  detectScreenState,
  dispatchNotification,
  extractLatestTurnFromTranscript,
  formatTokensHelper,
  loadConfig,
} from './notifier.mjs';

const [, , dataDir, payloadFile] = process.argv;

async function main() {
  let payload = {};
  if (payloadFile && fs.existsSync(payloadFile)) {
    try {
      payload = JSON.parse(fs.readFileSync(payloadFile, 'utf8') || '{}');
    } catch {}
    try {
      fs.unlinkSync(payloadFile);
    } catch {}
  }

  if (!dataDir) return;
  const cfg = loadConfig(dataDir);
  if (!cfg.enabled) return;

  const reason = payload.terminationReason || 'NO_TOOL_CALL';
  const isError = reason === 'ERROR' || Boolean(payload.error);
  const isCanceled = reason === 'USER_CANCELED';

  if (isCanceled && cfg.rules.ignoreUserCanceled) {
    appendHistory(dataDir, {
      outcome: 'skipped',
      reason: '用户主动取消（已忽略）',
      source: 'stop_hook',
      title: (payload.lastUserInput || '任务取消').slice(0, 50),
      conversationId: payload.conversationId || '',
    });
    return;
  }

  // Wait briefly (300ms) so Antigravity finishes flushing final transcript line
  await new Promise((r) => setTimeout(r, 300));

  const turn = extractLatestTurnFromTranscript(payload.transcriptPath, payload.conversationId) || {
    userPrompt: payload.lastUserInput || '',
    reply: payload.error || '',
    model: payload.modelName || 'unknown',
    elapsedSec: 0,
    turnModelSteps: 0,
    turnToolCalls: 0,
    turnTotalTokens: 0,
    turnOutputTokens: 0,
    latestContextTokens: 0,
  };

  // Rule 1: Minimum duration filter (bypassed on error if alwaysNotifyOnError is enabled)
  if (!(isError && cfg.rules.alwaysNotifyOnError)) {
    if (cfg.rules.minDurationSec > 0 && turn.elapsedSec < cfg.rules.minDurationSec) {
      appendHistory(dataDir, {
        outcome: 'skipped',
        reason: `耗时 ${turn.elapsedSec}s < 阈值 ${cfg.rules.minDurationSec}s`,
        source: 'stop_hook',
        title: (turn.userPrompt || '短任务').slice(0, 50),
        durationSec: turn.elapsedSec,
        conversationId: payload.conversationId || '',
      });
      return;
    }
  }

  // Rule 2: Screen-off / away detection on macOS
  if (cfg.rules.onlyWhenAwayOrScreenOff && !(isError && cfg.rules.alwaysNotifyOnError)) {
    const screen = detectScreenState();
    const isAway = screen.displayAsleep || screen.idleSec >= (cfg.rules.idleThresholdSec || 60);
    if (screen.supported && !isAway) {
      appendHistory(dataDir, {
        outcome: 'skipped',
        reason: `当前在电脑前活跃（空闲 ${screen.idleSec}s，未息屏）`,
        source: 'stop_hook',
        title: (turn.userPrompt || '任务完成').slice(0, 50),
        durationSec: turn.elapsedSec,
        conversationId: payload.conversationId || '',
      });
      return;
    }
  }

  const project =
    Array.isArray(payload.workspacePaths) && payload.workspacePaths[0]
      ? path.basename(payload.workspacePaths[0])
      : payload.cwd
      ? path.basename(payload.cwd)
      : 'Global';

  const status = isError
    ? 'error'
    : reason === 'MAX_INVOCATIONS' || reason === 'MAX_TOKEN_BUDGET_EXCEEDED'
    ? 'warning'
    : 'success';

  let body = isError && payload.error
    ? `**错误信息：**\n\`\`\`\n${payload.error}\n\`\`\`\n\n${turn.reply || ''}`
    : turn.reply || '（任务已结束，本次无额外文本回复）';
  // Only pre-truncate when autoChunk is explicitly disabled; otherwise notifier.mjs splits cleanly into sequential cards (1/N, 2/N...)
  if (cfg.rules.autoChunk === false) {
    const maxChars = Math.max(600, Math.min(6000, Number(cfg.rules.chunkMaxChars || cfg.rules.maxReplyChars || 2800)));
    if (body.length > maxChars) {
      body = `${body.slice(0, maxChars)}\n\n…（已关闭自动分片，完整回复请回到 Antigravity 查看）`;
    }
  }

  const tokensText = `${formatTokensHelper(turn.turnTotalTokens)} tok · ${turn.turnModelSteps} 轮 / ${turn.turnToolCalls} 工具`;
  const promptSnippet = cfg.rules.includeUserPrompt && turn.userPrompt
    ? turn.userPrompt.replace(/\s+/g, ' ').slice(0, 120) + (turn.userPrompt.length > 120 ? '…' : '')
    : '';

  const titlePrefix =
    status === 'error' ? 'Antigravity 任务报错' : status === 'warning' ? 'Antigravity 任务达上限' : 'Antigravity 任务完成';

  await dispatchNotification(
    dataDir,
    {
      title: `${titlePrefix} · ${project}`,
      status,
      project,
      model: turn.model,
      durationSec: turn.elapsedSec,
      tokensText,
      promptSnippet,
      body,
      reason,
      conversationId: payload.conversationId || '',
    },
    { source: 'stop_hook' }
  );
}

main().catch(() => {});
