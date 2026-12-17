import { EngineClient, type ConnectionState, type EngineTransport } from '../lib/client';
import { resolveColdResumeTarget, type EngineOrigin } from './coldResume';
import { DirectDshTransport } from '../lib/directDshTransport';
import { isLoopbackHost, parsePcConnectInput } from '../lib/pcConnect';
import { clearDeviceKey, loadDeviceKey, saveDeviceKey } from '../lib/deviceKey';
import {
  appendHostLog,
  configureNativeLightDaemon,
  deviceConditions as hostDeviceConditions,
  ensureNativeLightDaemon,
  getInitialNotificationSession,
  hostAvailable,
  hostLogs,
  hostStatus,
  onHostStopRunRequest,
  onScreenshotCaptured,
  readHostUiCache,
  setHostBackgroundKeepaliveEnabled,
  setHostRunActive as setNativeHostRunActive,
  startHost,
  stopHost,
  updateHostRunProgress,
  writeHostUiCache,
  type CapturedScreenshot,
  type DeviceConditions,
  type HostStatus,
} from '../lib/host';
import { loadHostCommands, saveHostCommands } from '../lib/hostCmd';
import { clearAccountToken, loadAccountToken, saveAccountToken } from '../lib/accountToken';
import {
  exchangeDeepseekCode,
  parseAuthCallback,
  startDeepseekAuth,
  type DeepseekAuthAttempt,
} from '../lib/deepseekAuth';

import { errorKindOf, humanizeError } from '../lib/errors';
import { isAppBackgrounded, setAppForeground } from '../lib/backgroundRecovery';
import { modelReadiness } from '../lib/readiness';
import {
  applyRemoteVaultEntries,
  collectLocalSessions,
  collectLocalVaultPayloads,
  getVaultSafUri,
  syncBackupToSaf,
  type VaultUiMeta,
} from '../lib/vaultSync';
import {
  createLightHost,
  loadLightConfig,
  loadLightSetupSkipped,
  saveLightConfig,
  saveLightSetupSkipped,
  type LightEngineSetup,
} from '../lib/light';
import {
  canSwitch,
  IDLE_RECLAIM_MS,
  IDLE_SWEEP_MS,
  initialEngineState,
  PROOT_BOOT_TIMEOUT_MS,
  reduceEngine,
  type EngineEffect,
  type EngineEvent,
  type EngineLink,
  type EngineSnapshot,
  type EngineTarget,
  type PrewarmTier,
} from './engineManager';
import {
  acquireFullModuleLease,
  canUnmountFullModule,
  clearAllFullModuleLeases,
  createFullModuleState,
  FULL_MODULE_UNMOUNT_COOLDOWN_MS,
  fullModuleLeaseCount,
  releaseFullModuleLease,
  type FullModuleLeaseKind,
  type FullModuleSnapshot,
} from './fullRuntimeModule';
import { routeNeedsFullPermission, routeTurn, type RouteTurnResult } from './router';
import { isResolvedPlanTurn } from '../lib/planMode';
import {
  DEFAULT_WORKSPACE_META,
  mergeWorkspaceMeta,
  normalizeWorkspaceMeta,
  reorderWorkspaceIds,
  type WorkspaceMetaState,
  type WorkspaceSortMode,
} from '../lib/workspaceList';
import type { WebFrontendTarget } from '../lib/webFrontend';
import { readWorkspaceTextFile } from '../lib/fileActions';
import { extractHtmlTitle, type HtmlPreviewPayload } from '../lib/htmlPreview';
import { LocalEngineClient } from '../engine/light/localClient';
import type { LightHost } from '../engine/light/host';
import {
  applyProviderSave,
  DEEPSEEK_DEFAULT,
  normalizeSetup,
  withFreshAccountToken,
} from '../engine/light/config';
import { listProviderModels, resolveLightModelReasoning } from '../engine/light/catalog';
import { ensureNotificationPermission, notifyEvent } from '../lib/notify';
import { isAppActive } from '../lib/platform';
import {
  intakeFiles,
  intakeImagePicker,
  intakeShare,
  pickAttachments,
} from '../lib/attachments/intake';
import { classifyWithCapabilities, hashPrefix } from '../lib/attachments/classify';
import { promptWithFiles } from '../lib/attachments/prompt';
import {
  deepSeekRootUrl,
  isDeepSeekEndpoint,
  supportsDeepSeekFilesApi,
  supportsDeepSeekSpeech,
} from '../engine/light/deepseekCaps';
import { supportsVisionModel } from '../engine/light/vision';
import { distillTurnsWithLlm } from '../engine/light/contextCompaction';
import { streamChat } from '../engine/light/provider';
import type { LightModelConfig } from '../engine/light/types';
import {
  buildTtsCacheKey,
  computeVoiceReadiness,
  isDeepSeekVoiceId,
  normalizeTextForTts,
  resolveCloudAsrTarget,
  resolveDeepSeekTtsTarget,
  synthesizeSpeechWithDeepSeek,
  transcribeAudioWithCloudAsr,
  type CloudAsrConfigInput,
  type DeepSeekVoiceId,
  type VoiceReadinessSummary,
} from '../engine/light/speech';
import {
  clearSpeechConfig as eraseSpeechConfig,
  loadDeepSeekSpeechKey,
  loadSpeechConfig,
  loadTtsVoice,
  saveDeepSeekSpeechKey,
  saveSpeechConfig as persistSpeechConfig,
  saveTtsVoice,
  type StoredSpeechConfig,
} from '../lib/speechConfig';
import {
  deriveLightProviderRows,
  EMPTY_UNIFIED_PROVIDERS,
  loadUnifiedProviders,
  mergeHostProvidersIntoRegistry,
  removeUnifiedProvider,
  saveUnifiedProviders,
  upsertUnifiedProvider,
  type UnifiedProviderRegistry,
} from '../lib/unifiedProviders';
import { classifyVoiceError, type VoiceFeedback } from '../lib/voiceErrors';
import {
  audioNativeAvailable,
  cancelAudioRecord,
  cancelOfflineAsrDownload,
  cancelSpeechRecognition,
  deleteOfflineAsrModel,
  downloadOfflineAsrModel,
  getOfflineAsrStatus,
  isNativeSpeechAvailable,
  isSpeechDialogAvailable,
  launchSpeechDialog,
  nativeSpeechHttpAvailable,
  nativeStreamingTtsAvailable,
  onAudioPlaybackEnded,
  onAudioPlaybackState,
  onOfflineAsrProgress,
  onSpeechRecognitionEvent,
  playAudioFile,
  requestAudioPermission,
  setOfflineAsrEnabled,
  startAudioRecord,
  startSpeechRecognition,
  stopAudioPlayback,
  stopAudioRecord,
  stopSpeechRecognition,
  streamTtsAndPlayNative,
  synthesizeTtsToFileNative,
  transcribeOfflineAudio,
  uploadAudioMultipartNative,
  writeTempTtsWav,
  type NativeStreamTtsParams,
  type NativeTtsParams,
  type OfflineAsrStatus,
} from '../lib/audio';
import {
  dedupeLinkedRows,
  mergeSessionRows,
  sourceToEngine,
  type SessionRow,
  type SessionSource,
} from './sessionList';
import { reconcileTurns } from './turnReconcile';
import {
  approvalNotifyKeys,
  approvalStableTag,
  dedupeTurnApprovalBlocks,
  isSameApproval,
  upsertApprovalBlockInTurns,
  upsertApprovalMap,
} from './approvalDedupe';
import { isThemeMode, type ThemeMode } from '../ui/theme/presets';
import {
  PLAN_KEPT_RESOLUTION_MARKER,
  buildPlanPrompt,
  classifyPlanModeToolApproval,
  findPendingPlanReviewApproval,
  isWaitingOnlyForPlanReview,
  markSessionNextTurnPlan,
  resolvePlanModePermissionForEngine,
  type PlanModeMatchingToolLike,
} from '../lib/planMode';
import type { AttachmentEngine, AttachmentKind, IntakeSource } from '../lib/attachments/types';
import {
  buildMemoryInjectionBlock,
  createMemoryEntry,
  extractCandidateMemoriesFromTurns,
  MEMORY_CONTEXT_MARKER,
  upsertMemoryEntries,
  wrapUserTextWithMemory,
  type MemoryCandidate,
  type MemoryCategory,
  type MemoryState,
} from '../lib/memoryCore';
import {
  loadPersonalMemory,
  readRawMemoryMarkdown,
  savePersonalMemory,
  writeRawMemoryMarkdown,
} from '../lib/memoryStorage';
import {
  buildActiveSkillSystemDirective,
  buildInstalledSkillsSystemCatalog,
  buildSkillPrompt,
  buildSkillWireTag,
  distillSkillFromSession,
  draftSkillFromNaturalLanguage,
  parseLlmGeneratedSkill,
  stripSkillPrefixFromText,
  type PersonalSkill,
} from '../lib/skillsCore';
import { showToast } from '../lib/uiDialog';
import {
  deletePersonalSkill,
  loadPersonalSkills,
  savePersonalSkill,
} from '../lib/skillsStorage';
import {
  buildMcpAgentTools,
  buildMcpSystemPromptCatalog,
  exportMcpServersForVault,
  MCP_MAX_ENABLED_SERVERS,
  mcpCallTool,
  mcpDiscoverToolsWithFallback,
  mergeImportedMcpServers,
  textTargetsEnabledMcp,
  type McpCallResult,
  type McpServerConfig,
  type McpTransport,
  type VaultMcpServerBackup,
} from '../lib/mcpCore';
import {
  buildMcpOAuthAuthorizeUrl,
  createMcpOAuthPkce,
  createTencentDocsPollSession,
  discoverMcpOAuthMetadata,
  exchangeMcpOAuthCode,
  isTencentDocsMcpUrl,
  MCP_OAUTH_REDIRECT_URI,
  parseMcpOAuthCallback,
  refreshMcpOAuthToken,
  registerMcpOAuthClient,
} from '../lib/mcpOAuthCore';
import {
  buildExtensionManagerTools,
  isExtensionInstallIntent,
} from '../lib/extensionAgentTools';
import {
  loadMcpServers,
  removeMcpServer,
  saveMcpServers,
} from '../lib/mcpStorage';
import {
  appendImportIdFor,
  buildHandoff,
  buildReverseSeedText,
  buildSeedText,
  conversationOriginOf,
  DEFERRED_SEED_USER_DELIMITER,
  detailHasSeedMarker,
  filterAppendTurns,
  findSeedTurnId,
  isConversationReadOnly,
  lastAssistantTextFromDetail,
  lastUserTextFromDetail,
  logicalIdFor,
  mapPresetForTarget,
  mergeDetail,
  normalizeConversationLink,
  physicalIdFor,
  preferredLinks,
  stripSeedTurns,
  turnDetailToHistory,
  unwrapDeferredSeedTurn,
  unwrapDisplayTurns,
  upsertConversationLink,
  type ConversationLease,
  type ConversationLeaseState,
  type ConversationLink,
  type ConversationOrigin,
  type PendingReturn,
} from '../lib/handoff';
import type {
  AccountState,
  Approval,
  Block,
  Capabilities,
  CatalogProvider,
  FileRef,
  HandoffBlockedCall,
  HandoffV1,
  Method,
  ModelChoice,
  ModelOption,
  PermissionOption,
  ProviderModel,
  ProviderProtocol,
  ProviderRow,
  RequestParams,
  RequestResults,
  ApprovalDecision,
  ApprovalResolution,
  SessionDetail,
  SessionMetrics,
  SessionSearchHit,
  SessionSummary,
  TokenUsage,
  Turn,
  TurnMeta,
  Workspace,
  WorkspaceEntry,
} from '../protocol';
import { withApprovalResolution } from '../protocol/qa';
import {
  findRunTurnIndex,
  overlayLiveTurn,
  mergeNearbyTurns,
  normalizeTurns,
  sameBlock,
} from '../protocol/turns';
import {
  clearQueuedFlags,
  hasPendingSteers,
  markPendingSteerQueued,
  removePendingSteer,
  replacePendingSteerTurn,
  stripPendingSteers,
  stripUnconfirmedSteers,
} from '../lib/steer';

/**
 * 待发附件：原生收件落盘后的路径引用 + 分类结果。
 * 1.3 起没有整文件编码 / 回执 id，发消息时直接把 `files: FileRef[]` 交给引擎。
 */
export interface PendingAttachment extends FileRef {
  /** `<hash16>:<name>`，去重键也是 React key */
  id: string;
  kind: AttachmentKind;
  engine: AttachmentEngine;
  /** 只保存路径、不解析内容（PDF / 旧 Office / 音视频 / 未知格式） */
  saveOnly: boolean;
  /** chip 下面那行提示（PDF 暂不解析 / 超过 20MB 只按路径） */
  hint?: string;
  /** 收件中不可发送；1.3 的收件在 append 前就完成，正常都是 ready */
  status: 'ready' | 'reading';
}

/** `+` 面板各类附件的系统选择器 MIME */
const ATTACH_MIME: Record<AttachmentKind, string> = {
  image: 'image/*',
  document: 'application/*',
  file: '*/*',
  video: 'video/*',
  audio: 'audio/*',
};

/** PendingAttachment → 协议里的 FileRef（只发引擎需要的字段） */
function toFileRef(item: PendingAttachment): FileRef {
  return {
    path: item.path,
    relPath: item.relPath,
    name: item.name,
    ...(item.displayName ? { displayName: item.displayName } : {}),
    ...(item.mime ? { mime: item.mime } : {}),
    ...(typeof item.bytes === 'number' ? { bytes: item.bytes } : {}),
    ...(item.hash ? { hash: item.hash } : {}),
  };
}

const LOCAL_DEFAULT_CAPS: Capabilities = {
  protocol: 1,
  host: { id: 'host-real-dsh', name: '本机引擎', kind: 'phone', platform: 'android-arm64', engineVersion: '0.2.1' },
  presets: [
    {
      id: 'standard',
      name: '标准',
      glyph: '标',
      tagline: '宿主预设 · standard（默认）',
      version: 'host',
      builtin: true,
      contract: { tools: [], net: 'allow' },
      modelPolicy: {},
    },
    {
      id: 'minimal',
      name: '精简',
      glyph: '简',
      tagline: '宿主预设 · minimal',
      version: 'host',
      builtin: true,
      contract: { tools: [], net: 'allow' },
      modelPolicy: {},
    },
    {
      id: 'ptc',
      name: 'PTC',
      glyph: 'P',
      tagline: '宿主预设 · ptc',
      version: 'host',
      builtin: true,
      contract: { tools: [], net: 'allow' },
      modelPolicy: {},
    },
    {
      id: 'cordis',
      name: 'Cordis',
      glyph: 'C',
      tagline: '宿主预设 · cordis',
      version: 'host',
      builtin: true,
      contract: { tools: [], net: 'allow' },
      modelPolicy: {},
    },
  ],
  workspaces: [],
  limits: { maxAttachmentMB: 20, maxFetchFileMB: 20 },
  events: ['engine.status', 'session.created', 'session.updated', 'run.started', 'block.appended', 'block.delta', 'block.updated', 'run.finished', 'approval.requested', 'approval.resolved', 'capability.missing', 'account.updated'],
  actions: ['create_session', 'steer', 'stop', 'approve', 'reject'],
};

/** 轻/完整目录的模型 id 可能一个叫 flash、一个叫 deepseek-v4.1-flash */
function modelFamily(id: string): string {
  const value = id.trim().toLowerCase();
  if (value.includes('flash')) return 'flash';
  if (value.includes('reasoner')) return 'reasoner';
  if (value.includes('pro')) return 'pro';
  if (value.includes('chat')) return 'chat';
  return value;
}

/** 选定模型后的默认推理档位：优先保留有效偏好，否则完整模式优先落到 low，轻引擎保留模型默认。 */
function resolveOptionDefaultEffort(
  option: ModelOption | undefined,
  preferred: string | undefined,
  preferLowDefault: boolean,
): string | undefined {
  if (!option) return preferred;
  const efforts = option.efforts ?? [];
  if (preferred && (!efforts.length || efforts.some((entry) => entry.id === preferred))) {
    return preferred;
  }
  if (preferLowDefault && efforts.some((entry) => entry.id === 'low')) {
    return 'low';
  }
  return option.defaultEffort;
}

/** 原生语音能力就绪后（系统 SpeechRecognizer / 录音），全模式（轻/完整/账号/电脑）均可使用语音转文字。 */
export function resolveSpeechSupported(audioNative: boolean): boolean {
  return audioNative;
}

export interface AppState {
  /** 每次变化自增；getSnapshot 靠它换引用来触发重渲染 */
  version: number;
  conn: ConnectionState;
  connDetail?: string;
  url: string;
  /** 宿主打印的六位配对码；空表示宿主没开鉴权 */
  pairCode: string;
  caps: Capabilities | null;
  sessions: SessionSummary[];
  /** 三个来源各自的最近会话缓存：统一下拉列表用 */
  sessionCache: Record<SessionSource, SessionSummary[]>;
  currentId: string | null;
  detail: SessionDetail | null;
  /** 详情页已先推入、正文还在后台拉取（转场期间显示骨架） */
  detailLoading: boolean;
  approvals: Record<string, Approval>;
  error: string | null;
  busy: boolean;
  /** 首页输入框当前选中的锦囊 */
  draftPresetId: string | null;
  /** 当前页面：主界面 / 设置 / 文件 / 搜索 / 工作区 / 终端 / 插件 */
  view: 'main' | 'settings' | 'files' | 'search' | 'workspace' | 'terminal' | 'plugins';
  /** 从设置进入工作区子页时记录返回目标；null = 回主界面 */
  viewReturn: 'main' | 'settings' | null;
  /** 模型凭据状态（ref -> 是否已配置） */
  credentials: Record<string, { configured: boolean; writable: boolean }>;
  /** 宿主可用的模型 */
  models: ModelOption[];
  /** 宿主的默认模型（会话没选过时用它） */
  defaultModel?: ModelChoice;
  /** 用户最近一次在完整引擎里选的 provider/model/effort；轻引擎刷新模型时不覆盖 */
  fullModelPreference?: ModelChoice;
  /** 模型选择面板是否打开 */
  modelSheetOpen: boolean;
  /** 宿主支持的权限预设 */
  permissions: PermissionOption[];
  /** 宿主默认权限预设 */
  defaultPermission?: string;
  /** 这台设备的配对密钥（配对成功后自动存下来） */
  deviceKey: string | null;
  /** 最近一次远程宿主（M3.2）：用于断线后重连和离线提示 */
  remoteHost: { url: string; name: string; hostId: string; lastSeenAt: number } | null;
  /** 宿主注册过的工作区（当前连接源） */
  workspaces: Workspace[];
  /** 三个来源各自的工作区缓存，抽屉按 tab 展示 */
  workspaceCache: Record<SessionSource, Workspace[]>;
  /** 已上传或暂存、等着跟下一条消息一起发的附件 */
  pendingAttachments: PendingAttachment[];
  /** Android 14+ 刚捕获到的系统截屏提示，短时浮在输入框上方 */
  recentScreenshot: CapturedScreenshot | null;
  /** 是否打开连接/诊断面板（本机模式下默认不挡首屏，直接进主页） */
  connectModalOpen: boolean;
  /** 内置浏览器打开的 URL，为 null 时关闭 */
  inAppBrowserUrl: string | null;
  /** 应用内 HTML 实时预览载荷，为 null 时关闭 */
  htmlPreview: HtmlPreviewPayload | null;
  /** DeepSeek 账号（未登录 / 已存凭据，含正在进行的登录尝试） */
  account: AccountState | null;
  /** 轻引擎自己发起的 DeepSeek 登录（内置 WebView 授权） */
  accountAuth: {
    authorizeUrl: string;
    authorizeId: string;
    verifier: string;
    state: string;
    redirectUri: string;
    expiresAt: number;
  } | null;
  /** 远程 MCP 一键 OAuth 2.1 / 腾讯文档微信自动轮询授权会话 */
  mcpOAuth: {
    mode: 'oauth-webview' | 'tencent-docs-poll';
    serverId: string;
    serverName: string;
    serverUrl: string;
    transport: McpTransport;
    enableOnSuccess: boolean;
    authorizeUrl: string;
    redirectUri?: string;
    state?: string;
    codeVerifier?: string;
    issuer?: string;
    tokenEndpoint?: string;
    clientId?: string;
    clientSecret?: string;
    scope?: string;
    resource?: string;
    pollCode?: string;
    exchanging?: boolean;
    statusMessage?: string | null;
    error?: string | null;
  } | null;
  /** 宿主上配置的模型提供商（自定义渠道） */
  providers: ProviderRow[];
  /** 内置提供商目录（第三方） */
  providerCatalog: CatalogProvider[];
  /** 从系统分享菜单进来的文字（冷启动/回前台读一次；文件已落 uploads 直接进 pendingAttachments） */
  pendingShare: { text?: string } | null;
  /** 原生收件进行中（读取大文件时禁用发送） */
  attaching: boolean;
  /** 当前活跃流的最近真实事件时间（ms），供 UI 显示准确的等待时长，回前台不归零 */
  lastStreamActivityAt: number;
  /** 本机引擎（原生宿主服务）的状态；null 表示这台设备不支持 */
  host: HostStatus | null;
  /** 本机引擎最近日志 */
  hostLogs: string[];
  /** 覆盖用的启动命令（空 = 用 Kotlin 里的默认值） */
  hostEngineCmd: string;
  hostBridgeCmd: string;
  /** 当前连的是哪种引擎：另一台电脑 / 本机 proot / 本机轻引擎 */
  engineKind: 'remote' | 'proot' | 'light' | null;
  /** EngineManager 快照：默认轻引擎，完整引擎按需切换 */
  engine: EngineSnapshot;
  /** 本地执行能力模块租约与按需卸载状态（迈向单一统一模式） */
  fullModule: FullModuleSnapshot;
  /** 预热档位：触发式（默认）/ 智能 / 常备，持久化在 ui-cache */
  prewarmTier: PrewarmTier;
  /** 轻引擎配置页是否打开（HomeScreen 的「配置轻引擎」入口） */
  lightSetupOpen: boolean;
  /** 设置页直接落到的二级页；null = 设置首页 */
  settingsRoute:
    | 'account'
    | 'credentials'
    | 'providers'
    | 'voice'
    | 'engine'
    | 'light'
    | 'vault'
    | 'memory'
    | 'skills'
    | 'mcp'
    | 'diagnostics'
    | null;
  /** Stage 1：个人长期记忆（workspace/MEMORY.md） */
  memory: MemoryState;
  /** Stage 1：个人技能库（workspace/skills/<slug>/SKILL.md） */
  skills: PersonalSkill[];
  /** WorkBuddy 风格：输入框当前挂载的待发技能胶囊 */
  activeSkill: PersonalSkill | null;
  /** Stage 2：移动端 MCP Server 列表 */
  mcpServers: McpServerConfig[];
  /** 是否从首页/抽屉直达二级设置页；为 true 时返回直接退回首页而非设置主页 */
  settingsDirectEntry: boolean;
  /** 当前详情是另一个引擎的只读副本；null = 可发送 */
  detailReadOnlyEngine: 'light' | 'full' | null;
  /** 新会话要用的工作区（抽屉里选择） */
  draftWorkspaceId: string | null;
  /** 工作区置顶 / 分组 / 排序 / 手动顺序（UI cache + Vault meta） */
  workspaceMeta: WorkspaceMetaState;
  /**
   * 一条逻辑会话 → 两个物理会话的映射（1.4）。
   * 列表只显示 lightSessionId；fullSessionId 的会话被隐藏。
   */
  links: ConversationLink[];
  /** 会话级引擎 pin：用户点「留在轻引擎」后，这一条会话不再自动切 */
  sessionPins: Record<string, 'light' | 'full'>;
  /** U6 文件夹：逻辑会话 id → 文件夹名（UI cache，仅本机） */
  sessionFolders: Record<string, string>;
  /** 全局自动路由（默认 true），持久化在 ui-cache */
  autoRoute: boolean;
  /** 显式允许完整引擎自动批准命令（默认关，仅本机 proot） */
  autoApproveCommands: boolean;
  /** 切后台或锁屏时拉起前台保活通知与原生 SSE，防止任务中断（设置页可关闭） */
  backgroundKeepalive: boolean;
  /** 完成的回合默认收起思考/工具过程（外观设置，持久化在 UI cache） */
  collapseProcess: boolean;
  /** U7 对话字号倍率：1 / 1.15 / 1.3（持久化在 UI cache） */
  chatFontScale: number;
  /** U7 主题：跟随系统 / 浅色 / 深色（持久化在 UI cache） */
  themeMode: ThemeMode;
  /** WorkBuddy 风格顶部下滑通知 */
  inAppNotice: InAppNotice | null;
  /** 桌面小组件 / 快捷入口唤起首页并要求自动聚焦输入框时递增 */
  composerFocusNonce: number;
  /** 桌宠轮盘触发「语音速记」时递增 */
  composerVoiceNonce: number;
  /** 电脑宿主托管的手机 Vault 会话条目数 */
  remoteVaultCount: number;
  /** 语音输入能力是否就绪（Android 原生全模式可用，不再卡 API Key） */
  speechSupported: boolean;
  recordingVoice: boolean;
  transcribingVoice: boolean;
  voicePartialText: string;
  voiceResult: { seq: number; text: string } | null;
  voiceHint: string | null;
  speechConfig: { baseURL: string; model: string; hasApiKey: boolean } | null;
  offlineAsrStatus: OfflineAsrStatus | null;
  speakingTurnId: string | null;
  /** 朗读三态：idle 未朗读 / loading 正在合成缓冲 / playing 正在出声播放 */
  speakingPhase: 'idle' | 'loading' | 'playing';
  /** DeepSeek 官方 TTS 音色（女声 stella / 男声 tide） */
  ttsVoice: DeepSeekVoiceId;
  /** 本机是否已持有可用于全模式对话及 TTS 朗读的 DeepSeek sk-... 密钥 */
  hasDeepSeekKey: boolean;
  /** 未配置 DeepSeek Key 时点击朗读弹出的温和引导弹窗 */
  ttsSetupModalOpen: boolean;
  /** 结构化语音反馈（替代生硬红条与英文网络报错） */
  voiceFeedback: VoiceFeedback | null;
  /** 当前生效的语音输入与朗读链路总览 */
  voiceReadiness: VoiceReadinessSummary;
}

export interface InAppNotice {
  id: string;
  kind: 'done' | 'approval' | 'error';
  title: string;
  body: string;
  sessionId: string;
  engine: 'light' | 'full';
  createdAt: number;
}

/**
 * 默认连哪儿。
 *
 * 这台设备自己能起引擎（原生构建）时，桥就在本机 8788——开机即用的那条路；
 * Expo Go / web 没有本机宿主，退回电脑上跑桥的局域网地址。
 */
const DEFAULT_URL = '';

/** 完整引擎（proot）固定连本机桥，不能用最近一次远程地址 */
const LOCAL_WS_URL = 'ws://127.0.0.1:8788/ws';

/** 从本机完整引擎日志中提取最后一次打印的 6 位配对码（兼容 `配对码 123456` 与 `配对码 : 123456`） */
export function extractPairCodeFromLogs(logs: readonly string[]): string {
  const text = logs.join('\n');
  const re = /配对码\s*[:：]?\s*(\d{6})/g;
  let last = '';
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    if (m[1]) last = m[1];
  }
  return last;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 给 WebSocket 连接加超时：127.0.0.1 上没进程时 RN/Node 的 onclose 不一定会来 */
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

const PROOT_CONNECT_TIMEOUT_MS = 20_000;

type Listener = () => void;

/**
 * EngineManager 的副作用依赖。
 * 默认全部用真实现；单测/特殊宿主可以注入假实现（可选）。
 */
export interface EngineDeps {
  hostAvailable: boolean;
  hostStatus: () => Promise<HostStatus | null>;
  startHost: (options?: { engineCmd?: string; bridgeCmd?: string; port?: number }) => Promise<boolean>;
  stopHost: () => Promise<boolean>;
  deviceConditions: () => Promise<DeviceConditions | null>;
  setRunActive: (active: boolean) => void | Promise<unknown>;
  loadLightConfig: () => Promise<LightEngineSetup | null>;
  /** 用户是否选过「先用完整模式」；没有配置时用它决定冷启动直接起 proot */
  loadLightSetupSkipped: () => Promise<boolean>;
  now: () => number;
}

/**
 * Handoff 的副作用依赖。
 * 生产环境全走真实现；单测注入假 client / 假切换，验证 create/send/rollback 顺序。
 */
export interface HandoffDeps {
  requestLight?<M extends Method>(method: M, params: RequestParams[M]): Promise<RequestResults[M]>;
  requestFull?<M extends Method>(method: M, params: RequestParams[M]): Promise<RequestResults[M]>;
  switchToFull?(): Promise<boolean>;
  switchToLight?(): Promise<boolean>;
  now?(): number;
}

/** 语音输入/转写依赖（测试可注入假实现，验证 云端 -> 离线 -> 系统 路由） */
export interface VoiceDeps {
  requestAudioPermission: () => Promise<boolean>;
  startAudioRecord: () => Promise<boolean>;
  stopAudioRecord: () => Promise<{ uri: string; bytes: number; durationMs: number } | null>;
  cancelAudioRecord: () => Promise<boolean>;
  getOfflineAsrStatus: () => Promise<OfflineAsrStatus | null>;
  downloadOfflineAsrModel: () => Promise<boolean>;
  cancelOfflineAsrDownload: () => Promise<boolean>;
  deleteOfflineAsrModel: () => Promise<boolean>;
  setOfflineAsrEnabled: (enabled: boolean) => Promise<boolean>;
  transcribeOfflineAudio: (fileUri: string) => Promise<string>;
  isSpeechDialogAvailable: () => Promise<boolean>;
  launchSpeechDialog: (locale?: string) => Promise<{ text: string; cancelled: boolean } | null>;
  isNativeSpeechAvailable: () => Promise<boolean>;
  startSpeechRecognition: (locale?: string) => Promise<boolean>;
  stopSpeechRecognition: () => Promise<{ text: string } | null>;
  cancelSpeechRecognition: () => Promise<boolean>;
  transcribeCloudAsr: (input: CloudAsrConfigInput, fileUri: string) => Promise<string>;
  nativeStreamingTtsAvailable: boolean;
  nativeSpeechHttpAvailable: boolean;
  streamTtsAndPlay: (params: NativeStreamTtsParams) => Promise<boolean>;
  synthesizeTtsToFile: (params: NativeTtsParams) => Promise<string>;
  synthesizeSpeech: (input: CloudAsrConfigInput, text: string, voiceId: DeepSeekVoiceId) => Promise<Uint8Array>;
  writeTempTtsWav: (bytes: Uint8Array, turnId: string) => Promise<string>;
  playAudioFile: (uri: string) => Promise<boolean>;
  stopAudioPlayback: () => Promise<boolean>;
}

/** 交接结果：只有 before-seed 的失败可以安全降级回轻引擎重发 */
export interface HandoffOutcome {
  ok: boolean;
  stage: 'before-seed' | 'seed-sent' | 'linked';
  error?: string;
}

/** 一次交接的输入；预路由和能力门共用 */
export interface BeginHandoffInput {
  logicalId: string;
  reason: string;
  userText: string;
  assistantText?: string;
  missing?: string[];
  blockedCallIds?: string[];
  files?: FileRef[];
  /** 能力卡 block id，成功后回填 handed_off */
  blockId?: string;
  /** F8：proot 里跑 bash 需要 danger-full-access，能力卡确认后为 true */
  escalate?: boolean;
  title?: string;
  /**
   * 延迟注入交接上下文（Lazy Seed）：仅切换并建立本地运行环境关联会话，
   * 不立即调用 sessions.send 自动执行；等用户发出下一条新消息时再拼入上下文。
   */
  deferSeed?: boolean;
  /** 是否在交接成功后将当前会话钉选在本地运行环境（如用户手动 /local 或点击横幅切换） */
  pinFull?: boolean;
}

/** 列表/会话事件说这一轮已经结束，但 detail 里还挂着 streaming 时，把它收口 */
function finalizeDetailTurn(detail: SessionDetail, at?: number): SessionDetail {
  // 宿主已经说空闲：没等到权威 user turn 的乐观插话不能被缓存进下一轮；
  // 已排队的下一轮保留，等它自己的 run.started / 权威 user turn 收口。
  let turns = stripUnconfirmedSteers(detail.turns);
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = turns[i]!;
    if (t.role !== 'assistant') continue;
    if (t.status !== 'streaming') break;
    const duration =
      t.meta?.durationMs ??
      (at && t.createdAt && at > t.createdAt && at - t.createdAt < 6 * 60 * 60 * 1000
        ? at - t.createdAt
        : undefined);
    turns = turns.slice();
    turns[i] = {
      ...t,
      status: 'done',
      meta: {
        ...t.meta,
        ...(duration ? { durationMs: duration, steps: t.meta?.steps ?? t.blocks.length } : {}),
      },
    };
    break;
  }
  return turns === detail.turns ? detail : { ...detail, turns };
}

export class Store {
  /** 流式增量按节流窗口合批提交，降低全树重渲染频率同时保留首字低延迟 */
  private pendingDelta = new Map<string, string[]>();
  private deltaScheduled = false;
  private deltaTimer: ReturnType<typeof setTimeout> | null = null;
  private deltaFrame: number | null = null;
  private lastDeltaFlushAt = 0;
  /** 客户端兜底计时：宿主没带 durationMs 时，run.started 到 run.finished 的耗时 */
  private runStartedAt: number | null = null;
  /** 当前会话在跑的 run；插话后的新 run 先到时，旧 run 的 finished 不能把界面收成 idle */
  private activeRun: { sessionId: string; runId?: string } | null = null;
  /** 本地乐观插话序号：同一毫秒发两条也要有唯一 id */
  private steerSeq = 0;
  /**
   * steer 失败 → sessions.send 排队成功的逻辑会话。
   * 标记期间不允许自动回轻：排队消息会在完整引擎里跑，轻侧还看不到。
   */
  private queuedNextRounds = new Set<string>();
  /** 排队后观察到的下一轮 runId；这一轮 run.finished 后才解除排队保护 */
  private queuedRunIds = new Map<string, string>();
  /** 退出会话时留住 detail，重进时把 live 回合并回去，避免 history + live 两份 */
  private detailCache = new Map<string, SessionDetail>();
  /** 会话打开序列号，防止快速切换会话时后发的 sessions.get 被先发的覆盖 */
  private openSessionSeq = 0;
  /** 列表 preview 限流，避免每 token 都重建 sessions */
  private lastSessionPreviewAt = 0;
  /** UI 缓存持久化防抖定时器，防止每轮开始/结束同步 JSON.stringify 阻塞主线程 */
  private uiCachePersistTimer: ReturnType<typeof setTimeout> | null = null;

  private state: AppState = {
    version: 0,
    conn: 'idle',
    url: DEFAULT_URL,
    pairCode: '',
    caps: hostAvailable ? LOCAL_DEFAULT_CAPS : null,
    sessions: [],
    sessionCache: { 'phone-light': [], 'phone-proot': [], computer: [] },
    currentId: null,
    detail: null,
    detailLoading: false,
    approvals: {},
    error: null,
    busy: false,
    draftPresetId: hostAvailable ? 'standard' : null,
    view: 'main',
    viewReturn: null,
    credentials: {},
    models: [],
    defaultModel: undefined,
    fullModelPreference: undefined,
    permissions: [],
    defaultPermission: undefined,
    deviceKey: null,
    remoteHost: null,
    workspaces: [],
    workspaceCache: { 'phone-light': [], 'phone-proot': [], computer: [] },
    pendingAttachments: [],
    recentScreenshot: null,
    connectModalOpen: false,
    inAppBrowserUrl: null,
    htmlPreview: null,
    account: null,
    accountAuth: null,
    mcpOAuth: null,
    providers: [],
    providerCatalog: [],
    pendingShare: null,
    attaching: false,
    lastStreamActivityAt: 0,
    host: null,
    hostLogs: [],
    hostEngineCmd: '',
    hostBridgeCmd: '',
    modelSheetOpen: false,
    engineKind: null,
    engine: initialEngineState,
    fullModule: createFullModuleState(),
    prewarmTier: initialEngineState.tier,
    lightSetupOpen: false,
    settingsRoute: null,
    memory: { enabled: true, entries: [] },
    skills: [],
    activeSkill: null,
    mcpServers: [],
    settingsDirectEntry: false,
    detailReadOnlyEngine: null,
    draftWorkspaceId: null,
    workspaceMeta: DEFAULT_WORKSPACE_META,
    links: [],
    sessionPins: {},
    sessionFolders: {},
    autoRoute: true,
    autoApproveCommands: false,
    backgroundKeepalive: true,
    collapseProcess: true,
    chatFontScale: 1,
    themeMode: 'system',
    inAppNotice: null,
    composerFocusNonce: 0,
    composerVoiceNonce: 0,
    remoteVaultCount: 0,
    speechSupported: resolveSpeechSupported(audioNativeAvailable),
    recordingVoice: false,
    transcribingVoice: false,
    voicePartialText: '',
    voiceResult: null,
    voiceHint: null,
    speechConfig: null,
    offlineAsrStatus: null,
    speakingTurnId: null,
    speakingPhase: 'idle',
    ttsVoice: 'stella',
    hasDeepSeekKey: false,
    ttsSetupModalOpen: false,
    voiceFeedback: null,
    voiceReadiness: computeVoiceReadiness(null, null, 'stella'),
  };

  private readonly engineDeps: EngineDeps;
  private readonly handoffDeps: HandoffDeps;
  /** 同一时刻只允许一次交接；并发调用复用同一个 promise（避免重复 create） */
  private handoffInFlight: Promise<boolean> | null = null;
  /** beginHandoff 内部阶段，供 continueCurrentInFull 判断能否安全降级 */
  private lastHandoffStage: HandoffOutcome['stage'] = 'before-seed';
  /** 轻引擎侧的原始 detail，交接后 mergeDetail 要用 */
  private readonly baseDetails = new Map<string, SessionDetail>();
  /** 「在电脑继续」尚未发出首条提问前的待注入上下文（避免空跑一轮扣费） */
  private readonly pendingRemoteSeeds = new Map<string, string>();
  /** 延迟注入的本地运行环境交接上下文（fullSessionId -> seedText），避免纯切换时自动重跑上一轮 */
  private readonly pendingFullSeeds = new Map<string, string>();
  /** 已注入过长期记忆前缀的逻辑会话 id，避免同一会话每轮重复注入 */
  private readonly memoryInjectedSessions = new Set<string>();
  /** 客户端侧非轻引擎会话已自动提炼的用户轮次水位（sessionId -> userTurnCount） */
  private readonly distilledSessionCounts = new Map<string, number>();
  private mcpServersLoadedOnce = false;
  /** 从聊天页一键沉淀技能跳转 SkillsScreen 时暂存的草稿 */
  private pendingSkillDraft: PersonalSkill | null = null;
  private autoBackupTimer: ReturnType<typeof setTimeout> | null = null;
  private lastEventSeq = 0;
  private lastProgressPushAt = 0;
  private lastStreamActivityAt = 0;
  private lastStallSyncAt = 0;
  private runReconcilePolling = false;
  private runReconcileTimer: ReturnType<typeof setInterval> | null = null;
  private stopRunUnsubscribe: (() => void) | null = null;
  private audioEndUnsubscribe: (() => void) | null = null;
  private audioStateUnsubscribe: (() => void) | null = null;
  private offlineAsrUnsubscribe: (() => void) | null = null;
  private ttsEpoch = 0;
  private readonly voiceDeps: VoiceDeps;

  constructor(
    engineDeps: Partial<EngineDeps> = {},
    handoffDeps: Partial<HandoffDeps> = {},
    voiceDeps: Partial<VoiceDeps> = {},
  ) {
    this.engineDeps = {
      hostAvailable,
      hostStatus,
      startHost,
      stopHost,
      deviceConditions: hostDeviceConditions,
      setRunActive: setNativeHostRunActive,
      loadLightConfig,
      loadLightSetupSkipped,
      now: () => Date.now(),
      ...engineDeps,
    };
    this.handoffDeps = handoffDeps;
    this.voiceDeps = {
      requestAudioPermission,
      startAudioRecord,
      stopAudioRecord,
      cancelAudioRecord,
      getOfflineAsrStatus,
      downloadOfflineAsrModel,
      cancelOfflineAsrDownload,
      deleteOfflineAsrModel,
      setOfflineAsrEnabled,
      transcribeOfflineAudio,
      isSpeechDialogAvailable,
      launchSpeechDialog,
      isNativeSpeechAvailable,
      startSpeechRecognition,
      stopSpeechRecognition,
      cancelSpeechRecognition,
      transcribeCloudAsr: (input, uri) =>
        transcribeAudioWithCloudAsr(input, uri, {
          ...(nativeSpeechHttpAvailable ? { nativeUpload: uploadAudioMultipartNative } : {}),
        }),
      nativeStreamingTtsAvailable,
      nativeSpeechHttpAvailable,
      streamTtsAndPlay: streamTtsAndPlayNative,
      synthesizeTtsToFile: synthesizeTtsToFileNative,
      synthesizeSpeech: (input, text, voiceId) =>
        synthesizeSpeechWithDeepSeek(input, text, { voiceId }),
      writeTempTtsWav,
      playAudioFile,
      stopAudioPlayback,
      ...voiceDeps,
    };
    this.stopRunUnsubscribe = onHostStopRunRequest(() => {
      void this.stop();
    });
    this.audioEndUnsubscribe = onAudioPlaybackEnded(() => {
      if (this.state.speakingTurnId || this.state.speakingPhase !== 'idle') {
        this.patch({ speakingTurnId: null, speakingPhase: 'idle' });
      }
    });
    this.audioStateUnsubscribe = onAudioPlaybackState((evt) => {
      if (evt.state === 'playing') {
        if (this.state.speakingTurnId && (!evt.turnId || evt.turnId === this.state.speakingTurnId)) {
          if (this.state.speakingPhase !== 'playing') {
            this.patch({ speakingPhase: 'playing' });
          }
        }
      } else if (evt.state === 'ended') {
        if (this.state.speakingTurnId && (!evt.turnId || evt.turnId === this.state.speakingTurnId)) {
          this.patch({ speakingTurnId: null, speakingPhase: 'idle' });
        }
      }
    });
    this.offlineAsrUnsubscribe = onOfflineAsrProgress((status) => {
      this.patch({ offlineAsrStatus: status });
      this.refreshVoiceState();
    });
  }

  private listeners = new Set<Listener>();
  private client: EngineTransport | null = null;
  /** 轻引擎实例：断开时要一起关掉（否则后台还在跑） */
  private lightHost: LightHost | null = null;
  /** 已经交给浏览器的登录尝试 id：同一次尝试只开一个标签页 */
  private openedAttemptId: string | null = null;
  /**
   * 这次登录是不是**用户在本机点的**。
   *
   * 桥会把所有客户端的账号事件广播过来；不开这个开关的话，别的设备（或调试探针）
   * 发起的尝试也会被这台手机打开 —— 用户点到已经取消/过期的链接就会看到"授权失败"。
   */
  private pendingSignIn = false;
  /** 这次登录是不是我们打开的 App 内置浏览器：登录成功后自动关掉 */
  private authBrowserOpened = false;
  /** 已经弹过通知的审批，避免重连/重放时重复打扰 */
  private notifiedApprovals = new Set<string>();
  /** 计划模式自动静默放行/拒绝的审批 ID，避免插卡、通知与回执闪烁 */
  private silentApprovalIds = new Set<string>();
  /** 当前处于计划模式的会话集合（含逻辑 ID 与物理 ID），避免 session.updated 或 pending 态短暂冲掉 */
  private planModeSessions = new Set<string>();
  /**
   * 已显式批准执行或主动退出的计划模式会话守卫：
   * DSH 在 exit_plan_mode 批准后直到下一个 pre-step 前仍会短暂推送 { active: true, pending: true }，
   * 守卫确保批准瞬间立刻恢复正常审批卡流程，绝不被旧态或退出过渡态误伤为静默拦截写操作。
   */
  private planModeExplicitlyExited = new Set<string>();
  /** 计划模式下 $events 早于 session/follow 到达时的短窗缓冲，等 tool/call 到齐再判定静默放行或拦写 */
  private pendingPlanApprovals = new Map<
    string,
    { approval: Approval; timer: ReturnType<typeof setTimeout> }
  >();

  /* ------------------------ EngineManager 内部状态 ------------------------ */
  private engineStarted = false;
  /** 冷启动初始化只跑一次；深链要等它结束再切引擎，避免和 BOOT 抢链路 */
  private engineStartInFlight: Promise<void> | null = null;
  /** 同一时刻只跑一次 warm；切换/智能预热都走它 */
  private warming: Promise<boolean> | null = null;
  /** 同一时刻只跑一次完整引擎握手（状态轮询和 warm 循环可能同时触发） */
  private connectingLocal: Promise<boolean> | null = null;
  private statusTimer: ReturnType<typeof setInterval> | null = null;
  private idleTimer: ReturnType<typeof setInterval> | null = null;
  /** 本地执行能力模块租约归零后的短冷却卸载定时器（120s 无新需求自动卸载 proot） */
  private fullModuleUnmountTimer: ReturnType<typeof setTimeout> | null = null;
  private statusPolling = false;
  private hostDeadTicks = 0;
  /** attach 时不要自动打开旧会话（切换引擎后旧会话只读） */
  private suppressAutoOpen = false;
  /** 用过一次完整引擎后默认热备 proot，避免每次临时切换都重新冷启动 */
  private keepFullWarm = false;
  /** 在途的自动回轻：逻辑会话 id → attemptId（手动切引擎/新回合开始时作废） */
  private autoReturnInFlight = new Map<string, string>();
  /** 自动回轻的互斥锁：同一会话同时只跑一个 attempt（取消不等它结束，但不能再起一个） */
  private autoReturnActive = new Set<string>();
  /** 交接还没收口时到达的 run.finished：等 beginHandoff 结束后再自动回轻 */
  private deferredAutoReturn = new Map<string, string>();
  /** 自动回轻自己发起的 switchEngine：不要把它当成"用户手动切走"取消掉 */
  private autoReturnSwitching = false;
  /** 最近一次轻引擎配置；没配置时是 null，界面给「配置轻引擎」入口 */
  private lightSetup: LightEngineSetup | null = null;
  /** 手机端统一模型提供商注册表（快速模式 / 本机完整模式共用，保证列表与数量严格一致） */
  private unifiedProviders: UnifiedProviderRegistry = { ...EMPTY_UNIFIED_PROVIDERS };
  private unifiedProvidersLoaded = false;

  /* ------------------------------------------------------------ */

  subscribe = (fn: Listener): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = (): AppState => this.state;

  private now(): number {
    return this.engineDeps.now();
  }

  /**
   * 所有状态修改都从这里走：顺便把 busy / 待审批数量同步进 engine 快照，
   * 这样切换守卫永远看到一致的数据。
   */
  private patch(next: Partial<AppState>): void {
    const merged: AppState = { ...this.state, ...next };
    const speechReady = resolveSpeechSupported(audioNativeAvailable);
    if (merged.speechSupported !== speechReady) {
      merged.speechSupported = speechReady;
    }
    const sync = reduceEngine(merged.engine, {
      type: 'SET_BUSY',
      busy: merged.busy,
      pendingApprovals: Object.keys(merged.approvals).length,
      now: this.now(),
    });
    if (sync.state !== merged.engine) merged.engine = sync.state;
    this.state = { ...merged, version: this.state.version + 1 };
    for (const fn of this.listeners) fn();
  }

  /** 交给 reducer 决定，再把 effects 交给调用方按顺序执行 */
  private emitEngine(event: EngineEvent): EngineEffect[] {
    const step = reduceEngine(this.state.engine, event);
    const next: Partial<AppState> = {};
    if (step.state !== this.state.engine) {
      next.engine = step.state;
      next.prewarmTier = step.state.tier;
    }
    // 宿主状态同时镜像到 AppState.host / pairCode（LaunchOverlay / Settings / 配对都要用）
    if (event.type === 'HOST_STATUS') {
      next.host = event.host;
      if (event.host.pairCode && event.host.pairCode !== this.state.pairCode) {
        next.pairCode = event.host.pairCode;
      }
    }
    if (Object.keys(next).length > 0) this.patch(next);
    this.ensureStatusWatcher();
    return step.effects;
  }

  private async runEngineEffects(effects: EngineEffect[]): Promise<void> {
    for (const effect of effects) {
      switch (effect) {
        case 'connect-light':
          await this.connectLightEffect();
          break;
        case 'warm-host':
          await this.warmLocalHost();
          break;
        case 'connect-proot':
          await this.connectLocal();
          break;
        case 'stop-host': {
          // 默认不把 Proot 长期热驻留：切回轻引擎且没有活跃回合时停掉，
          // 否则 node/dsh + 桥会一直占几百 MB。用户把预热档位设成「常备」才保留。
          const active =
            this.state.busy ||
            this.state.detail?.status === 'running' ||
            this.state.detail?.status === 'waiting_approval';
          if (this.state.engine.tier === 'always' || active || this.keepFullWarm) {
            // 保持热驻留，不杀 Proot：已用过完整引擎后默认热备，避免每次切换冷启动
          } else {
            await this.stopHostEffect();
          }
          break;
        }
        case 'report':
          break;
      }
    }
  }

  private scheduleDeltaFlush(): void {
    if (isAppBackgrounded()) {
      // Android 退后台后 RN 暂停 requestAnimationFrame 与 setTimeout，
      // 挂异步回调会导致 deltaScheduled 一直停在 true 锁死后续流式上屏；
      // 后台改为按 250ms 节流直接合并进状态，切回前台与 run.finished 时再兜底全量刷出。
      const now = Date.now();
      if (now - this.lastDeltaFlushAt >= 250) {
        this.lastDeltaFlushAt = now;
        this.flushDeltas();
      }
      return;
    }
    if (this.deltaScheduled) return;
    this.deltaScheduled = true;
    const run = (): void => {
      this.deltaScheduled = false;
      this.deltaTimer = null;
      this.deltaFrame = null;
      this.lastDeltaFlushAt = Date.now();
      this.flushDeltas();
    };
    const elapsed = Date.now() - this.lastDeltaFlushAt;
    // 首包及安静期后首帧即刻响应（<16ms TTFT）；持续流式期间按 ~56ms (~18fps) 合并词组批次，
    // 贴近 Antigravity 从容节奏，配合 360ms 原地柔光淡入避免高频微颤。
    if (elapsed >= 56) {
      if (typeof requestAnimationFrame === 'function') {
        this.deltaFrame = requestAnimationFrame(run);
      } else {
        this.deltaTimer = setTimeout(run, 0);
      }
    } else {
      this.deltaTimer = setTimeout(run, 56 - elapsed);
    }
  }

  /** 清空待刷新的流式增量缓冲（当权威完整块或 sessions.get 已覆盖时调用，防止尾部重复拼接） */
  private clearPendingDeltas(): void {
    if (this.deltaTimer !== null) {
      clearTimeout(this.deltaTimer);
      this.deltaTimer = null;
    }
    if (this.deltaFrame !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.deltaFrame);
      this.deltaFrame = null;
    }
    this.deltaScheduled = false;
    this.pendingDelta.clear();
  }

  /** 清除某个权威 turn 中已包含 block 的待刷新增量，防止 block.appended 后 run.finished 再把尾部 delta 拼一次 */
  private clearPendingDeltasForTurn(turn: Turn): void {
    if (this.pendingDelta.size === 0) return;
    for (const block of turn.blocks) {
      this.pendingDelta.delete(block.id);
    }
    if (this.pendingDelta.size === 0) {
      this.clearPendingDeltas();
    }
  }

  /**
   * 把攒下的流式增量一次性拼进 block。
   * 只替换活跃 turn/block 的引用，历史块保持原引用供 React.memo 跳过。
   */
  private flushDeltas(): void {
    if (this.deltaTimer !== null) {
      clearTimeout(this.deltaTimer);
      this.deltaTimer = null;
    }
    if (this.deltaFrame !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.deltaFrame);
      this.deltaFrame = null;
    }
    this.deltaScheduled = false;
    if (this.pendingDelta.size === 0) return;
    const pending = this.pendingDelta;
    this.pendingDelta = new Map();
    const detail = this.state.detail;
    if (!detail) return;

    let turns = detail.turns;
    let activeIndex = -1;
    for (let i = turns.length - 1; i >= 0; i--) {
      const t = turns[i]!;
      if (t.role === 'assistant' && t.status === 'streaming') {
        activeIndex = i;
        break;
      }
    }
    if (activeIndex < 0) {
      for (let i = turns.length - 1; i >= 0; i--) {
        if (turns[i]!.role === 'assistant') {
          activeIndex = i;
          break;
        }
      }
    }

    // 先只处理活跃回合：流式热路径不再扫全部历史 block
    if (activeIndex >= 0) {
      const turn = turns[activeIndex]!;
      let blocks = turn.blocks;
      for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
        const block = blocks[blockIndex]!;
        const chunks = pending.get(block.id);
        if (!chunks || chunks.length === 0) continue;
        if (block.kind !== 'text' && block.kind !== 'thinking') continue;
        let text = block.text + chunks.join('');
        if (block.kind === 'thinking' && text.length > 28000) {
          text = '…' + text.slice(-24000);
        }
        if (blocks === turn.blocks) blocks = turn.blocks.slice();
        blocks[blockIndex] = { ...block, text };
        pending.delete(block.id);
      }
      if (blocks !== turn.blocks) {
        turns = turns.slice();
        turns[activeIndex] = { ...turn, blocks };
      }
    }

    // 迟到/跨回合的 delta 才回退到全表扫描
    if (pending.size > 0) {
      for (let turnIndex = 0; turnIndex < turns.length; turnIndex += 1) {
        if (turnIndex === activeIndex) continue;
        const turn = turns[turnIndex]!;
        let blocks = turn.blocks;
        for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
          const block = blocks[blockIndex]!;
          const chunks = pending.get(block.id);
          if (!chunks || chunks.length === 0) continue;
          if (block.kind !== 'text' && block.kind !== 'thinking') continue;
          let text = block.text + chunks.join('');
          if (block.kind === 'thinking' && text.length > 28000) {
            text = '…' + text.slice(-24000);
          }
          if (blocks === turn.blocks) blocks = turn.blocks.slice();
          blocks[blockIndex] = { ...block, text };
        }
        if (blocks !== turn.blocks) {
          if (turns === detail.turns) turns = detail.turns.slice();
          turns[turnIndex] = { ...turn, blocks };
        }
      }
      pending.clear();
    }

    if (turns === detail.turns) return;

    const nextDetail = { ...detail, turns };
    const currentId = this.state.currentId;
    const now = Date.now();
    // 列表预览不需要每 token 更新，300ms 一次即可；详情仍每帧更新
    if (currentId && now - this.lastSessionPreviewAt > 300) {
      this.lastSessionPreviewAt = now;
      let preview = '';
      outer: for (let i = turns.length - 1; i >= 0; i--) {
        const blocks = turns[i]!.blocks;
        for (let j = blocks.length - 1; j >= 0; j--) {
          const b = blocks[j]!;
          if (b.kind === 'text' && b.text.trim()) {
            preview = b.text.replace(/\s+/g, ' ').trim().slice(0, 80);
            break outer;
          }
        }
      }
      const sessions = this.state.sessions.map((s) =>
        s.id === currentId
          ? { ...s, status: 'running' as const, updatedAt: now, ...(preview ? { preview } : {}) }
          : s
      );
      this.patch({ detail: nextDetail, sessions });
      return;
    }
    this.patch({ detail: nextDetail });
  }

  private fail(err: unknown): void {
    this.patch({ error: humanizeError(err), busy: false });
  }

  /* ------------------------ 逻辑会话 / 物理会话 ------------------------ */

  /** 逻辑 id、轻引擎 id、完整引擎 id 都能查到同一条 link */
  linkForSession(id: string | null | undefined): ConversationLink | undefined {
    if (!id) return undefined;
    return this.state.links.find(
      (link) => link.id === id || link.lightSessionId === id || link.fullSessionId === id,
    );
  }

  private linkByFullSession(fullId: string | null | undefined): ConversationLink | undefined {
    if (!fullId) return undefined;
    // 同一完整会话被多次反向交接时，只认最新那条 link（优先轻侧）
    return preferredLinks(this.state.links).find((link) => link.fullSessionId === fullId);
  }

  private logicalIdOf(physicalId: string | null | undefined): string | undefined {
    if (!physicalId) return undefined;
    return this.linkByFullSession(physicalId)?.id ?? physicalId;
  }

  /** 界面上/发送用的物理 sessionId；没有 link 时原样返回 */
  physicalIdFor(logicalId: string): string {
    const link = this.linkForSession(logicalId);
    if (!link) return logicalId;
    return (link.activeSide === 'full' ? link.fullSessionId : link.lightSessionId) ?? link.lightSessionId;
  }

  private setLink(link: ConversationLink): void {
    // 完整物理会话永远不在列表里单独出现（事件可能比 setLink 先到，这里补一次清理）
    const sessions = link.fullSessionId
      ? this.state.sessions.filter((session) => session.id !== link.fullSessionId)
      : this.state.sessions;
    this.patch({
      links: upsertConversationLink(this.state.links, { ...link, updatedAt: this.now() }),
      ...(sessions !== this.state.sessions ? { sessions } : {}),
    });
    this.persistUiCache();
  }

  /** 全局自动路由开关（默认 true） */
  setAutoRoute(enabled: boolean): void {
    this.patch({ autoRoute: enabled });
    this.persistUiCache();
  }

  /** 显式开关：完整引擎自动批准命令。默认关，避免悄悄把 workspace-write 升成 full-access。 */
  setAutoApproveCommands(enabled: boolean): void {
    this.patch({ autoApproveCommands: enabled });
    this.persistUiCache();
  }

  /** 设置页自主开关：切后台任务不中断（前台保活通知 + WakeLock + 原生后台 SSE） */
  setBackgroundKeepalive(enabled: boolean): void {
    this.patch({ backgroundKeepalive: enabled });
    this.persistUiCache();
    void setHostBackgroundKeepaliveEnabled(enabled);
    if (!enabled) {
      void Promise.resolve(this.engineDeps.setRunActive(false)).catch(() => undefined);
    } else if (
      this.state.detail?.status === 'running' ||
      this.state.detail?.status === 'waiting_approval' ||
      this.activeRun !== null
    ) {
      this.reportRunActive(true);
    }
  }

  /** 外观：完成的回合是否默认收起过程（默认 true） */
  setCollapseProcess(enabled: boolean): void {
    this.patch({ collapseProcess: enabled });
    this.persistUiCache();
  }

  /** U7 对话字号：标准 → 大 → 特大 → 标准 */
  cycleChatFontScale(): void {
    const steps = [1, 1.15, 1.3];
    const index = steps.findIndex((step) => Math.abs(step - this.state.chatFontScale) < 0.01);
    const next = steps[(index + 1) % steps.length] ?? 1;
    this.patch({ chatFontScale: next });
    this.persistUiCache();
  }

  /** U7 主题：跟随系统 / 浅色 / 深色 */
  setThemeMode(mode: ThemeMode): void {
    this.patch({ themeMode: mode });
    this.persistUiCache();
  }

  /**
   * 会话级 pin：'light' 表示以后不再自动切完整；null 清除。
   * TODO(1.4): 还没做 pin 的 UI 入口（按裁剪顺序最后补；规则与持久化已就绪）。
   */
  setSessionPin(side: 'light' | 'full' | null, logicalId: string | null = this.state.currentId): void {
    if (!logicalId) return;
    const pins = { ...this.state.sessionPins };
    if (side) pins[logicalId] = side;
    else delete pins[logicalId];
    this.patch({ sessionPins: pins });
    this.persistUiCache();
  }

  /** U6 文件夹：设置/清除会话的文件夹，仅存本机 UI cache */
  setSessionFolder(logicalId: string, folder: string): void {
    const name = folder.trim().slice(0, 24);
    const folders = { ...this.state.sessionFolders };
    if (name) folders[logicalId] = name;
    else delete folders[logicalId];
    this.patch({ sessionFolders: folders });
    this.persistUiCache();
  }

  /** 「留在轻引擎」按钮：这个会话以后不自动切；能力门仍会在下次缺能力时提示 */
  stayOnLight(_block?: Extract<Block, { kind: 'capability' }>): void {
    this.setSessionPin('light', this.state.currentId);
    this.setError('已留在快速模式；需要时再点能力卡完成交接。');
  }

  /* ------------------------------------------------------------ */

  setUrl(url: string): void {
    this.patch({ url });
  }

  setPairCode(pairCode: string): void {
    this.patch({ pairCode });
  }

  openConnectModal(): void {
    // 连接页永远是主界面上的弹层；从设置/子页进入时先收掉当前页
    this.patch({ connectModalOpen: true, view: 'main', viewReturn: null });
  }

  closeConnectModal(): void {
    this.patch({ connectModalOpen: false });
  }

  openInAppBrowser(url: string): void {
    if (!url) return;
    this.patch({ inAppBrowserUrl: url });
  }

  closeInAppBrowser(): void {
    this.authBrowserOpened = false;
    this.patch({ inAppBrowserUrl: null });
  }

  openHtmlPreview(payload: HtmlPreviewPayload): void {
    if (!payload.html.trim()) return;
    this.patch({
      htmlPreview: {
        ...payload,
        title: extractHtmlTitle(payload.html, payload.title || 'HTML 预览'),
      },
    });
  }

  async openWorkspaceHtml(relPath: string): Promise<{ ok: boolean; message?: string }> {
    const res = await readWorkspaceTextFile(relPath);
    if (!res.ok) {
      return { ok: false, message: res.message };
    }
    this.openHtmlPreview({
      title: extractHtmlTitle(res.text, res.name),
      html: res.text,
      relPath: res.relPath,
      baseUrl: res.baseUrl,
    });
    return { ok: true };
  }

  closeHtmlPreview(): void {
    if (this.state.htmlPreview !== null) {
      this.patch({ htmlPreview: null });
    }
  }

  /**
   * 会话详情缓存做 LRU 上限：会话开得多了，Map 无限增长会一直吃 JS 堆。
   * 当前会话永远保留；其余最多 6 条（base 4 条）。
   */
  private rememberDetail(id: string, detail: SessionDetail): void {
    // 绝不用空壳详情覆盖已经缓存的真实对话记录，也不要缓存只读空壳
    if (detail.turns.length === 0) {
      const existing = this.detailCache.get(id);
      if (existing && existing.turns.length > 0) return;
      if (this.state.detailReadOnlyEngine) return;
    }
    // LRU：先删再插，让最近看过的保留在末尾不被淘汰
    this.detailCache.delete(id);
    this.detailCache.set(id, detail);
    for (const key of this.detailCache.keys()) {
      if (this.detailCache.size <= 8) break;
      if (key === this.state.currentId) continue;
      this.detailCache.delete(key);
    }
  }

  private rememberBaseDetail(id: string, detail: SessionDetail): void {
    if (detail.turns.length === 0) {
      const existing = this.baseDetails.get(id);
      if (existing && existing.turns.length > 0) return;
      if (this.state.detailReadOnlyEngine) return;
    }
    this.baseDetails.delete(id);
    this.baseDetails.set(id, detail);
    for (const key of this.baseDetails.keys()) {
      if (this.baseDetails.size <= 6) break;
      if (key === this.state.currentId) continue;
      this.baseDetails.delete(key);
    }
  }

  /** App 进后台时裁剪内存详情缓存，但保留当前与最近几条非空快照供跨引擎只读秒开 */
  trimCaches(): void {
    const current = this.state.currentId;
    const keepDetails = new Set<string>();
    const detailKeys = [...this.detailCache.keys()].reverse();
    if (current && this.detailCache.has(current)) keepDetails.add(current);
    for (const key of detailKeys) {
      if (keepDetails.size >= 5) break;
      const entry = this.detailCache.get(key);
      if (entry && entry.turns.length > 0) keepDetails.add(key);
    }
    for (const key of [...this.detailCache.keys()]) {
      if (!keepDetails.has(key)) this.detailCache.delete(key);
    }
    const keepBases = new Set<string>();
    const baseKeys = [...this.baseDetails.keys()].reverse();
    if (current && this.baseDetails.has(current)) keepBases.add(current);
    for (const key of baseKeys) {
      if (keepBases.size >= 5) break;
      const entry = this.baseDetails.get(key);
      if (entry && entry.turns.length > 0) keepBases.add(key);
    }
    for (const key of [...this.baseDetails.keys()]) {
      if (!keepBases.has(key)) this.baseDetails.delete(key);
    }
  }

  private collectDetailSnapshots(): Record<string, SessionDetail> {
    const out: Record<string, SessionDetail> = {};
    const entries: Array<[string, SessionDetail]> = [...this.detailCache.entries()];
    if (this.state.currentId && this.state.detail) {
      entries.push([this.state.currentId, this.state.detail]);
    }
    // 保留最近 8 个有对话轮次或正在当前展示/运行中的会话，确保新建刚发出首句的会话也能瞬间恢复
    const recent = entries.slice(-8);
    for (const [id, d] of recent) {
      if (!id || !Array.isArray(d?.turns)) continue;
      const keepEmpty =
        id === this.state.currentId || d.status === 'running' || d.status === 'waiting_approval';
      if (d.turns.length === 0 && !keepEmpty) continue;
      out[id] = {
        ...d,
        turns: d.turns.slice(-24),
      };
    }
    return out;
  }

  private schedulePersistUiCache(delayMs = 350): void {
    if (this.uiCachePersistTimer !== null) return;
    this.uiCachePersistTimer = setTimeout(() => {
      this.uiCachePersistTimer = null;
      this.persistUiCache();
    }, delayMs);
  }

  flushPersistUiCache(): void {
    if (this.uiCachePersistTimer !== null) {
      clearTimeout(this.uiCachePersistTimer);
      this.uiCachePersistTimer = null;
      this.persistUiCache();
    }
  }

  private persistUiCache(): void {
    if (this.uiCachePersistTimer !== null) {
      clearTimeout(this.uiCachePersistTimer);
      this.uiCachePersistTimer = null;
    }
    try {
      const payload = JSON.stringify({
        sessions: this.state.sessions.slice(0, 60),
        sessionCache: {
          'phone-light': this.state.sessionCache['phone-light'].slice(0, 60),
          'phone-proot': this.state.sessionCache['phone-proot'].slice(0, 60),
          computer: this.state.sessionCache.computer.slice(0, 60),
        },
        detailSnapshots: this.collectDetailSnapshots(),
        workspaceCache: this.state.workspaceCache,
        draftPresetId: this.state.draftPresetId,
        draftWorkspaceId: this.state.draftWorkspaceId,
        workspaceMeta: this.state.workspaceMeta,
        defaultModel: this.state.defaultModel,
        fullModelPreference: this.state.fullModelPreference,
        prewarmTier: this.state.prewarmTier,
        keepFullWarm: this.keepFullWarm,
        links: this.state.links.slice(0, 40),
        sessionPins: this.state.sessionPins,
        sessionFolders: this.state.sessionFolders,
        autoRoute: this.state.autoRoute,
        autoApproveCommands: this.state.autoApproveCommands,
        backgroundKeepalive: this.state.backgroundKeepalive,
        collapseProcess: this.state.collapseProcess,
        chatFontScale: this.state.chatFontScale,
        themeMode: this.state.themeMode,
        lastActiveSessionId: this.state.currentId ?? null,
        preferredEngineMode:
          this.state.engine.target === 'full' || this.state.engine.mode === 'full' ? 'full' : 'light',
        sessionEngineMap: this.compactSessionEngineMap(),
        resolvedApprovals: Object.fromEntries(
          Object.entries(this.resolvedApprovalCache).slice(-64),
        ),
        remoteHost: this.state.remoteHost,
        pendingRemoteSeeds: Object.fromEntries(this.pendingRemoteSeeds.entries()),
        pendingFullSeeds: Object.fromEntries(this.pendingFullSeeds.entries()),
      });
      void writeHostUiCache(payload);
    } catch {
      /* ignore */
    }
  }

  /** 独立持久化的自用语音转写 Key（不干扰主对话模型或完整模式启动） */
  private speechSetup: StoredSpeechConfig | null = null;
  /** 从「设置 → API Key」同步的 DeepSeek 标准 API Key，供完整/轻模式共享语音转写与朗读 */
  private deepSeekSpeechKey: string | null = null;
  private voiceHintShownThisSession = false;
  /** 记录每个会话所属引擎（light / proot / remote），防止新建后未及刷列表被杀导致冷启动误开在错误引擎里 */
  private sessionEngineMap: Record<string, EngineOrigin> = {};
  /** 上次退出前处于完整模式时，冷启动在轻引擎就绪后自动切回完整模式 */
  private pendingRestoreEngineMode: 'full' | null = null;
  /** 冷启动检测到被杀前仍在生成中的会话 ID，在所属引擎就绪并加载后自动续写 */
  private interruptedResumeSessionId: string | null = null;
  private readonly autoContinuedTurnKeys = new Set<string>();
  /** 回前台后用于探测完整/临时完整僵尸流的定时器和去重集合 */
  private foregroundStallTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly foregroundRecoveredTurnKeys = new Set<string>();
  /** 允许测试覆盖回前台僵尸流探测窗口（默认 10s） */
  private foregroundStallProbeMs = 40_000;
  private ignoreStoppedRunUntil = new Map<string, number>();
  /** 已处理/回答过的审批/提问持久化记录，避免重启加载服务端旧快照后卡片再度变回可点击 */
  private resolvedApprovalCache: Record<string, ApprovalResolution> = {};

  private approvalCacheKeys(id: string, snapshot?: Approval | null): string[] {
    const keys = new Set<string>();
    if (id) keys.add(id);
    if (snapshot?.id) keys.add(snapshot.id);
    if (snapshot?.callId) keys.add(snapshot.callId);
    if (snapshot?.intent?.callId) keys.add(snapshot.intent.callId);
    return Array.from(keys);
  }

  private lookupResolvedApproval(id: string, snapshot?: Approval | null): ApprovalResolution | undefined {
    for (const key of this.approvalCacheKeys(id, snapshot)) {
      const hit = this.resolvedApprovalCache[key];
      if (hit) return hit;
    }
    return undefined;
  }

  private applyResolvedApprovalsToTurns(turns: Turn[]): Turn[] {
    if (Object.keys(this.resolvedApprovalCache).length === 0) return turns;
    let out = turns;
    for (let ti = 0; ti < out.length; ti += 1) {
      const turn = out[ti]!;
      let nextBlocks = turn.blocks;
      for (let bi = 0; bi < nextBlocks.length; bi += 1) {
        const block = nextBlocks[bi]!;
        if (block.kind !== 'approval' || !block.snapshot) continue;
        const cachedRes = this.lookupResolvedApproval(block.approvalId, block.snapshot);
        if (!cachedRes) continue;
        const merged = withApprovalResolution(block.snapshot, cachedRes);
        if (merged === block.snapshot) continue;
        if (nextBlocks === turn.blocks) nextBlocks = turn.blocks.slice();
        nextBlocks[bi] = { ...block, snapshot: merged };
      }
      if (nextBlocks !== turn.blocks) {
        if (out === turns) out = turns.slice();
        out[ti] = { ...turn, blocks: nextBlocks };
      }
    }
    return out;
  }

  private syncSessionPlanModeInCaches(
    sessionId: string,
    planMode: SessionSummary['planMode'],
  ): { sessions: SessionSummary[]; sessionCache: Record<SessionSource, SessionSummary[]> } {
    const physicalId = this.physicalIdFor(sessionId);
    const matches = (s: SessionSummary): boolean =>
      s.id === sessionId || (Boolean(physicalId) && s.id === physicalId) || this.physicalIdFor(s.id) === sessionId;
    const updateList = (list: SessionSummary[]): SessionSummary[] => {
      let hit = false;
      const mapped = list.map((s) => {
        if (!matches(s)) return s;
        hit = true;
        return {
          ...s,
          ...(planMode ? { planMode: { ...(s.planMode ?? {}), ...planMode } } : {}),
        };
      });
      return hit ? mapped : list;
    };
    const sessions = updateList(this.state.sessions);
    const sessionCache: Record<SessionSource, SessionSummary[]> = {
      'phone-light': updateList(this.state.sessionCache['phone-light']),
      'phone-proot': updateList(this.state.sessionCache['phone-proot']),
      computer: updateList(this.state.sessionCache.computer),
    };
    return { sessions, sessionCache };
  }

  private isPlanModeExplicitlyExited(sessionId: string): boolean {
    const physicalId = this.physicalIdFor(sessionId);
    return (
      this.planModeExplicitlyExited.has(sessionId) ||
      (Boolean(physicalId) && this.planModeExplicitlyExited.has(physicalId))
    );
  }

  private sanitizePlanModeForSession(
    sessionId: string,
    incoming: SessionSummary['planMode'],
  ): SessionSummary['planMode'] {
    if (!this.isPlanModeExplicitlyExited(sessionId)) return incoming;
    if (incoming && !incoming.active && !incoming.pending) {
      const physicalId = this.physicalIdFor(sessionId);
      this.planModeExplicitlyExited.delete(sessionId);
      if (physicalId) this.planModeExplicitlyExited.delete(physicalId);
      return incoming;
    }
    return incoming ? { ...incoming, active: false, pending: false } : incoming;
  }

  private releaseBufferedPlanApprovalsAsInteractive(sessionId: string): void {
    const physicalId = this.physicalIdFor(sessionId);
    const released: Approval[] = [];
    for (const [id, entry] of this.pendingPlanApprovals) {
      const sid = entry.approval.sessionId;
      if (sid !== sessionId && sid !== physicalId && this.physicalIdFor(sid) !== sessionId) {
        continue;
      }
      clearTimeout(entry.timer);
      this.pendingPlanApprovals.delete(id);
      released.push(entry.approval);
    }
    for (const approval of released) {
      this.presentInteractiveApproval(approval);
    }
  }

  private presentInteractiveApproval(approval: Approval): void {
    const alreadyKnown = Object.values(this.state.approvals).some((existing) =>
      isSameApproval(existing, approval),
    );
    this.notifyApproval(approval);
    if (!alreadyKnown) {
      this.reportRunProgress(`等待确认：${approval.title}`, 100, true);
    }
    const nextApprovals = upsertApprovalMap(this.state.approvals, approval);
    const d = this.state.detail;
    if (!d) {
      this.patch({ approvals: nextApprovals });
      this.touchLease(approval.sessionId, 'waiting_approval', approval.runId);
      return;
    }
    const turns = upsertApprovalBlockInTurns(d.turns, approval);
    this.patch({
      approvals: nextApprovals,
      detail: { ...d, turns, status: 'waiting_approval' as const },
    });
    this.touchLease(approval.sessionId, 'waiting_approval', approval.runId);
  }

  /** 供 ChatScreen（含降级旧宿主/快速模式）同步计划模式激活态，确保调研审批静默策略生效 */
  setLocalPlanModeFlag(sessionId: string | null | undefined, active: boolean): void {
    if (!sessionId) return;
    const physicalId = this.physicalIdFor(sessionId);
    if (active) {
      this.planModeExplicitlyExited.delete(sessionId);
      if (physicalId) this.planModeExplicitlyExited.delete(physicalId);
      this.planModeSessions.add(sessionId);
      if (physicalId) this.planModeSessions.add(physicalId);
      if (this.state.engineKind === 'proot') {
        this.acquireFullModuleLease(`plan:${sessionId}`, 'plan', '原生计划模式');
      }
    } else {
      this.planModeSessions.delete(sessionId);
      if (physicalId) this.planModeSessions.delete(physicalId);
      this.releaseFullModuleLease(`plan:${sessionId}`);
      this.planModeExplicitlyExited.add(sessionId);
      if (physicalId) this.planModeExplicitlyExited.add(physicalId);
      this.releaseBufferedPlanApprovalsAsInteractive(sessionId);
      const d = this.state.detail;
      const planPatch = d?.planMode
        ? { ...d.planMode, active: false, pending: false }
        : { active: false, pending: false };
      const cachePatch = this.syncSessionPlanModeInCaches(sessionId, planPatch);
      const detailMatch =
        d && (d.id === sessionId || (physicalId && d.id === physicalId) || this.physicalIdFor(d.id) === sessionId);
      if (detailMatch && d.planMode && (d.planMode.active || d.planMode.pending)) {
        const nextDetail: SessionDetail = {
          ...d,
          planMode: { ...d.planMode, active: false, pending: false },
        };
        this.rememberDetail(d.id, nextDetail);
        this.patch({ detail: nextDetail, ...cachePatch });
      } else if (cachePatch.sessions !== this.state.sessions) {
        this.patch(cachePatch);
      }
    }
  }

  private recordSilentApproval(approval: Approval): void {
    if (this.silentApprovalIds.size > 160) {
      const oldest = this.silentApprovalIds.values().next().value;
      if (oldest) this.silentApprovalIds.delete(oldest);
    }
    this.silentApprovalIds.add(approval.id);
    if (approval.callId) this.silentApprovalIds.add(approval.callId);
    if (approval.intent?.callId) this.silentApprovalIds.add(approval.intent.callId);
  }

  private isSessionInPlanMode(sessionId: string): boolean {
    const physicalId = this.physicalIdFor(sessionId);
    if (this.isPlanModeExplicitlyExited(sessionId)) {
      return false;
    }
    if (this.planModeSessions.has(sessionId) || (physicalId && this.planModeSessions.has(physicalId))) {
      return true;
    }
    const d = this.state.detail;
    if (d && (d.id === sessionId || this.physicalIdFor(d.id) === sessionId)) {
      if (d.planMode !== undefined) {
        return d.planMode.active === true || d.planMode.pending === true;
      }
    }
    return this.state.sessions.some(
      (s) =>
        (s.id === sessionId || this.physicalIdFor(s.id) === sessionId) &&
        (s.planMode?.active === true || s.planMode?.pending === true),
    );
  }

  private settlePlanModeToolApproval(approval: Approval): boolean {
    if (approval.kind !== 'approval' || approval.intent) return false;
    if (!this.isSessionInPlanMode(approval.sessionId)) return false;
    const policy = classifyPlanModeToolApproval(
      approval,
      this.findMatchingToolForApproval(approval),
    );
    if (policy !== 'auto-approve' && policy !== 'auto-reject') return false;
    this.recordSilentApproval(approval);
    const decision: ApprovalDecision = policy === 'auto-approve' ? 'approve' : 'reject';
    void this.client
      ?.request('approvals.resolve', {
        approvalId: approval.id,
        decision,
      })
      .catch(() => undefined);
    return true;
  }

  /** 供兜底方案卡同步写入 turn.meta.plan，确保 sessions.get 对账改写 turn.id 后卡片永不丢失 */
  markTurnAsPlan(turnId: string): void {
    const detail = this.state.detail;
    if (!detail) return;
    const idx = detail.turns.findIndex((t) => t.id === turnId);
    if (idx < 0) return;
    const turn = detail.turns[idx]!;
    if (turn.role !== 'assistant' || turn.meta?.plan) return;
    const nextTurns = detail.turns.slice();
    nextTurns[idx] = { ...turn, meta: { ...turn.meta, plan: true } };
    const nextDetail = { ...detail, turns: nextTurns };
    this.rememberDetail(detail.id, nextDetail);
    this.patch({ detail: nextDetail });
  }

  private flushPendingPlanApprovalsForSession(sessionId: string): void {
    for (const [id, entry] of this.pendingPlanApprovals) {
      if (
        entry.approval.sessionId !== sessionId &&
        this.physicalIdFor(entry.approval.sessionId) !== sessionId
      ) {
        continue;
      }
      if (!this.findMatchingToolForApproval(entry.approval)) continue;
      clearTimeout(entry.timer);
      this.pendingPlanApprovals.delete(id);
      if (!this.settlePlanModeToolApproval(entry.approval)) {
        this.presentInteractiveApproval(entry.approval);
      }
    }
  }

  private findMatchingToolForApproval(approval: Approval): PlanModeMatchingToolLike | null {
    const d = this.state.detail;
    if (!d) return null;
    if (d.id !== approval.sessionId && this.physicalIdFor(d.id) !== approval.sessionId) return null;
    const targetName = approval.title.replace(/^(?:要执行|执行)[:：]\s*/, '').trim().toLowerCase();
    let fallbackRunning: PlanModeMatchingToolLike | null = null;
    for (let i = d.turns.length - 1; i >= Math.max(0, d.turns.length - 4); i -= 1) {
      const turn = d.turns[i];
      if (!turn || turn.role !== 'assistant') continue;
      for (let j = turn.blocks.length - 1; j >= 0; j -= 1) {
        const blk = turn.blocks[j];
        if (!blk || blk.kind !== 'tool') continue;
        if (approval.callId && blk.callId === approval.callId) {
          return { name: blk.name, summary: blk.summary, input: blk.input };
        }
        // 若审批带明确 callId，绝不能错配到另一个已有不同 callId 的旧 tool 块
        if (approval.callId && blk.callId && blk.callId !== approval.callId) {
          continue;
        }
        if (
          !fallbackRunning &&
          blk.state === 'running' &&
          targetName &&
          blk.name.trim().toLowerCase() === targetName
        ) {
          fallbackRunning = { name: blk.name, summary: blk.summary, input: blk.input };
        }
      }
    }
    return fallbackRunning;
  }

  private filterUnresolvedApprovals(
    approvals: Approval[],
    logicalSessionId?: string,
    targetPhysicalId?: string,
  ): Record<string, Approval> {
    const map: Record<string, Approval> = {};
    for (const a of approvals) {
      if (targetPhysicalId && a.sessionId !== targetPhysicalId && (!logicalSessionId || a.sessionId !== logicalSessionId)) {
        continue;
      }
      if (this.silentApprovalIds.has(a.id) || (a.callId && this.silentApprovalIds.has(a.callId))) {
        continue;
      }
      if (this.settlePlanModeToolApproval(a)) {
        continue;
      }
      const cached = this.lookupResolvedApproval(a.id, a);
      if (cached) continue;
      map[a.id] = logicalSessionId ? { ...a, sessionId: logicalSessionId } : a;
    }
    return map;
  }

  private recordSessionEngine(sessionId: string, kind: EngineOrigin | null | undefined): void {
    if (!sessionId || !kind) return;
    if (this.sessionEngineMap[sessionId] === kind) return;
    this.sessionEngineMap[sessionId] = kind;
  }

  private compactSessionEngineMap(): Record<string, EngineOrigin> {
    const entries = Object.entries(this.sessionEngineMap);
    if (entries.length <= 80) return { ...this.sessionEngineMap };
    return Object.fromEntries(entries.slice(-80));
  }

  /** 启动时瞬间恢复本地缓存的会话列表与设备密钥，保证首屏 0 秒直达 */
  async hydrateLocalCache(): Promise<void> {
    try {
      const [
        key,
        rawCache,
        savedSpeech,
        savedDsSpeechKey,
        savedTtsVoice,
        savedLight,
        savedUnifiedProviders,
        offlineAsr,
      ] = await Promise.all([
        loadDeviceKey(),
        readHostUiCache(),
        loadSpeechConfig(),
        loadDeepSeekSpeechKey(),
        loadTtsVoice(),
        this.engineDeps.loadLightConfig().catch(() => null),
        loadUnifiedProviders().catch(() => ({ entries: [], pendingRemovals: [] })),
        this.voiceDeps.getOfflineAsrStatus().catch(() => null),
      ]);
      const nextPatch: Partial<AppState> = {};
      if (key) nextPatch.deviceKey = key;
      if (offlineAsr) nextPatch.offlineAsrStatus = offlineAsr;
      if (savedLight && !this.lightSetup) this.lightSetup = savedLight;
      this.unifiedProviders = savedUnifiedProviders;
      this.unifiedProvidersLoaded = true;
      const hydratedProviders = deriveLightProviderRows(savedUnifiedProviders, this.lightSetup);
      if (hydratedProviders.length > 0 && this.state.providers.length === 0) {
        nextPatch.providers = hydratedProviders;
      }
      if (savedDsSpeechKey) {
        this.deepSeekSpeechKey = savedDsSpeechKey;
      } else if (savedLight && isDeepSeekEndpoint(savedLight.baseURL) && savedLight.apiKey?.trim()) {
        // 老版本只在 lightSetup 里保存过 DeepSeek Key：顺手提升为全模式统一密钥
        this.deepSeekSpeechKey = savedLight.apiKey.trim();
        void saveDeepSeekSpeechKey(this.deepSeekSpeechKey);
      }
      if (isDeepSeekVoiceId(savedTtsVoice)) {
        nextPatch.ttsVoice = savedTtsVoice;
      }
      if (savedSpeech) {
        this.speechSetup = savedSpeech;
        nextPatch.speechConfig = {
          baseURL: savedSpeech.baseURL,
          model: savedSpeech.model,
          hasApiKey: Boolean(savedSpeech.apiKey),
        };
      }
      const asrInput = this.mergedAsrInput();
      const effectiveVoice = nextPatch.ttsVoice ?? this.state.ttsVoice;
      nextPatch.hasDeepSeekKey = Boolean(resolveDeepSeekTtsTarget(asrInput));
      nextPatch.voiceReadiness = computeVoiceReadiness(
        asrInput,
        offlineAsr ?? this.state.offlineAsrStatus,
        effectiveVoice,
      );
      if (rawCache) {
        const parsed = JSON.parse(rawCache) as {
          sessions?: SessionSummary[];
          sessionCache?: Partial<
            Record<SessionSource | 'light' | 'full', SessionSummary[]>
          >;
          detailSnapshots?: Record<string, SessionDetail>;
          workspaceCache?: Partial<Record<SessionSource, Workspace[]>>;
          draftPresetId?: string | null;
          draftWorkspaceId?: string | null;
          workspaceMeta?: WorkspaceMetaState;
          defaultModel?: ModelChoice;
          fullModelPreference?: ModelChoice;
          prewarmTier?: PrewarmTier;
          keepFullWarm?: boolean;
          links?: ConversationLink[];
          sessionPins?: Record<string, 'light' | 'full'>;
          sessionFolders?: Record<string, string>;
          autoRoute?: boolean;
          autoApproveCommands?: boolean;
          backgroundKeepalive?: boolean;
          collapseProcess?: boolean;
          chatFontScale?: number;
          themeMode?: ThemeMode;
          lastActiveSessionId?: string | null;
          preferredEngineMode?: 'light' | 'full';
          sessionEngineMap?: Record<string, EngineOrigin>;
          resolvedApprovals?: Record<string, ApprovalResolution>;
          remoteHost?: { url: string; name: string; hostId: string; lastSeenAt: number } | null;
          pendingRemoteSeeds?: Record<string, string>;
          pendingFullSeeds?: Record<string, string>;
        };
        if (parsed.pendingRemoteSeeds && typeof parsed.pendingRemoteSeeds === 'object') {
          for (const [sid, seedText] of Object.entries(parsed.pendingRemoteSeeds)) {
            if (sid && typeof seedText === 'string' && seedText && !this.pendingRemoteSeeds.has(sid)) {
              this.pendingRemoteSeeds.set(sid, seedText);
            }
          }
        }
        if (parsed.pendingFullSeeds && typeof parsed.pendingFullSeeds === 'object') {
          for (const [sid, seedText] of Object.entries(parsed.pendingFullSeeds)) {
            if (sid && typeof seedText === 'string' && seedText && !this.pendingFullSeeds.has(sid)) {
              this.pendingFullSeeds.set(sid, seedText);
            }
          }
        }
        if (parsed.detailSnapshots && typeof parsed.detailSnapshots === 'object') {
          for (const [id, snapshot] of Object.entries(parsed.detailSnapshots)) {
            if (
              id &&
              snapshot &&
              Array.isArray(snapshot.turns) &&
              snapshot.turns.length > 0 &&
              !this.detailCache.has(id)
            ) {
              this.detailCache.set(id, { ...snapshot, turns: normalizeTurns(snapshot.turns) });
            }
          }
        }
        if (Array.isArray(parsed.sessions) && this.state.sessions.length === 0) {
          nextPatch.sessions = parsed.sessions;
        }
        if (parsed.sessionCache && typeof parsed.sessionCache === 'object') {
          const cache = parsed.sessionCache;
          const list = (value: unknown): SessionSummary[] =>
            Array.isArray(value) ? (value as SessionSummary[]) : [];
          // 旧版只有 light/full；full 分不清 proot/remote，直接丢弃避免串源
          const phoneLight = list(cache['phone-light']).length
            ? list(cache['phone-light'])
            : list(cache.light);
          nextPatch.sessionCache = {
            'phone-light':
              phoneLight.length > 0 && this.state.sessionCache['phone-light'].length === 0
                ? phoneLight
                : this.state.sessionCache['phone-light'],
            'phone-proot': list(cache['phone-proot']),
            computer: list(cache.computer),
          };
        }
        if (parsed.workspaceCache && typeof parsed.workspaceCache === 'object') {
          const cache = parsed.workspaceCache;
          const list = (value: unknown): Workspace[] =>
            Array.isArray(value) ? (value as Workspace[]) : [];
          nextPatch.workspaceCache = {
            'phone-light': list(cache['phone-light']),
            'phone-proot': list(cache['phone-proot']),
            computer: list(cache.computer),
          };
        }
        if (Array.isArray(parsed.links) && this.state.links.length === 0) {
          nextPatch.links = parsed.links
            .filter(
              (link): link is ConversationLink =>
                Boolean(link && typeof link.id === 'string' && typeof link.lightSessionId === 'string'),
            )
            // 旧缓存没有 origin：按 handoffDirection/lightSessionId 推断，并校验 lease/pendingReturn
            .map((link) => normalizeConversationLink(link));
        }
        if (parsed.sessionPins && typeof parsed.sessionPins === 'object') {
          nextPatch.sessionPins = parsed.sessionPins;
        }
        if (parsed.sessionFolders && typeof parsed.sessionFolders === 'object') {
          nextPatch.sessionFolders = parsed.sessionFolders;
        }
        if (typeof parsed.autoRoute === 'boolean') {
          nextPatch.autoRoute = parsed.autoRoute;
        }
        if (typeof parsed.autoApproveCommands === 'boolean') {
          nextPatch.autoApproveCommands = parsed.autoApproveCommands;
        }
        if (typeof parsed.backgroundKeepalive === 'boolean') {
          nextPatch.backgroundKeepalive = parsed.backgroundKeepalive;
          void setHostBackgroundKeepaliveEnabled(parsed.backgroundKeepalive);
        }
        if (typeof parsed.collapseProcess === 'boolean') {
          nextPatch.collapseProcess = parsed.collapseProcess;
        }
        if (typeof parsed.chatFontScale === 'number' && parsed.chatFontScale >= 1) {
          nextPatch.chatFontScale = Math.min(parsed.chatFontScale, 1.3);
        }
        if (isThemeMode(parsed.themeMode)) {
          nextPatch.themeMode = parsed.themeMode;
        }
        if (parsed.draftPresetId && !this.state.draftPresetId) {
          nextPatch.draftPresetId = parsed.draftPresetId;
        }
        if (typeof parsed.draftWorkspaceId === 'string') {
          nextPatch.draftWorkspaceId = parsed.draftWorkspaceId;
        }
        if (parsed.workspaceMeta && typeof parsed.workspaceMeta === 'object') {
          nextPatch.workspaceMeta = normalizeWorkspaceMeta(parsed.workspaceMeta);
        }
        if (parsed.defaultModel && !this.state.defaultModel) {
          nextPatch.defaultModel = parsed.defaultModel;
        }
        if (parsed.fullModelPreference && !this.state.fullModelPreference) {
          nextPatch.fullModelPreference = parsed.fullModelPreference;
        }
        if (parsed.prewarmTier === 'trigger' || parsed.prewarmTier === 'smart' || parsed.prewarmTier === 'always') {
          nextPatch.prewarmTier = parsed.prewarmTier;
          this.emitEngine({ type: 'SET_TIER', tier: parsed.prewarmTier });
        }
        if (typeof parsed.keepFullWarm === 'boolean') {
          this.keepFullWarm = parsed.keepFullWarm;
        }
        if (
          parsed.remoteHost
          && typeof parsed.remoteHost.url === 'string'
          && !/^wss?:\/\/(127\.0\.0\.1|localhost|\[::1\])/i.test(parsed.remoteHost.url)
          && typeof parsed.remoteHost.name === 'string'
          && typeof parsed.remoteHost.hostId === 'string'
        ) {
          nextPatch.remoteHost = parsed.remoteHost;
        }
        if (parsed.resolvedApprovals && typeof parsed.resolvedApprovals === 'object') {
          for (const [aid, res] of Object.entries(parsed.resolvedApprovals)) {
            if (res && typeof res === 'object' && (res.decision === 'approve' || res.decision === 'reject')) {
              this.resolvedApprovalCache[aid] = res;
            }
          }
        }
        if (parsed.sessionEngineMap && typeof parsed.sessionEngineMap === 'object') {
          for (const [sid, kind] of Object.entries(parsed.sessionEngineMap)) {
            if (kind === 'light' || kind === 'proot' || kind === 'remote') {
              this.sessionEngineMap[sid] = kind;
            }
          }
        }
        if (parsed.preferredEngineMode === 'full') {
          this.pendingRestoreEngineMode = 'full';
        }
        if (!this.state.currentId && !this.pendingNotificationSessionId) {
          const allCache = nextPatch.sessionCache ?? this.state.sessionCache;
          const resolution = resolveColdResumeTarget({
            lastActiveSessionId: parsed.lastActiveSessionId,
            preferredEngineMode: parsed.preferredEngineMode,
            sessionEngineMap: this.sessionEngineMap,
            sessions: nextPatch.sessions ?? this.state.sessions,
            sessionCache: allCache,
            detailSnapshots: this.detailCache,
            links: nextPatch.links ?? this.state.links,
          });
          if (resolution.sessionId && resolution.detail) {
            const hasFullDetail = this.detailCache.has(resolution.sessionId);
            nextPatch.currentId = resolution.sessionId;
            nextPatch.detail = resolution.detail;
            nextPatch.detailLoading = !hasFullDetail;
            if (
              (resolution.engineOrigin === 'proot' && this.state.engine.mode !== 'full') ||
              resolution.engineOrigin === 'remote'
            ) {
              nextPatch.detailReadOnlyEngine = 'full';
            }
            if (resolution.wasInterruptedRun) {
              this.interruptedResumeSessionId = resolution.sessionId;
              appendHostLog(
                `[resume] interrupted run detected sid=${resolution.sessionId} origin=${resolution.engineOrigin ?? 'unknown'}`,
              );
            }
          }
        }
      }
      if (Object.keys(nextPatch).length > 0) this.patch(nextPatch);
    } catch {
      /* ignore */
    }
  }

  /** 检查是否从点击通知进入，自动跳转到对应会话 */
  async checkNotificationNavigation(): Promise<void> {
    const targetSessionId = await getInitialNotificationSession();
    if (!targetSessionId) return;
    if (this.state.conn === 'connected' && this.client) {
      this.patch({ view: 'main', connectModalOpen: false });
      await this.openSession(targetSessionId);
    } else {
      this.pendingNotificationSessionId = targetSessionId;
    }
  }

  private pendingNotificationSessionId: string | null = null;
  /** 本机完整引擎配对码缓存（与远程电脑配对码分开，避免旧 deviceKey/远程码盖掉本机配对） */
  private localProotPairCode = '';

  /** 忘掉这台设备的配对（宿主那边需要手动删，或者下次从列表里撤） */
  async forgetDevice(): Promise<void> {
    await clearDeviceKey();
    this.patch({ deviceKey: null, conn: 'idle', error: null });
    this.client?.close();
  }

  /** 把配对码 / 设备密钥拼进地址，远程和本机完整引擎共用 */
  private authEndpoint(target: string, preferredPairCode?: string): string {
    const isLocalProot = target === LOCAL_WS_URL;
    const code = isLocalProot
      ? (
          preferredPairCode ||
          this.state.host?.pairCode ||
          this.localProotPairCode ||
          this.state.pairCode
        ).trim()
      : (preferredPairCode || this.state.pairCode || this.state.host?.pairCode || '').trim();
    const key = (this.state.deviceKey ?? '').trim();
    const params: string[] = [];
    if (key) params.push('key=' + encodeURIComponent(key));
    if (code) params.push('pair=' + encodeURIComponent(code));
    const separator = target.includes('?') ? '&' : '?';
    return params.length > 0 ? target + separator + params.join('&') : target;
  }

  async connect(url?: string, options?: { allowLoopbackRemote?: boolean }): Promise<void> {
    const rawInput = (url ?? this.state.url).trim();
    if (!rawInput) {
      this.setError('请输入电脑宿主地址');
      return;
    }
    const parsedTarget = parsePcConnectInput(rawInput);
    if (!parsedTarget) {
      this.setError('无法识别该连接地址，请核对后重试');
      return;
    }

    if (parsedTarget.kind === 'dsh-web') {
      let parsedHostname = '';
      try {
        parsedHostname = new URL(parsedTarget.baseUrl).hostname;
      } catch {
        /* ignore */
      }
      if (!options?.allowLoopbackRemote && isLoopbackHost(parsedHostname)) {
        this.setError('这是本机回环地址；若连电脑版 DeepSeek，请填电脑局域网 IP 或公网穿透链接（含 ?token=）。');
        this.patch({ conn: 'closed', connectModalOpen: true });
        return;
      }
      this.patch({ url: rawInput, error: null, conn: 'connecting', connectModalOpen: true });
      this.closeEngines();
      const directClient = new DirectDshTransport({
        baseUrl: parsedTarget.baseUrl,
        token: parsedTarget.token,
      });
      const ok = await this.attach(directClient, 'remote', 'remote');
      if (!ok) {
        const errMsg =
          this.state.error ||
          `直连失败：无法访问 ${parsedTarget.baseUrl}，请检查电脑 DSH 服务及 ?token= 是否有效。`;
        await this.runEngineEffects(this.emitEngine({ type: 'LINK_LOST', error: errMsg, now: this.now() }));
        this.patch({ error: errMsg, conn: 'closed', connectModalOpen: true });
      } else {
        this.patch({ connectModalOpen: false });
      }
      return;
    }

    const target = parsedTarget.wsUrl;
    if (parsedTarget.pairCode) {
      this.patch({ pairCode: parsedTarget.pairCode });
    }
    // 本机 proot 也走 127.0.0.1:8788；如果放进“电脑宿主”表单，会被误标成远程电脑。
    // 仅当用户通过 Termux SSH 转发显式连接时才放行 loopback，并随后校验远端 caps.host.kind !== 'phone'。
    const hostPart = target
      .replace(/^wss?:\/\//i, '')
      .split('/')[0]!
      .replace(/^\[|\]$/g, '')
      .split(':')[0]!
      .toLowerCase();
    if (
      !options?.allowLoopbackRemote &&
      (hostPart === '127.0.0.1' || hostPart === 'localhost' || hostPart === '::1')
    ) {
      this.setError('这是本机完整模式的地址，不是电脑宿主。请填电脑的局域网 IP（如 ws://192.168.1.3:8788/ws）。');
      this.patch({ conn: 'closed', connectModalOpen: true });
      return;
    }
    this.patch({ url: target, error: null, conn: 'connecting', connectModalOpen: true });

    this.closeEngines();
    const client = new EngineClient({
      url: this.authEndpoint(target, parsedTarget.pairCode),
      autoReconnect: true,
      requestTimeoutMs: 45_000,
    });
    const ok = await this.attach(client, 'remote', 'remote');
    if (!ok) {
      const errMsg = this.state.error || `连接失败：无法连接到 ${target}。请确认电脑已打开桌面版 DeepSeek（已装插件）或运行了连接器，且与手机互通。`;
      // 远程没连上：把轻引擎接回作为底层待命，但绝不关闭连接弹窗与错误提示
      await this.runEngineEffects(this.emitEngine({ type: 'LINK_LOST', error: errMsg, now: this.now() }));
      this.patch({ error: errMsg, conn: 'closed', connectModalOpen: true });
    } else {
      // 已经连上就不要再把连接页盖在会话上
      this.patch({ connectModalOpen: false });
    }
  }

  /**
   * 连本机完整引擎（proot）。
   *
   * 两阶段：先把目标 WebSocket + 握手跑通，再关掉当前轻引擎链路。
   * 这样目标没起来时轻引擎原封不动，用户当前的回合/草稿/会话都还在。
   */
  connectLocal(): Promise<boolean> {
    if (this.connectingLocal) return this.connectingLocal;
    const run = this.connectLocalInner().finally(() => {
      this.connectingLocal = null;
    });
    this.connectingLocal = run;
    return run;
  }

  private async connectLocalInner(): Promise<boolean> {
    if (!this.engineDeps.hostAvailable) {
      this.setError('这台设备不支持完整模式（需要原生构建，Expo Go 不行）');
      return false;
    }
    const localPairCode = await this.ensurePairCode();
    const attemptId = this.state.engine.attemptId;
    let swapped = false;
    this.patch({ conn: 'connecting', error: null });
    const client = new EngineClient({
      url: this.authEndpoint(LOCAL_WS_URL, localPairCode),
      autoReconnect: true,
      requestTimeoutMs: 45_000,
    });
    try {
      const caps = await withTimeout(
        client.connect(),
        PROOT_CONNECT_TIMEOUT_MS,
        '完整模式连接超时（20 秒）',
      ); // 第一阶段：目标就绪
      if (this.state.engine.attemptId !== attemptId) {
        // 用户又点了一次切换/回退，这一枪作废
        client.close();
        return false;
      }
      // 第二阶段：换链路。旧会话 detail 留在屏幕上，只读。
      this.suppressAutoOpen = true;
      // 轻引擎链路马上要关：如果新链路握手后面失败，lightReady 必须是 false，
      // 回退时才会重新连轻引擎（见 PROOT_FAILED → connectLightFallback）。
      this.emitEngine({ type: 'LIGHT_CONNECTING' });
      swapped = true;
      // 轻引擎 host 留着不关：自动回轻要先在**原轻会话**上 appendImport 再切回去。
      this.closeEngines({ keepLightHost: true });
      const attached = await this.attach(client, 'proot', 'proot', caps);
      this.suppressAutoOpen = false;
      if (!attached) throw new Error(this.state.error ?? '完整模式握手失败');
      // 不再清空 currentId：切换引擎后会话页要能继续显示原会话，
      // 由 detailReadOnlyEngine / link.activeSide 决定是否只读。
      if (this.state.currentId && !this.handoffInFlight) {
        const link = this.linkForSession(this.state.currentId);
        const marker = this.state.detailReadOnlyEngine;
        if (!link) {
          if (marker === 'full') {
            // 这个会话本来就属于完整引擎，切过来就恢复可写并立刻拉取最新对话
            this.patch({ detailReadOnlyEngine: null });
            await this.openSession(this.state.currentId);
          } else if (marker === null) {
            // 当前是轻引擎会话：先标记只读，用户可点「用完整模式继续」
            this.patch({ detailReadOnlyEngine: 'light' });
          }
        } else if (link.activeSide === 'full' && marker === 'full') {
          this.patch({ detailReadOnlyEngine: null });
          await this.openSession(this.state.currentId);
        }
      }
      return true;
    } catch (err) {
      client.close();
      this.suppressAutoOpen = false;
      const message = humanizeError(err);
      if (!swapped && this.state.engine.lightReady && this.state.engineKind === 'light') {
        // 第一阶段的失败：轻引擎根本没动，把 conn 恢复回去，别让界面卡在"连接中"
        this.patch({ conn: 'connected', connDetail: undefined });
      }
      this.setError(message);
      await this.runEngineEffects(
        this.emitEngine({
          type: 'PROOT_FAILED',
          error: message,
          attemptId: this.state.engine.attemptId,
          now: this.now(),
        }),
      );
      return false;
    }
  }

  /** 本机完整引擎配对：优先读宿主状态里的 6 位配对码，其次从日志尾部提取（兼容冒号格式） */
  private async ensurePairCode(): Promise<string> {
    const fromState = (this.state.host?.pairCode ?? '').trim();
    if (fromState) {
      this.localProotPairCode = fromState;
      if (fromState !== this.state.pairCode) this.patch({ pairCode: fromState });
      return fromState;
    }
    try {
      const latest = await this.engineDeps.hostStatus();
      const fromLatest = (latest?.pairCode ?? '').trim();
      if (fromLatest) {
        this.localProotPairCode = fromLatest;
        if (fromLatest !== this.state.pairCode) this.patch({ pairCode: fromLatest });
        return fromLatest;
      }
    } catch {
      /* 继续从日志捞 */
    }
    try {
      let logs = await hostLogs();
      let found = extractPairCodeFromLogs(logs);
      if (!found && logs.length > 0 && !logs.join('\n').includes('已关闭鉴权')) {
        // bridge /health 就绪与 stdout 刷出配对码之间可能有几毫秒管道延迟，补查一次
        await sleep(150);
        logs = await hostLogs();
        found = extractPairCodeFromLogs(logs);
      }
      if (found) {
        this.localProotPairCode = found;
        if (found !== this.state.pairCode) this.patch({ pairCode: found });
        return found;
      }
    } catch {
      /* 读不到就退回已保存的密钥/手输配对码 */
    }
    return this.localProotPairCode;
  }

  /**
   * 连本机的轻引擎：引擎和 UI 在同一个 JS 进程里，传输层换成进程内调用，
   * 但 store 以上（含所有界面）看到的仍是一模一样的协议。
   */
  /** 轻引擎沿用完整侧同款模型时，把 Low/High 也带过去，否则 flash 不会进入思考模式 */
  private lightSetupWithFullEffort(setup: LightEngineSetup): LightEngineSetup {
    const full = this.state.fullModelPreference;
    if (!full?.reasoningEffort || setup.reasoningEffort) return setup;
    if (modelFamily(setup.model) !== modelFamily(full.model)) return setup;
    const isDeepSeek = /deepseek/i.test(setup.baseURL) || /deepseek/i.test(setup.providerName ?? '');
    if (!isDeepSeek) return setup;
    return { ...setup, reasoningEffort: full.reasoningEffort };
  }

  async connectLight(setup: LightEngineSetup): Promise<void> {
    const keepModalOpen = this.state.connectModalOpen;
    const previousKind = this.state.engineKind;
    if (isDeepSeekEndpoint(setup.baseURL) && !setup.apiKey?.trim() && this.deepSeekSpeechKey) {
      setup = { ...setup, apiKey: this.deepSeekSpeechKey };
    }
    setup = this.lightSetupWithFullEffort(setup);
    this.patch({ conn: 'connecting', ...(keepModalOpen ? {} : { error: null }) });
    this.lightSetup = setup;
    this.emitEngine({ type: 'LIGHT_CONNECTING' });
    let host: LightHost | null = null;
    let client: EngineTransport | null = null;
    try {
      // 优先连接独立 Node 轻守护子进程（pid_<light_node>，天然免疫国产 ROM 对主界面进程的 Cgroup 墓碑冻结）；
      // 若已启用移动端 MCP 外部工具或用户触发 AI 自主安装扩展，则走 OTA 可热更新的进程内 LightHost 实时挂载动态工具；
      // 首装尚未解压 Node 运行时或处于测试/Web 环境时，同样零延迟回退进程内 LocalEngineClient。
      const useInProcessForMcp =
        this.hasActiveMcpTools() || this.hasCustomSkills() || this.preferInProcessLightHost;
      const daemon = useInProcessForMcp
        ? null
        : await ensureNativeLightDaemon(JSON.stringify(setup), true);
      if (daemon?.ok && daemon.wsUrl) {
        const daemonClient = new EngineClient({
          url: daemon.wsUrl,
          autoReconnect: true,
          requestTimeoutMs: 45_000,
        });
        try {
          const caps = await withTimeout(daemonClient.connect(), 8_000, 'light-daemon connect');
          this.lightDaemonWsUrl = daemon.wsUrl;
          this.client?.close();
          this.lightHost?.close();
          this.lightHost = null;
          this.client = daemonClient;
          client = daemonClient;
          appendHostLog('[light] connected via independent Node daemon (cgroup-freeze immune)');
          this.suppressAutoOpen = true;
          const ok = await this.attach(daemonClient, 'light', 'light', caps);
          this.suppressAutoOpen = false;
          if (ok) {
            await this.restoreSessionAfterLightConnect(previousKind);
            await saveLightConfig(setup);
            await saveLightSetupSkipped(false);
            if (isDeepSeekEndpoint(setup.baseURL) && setup.apiKey?.trim()) {
              await this.syncUnifiedDeepSeekApiKey(setup.apiKey, {
                pushToHost: false,
                syncLight: false,
              });
            } else {
              this.refreshVoiceState();
            }
          }
          return;
        } catch (daemonErr) {
          daemonClient.close();
          appendHostLog(
            `[light] daemon WS handshake fallback to in-process: ${daemonErr instanceof Error ? daemonErr.message : String(daemonErr)}`,
          );
        }
      } else if (daemon?.installing) {
        this.scheduleLightDaemonUpgrade();
      }

      // 两阶段：进程内轻引擎兜底（首装解压期间、启用 MCP 工具或已装自定义技能时），几十毫秒内秒开
      host = await createLightHost(setup, {
        getExtraTools: () => this.buildDynamicAgentTools(),
        getExtraSystemPrompt: () => this.buildDynamicSystemPrompt(),
        resolveActiveSkillDirective: (slug) => this.resolveActiveSkillDirective(slug),
      });
      const localClient = new LocalEngineClient(host);
      client = localClient;
      const caps = await localClient.connect();
      this.lightDaemonWsUrl = null;
      this.client?.close();
      this.lightHost?.close();
      this.lightHost = host;
      this.client = localClient;
      // 从完整引擎切回轻引擎时不要自动 reopen 旧完整会话（轻引擎里没有它）
      this.suppressAutoOpen = true;
      const ok = await this.attach(localClient, 'light', 'light', caps);
      this.suppressAutoOpen = false;
      if (ok) {
        await this.restoreSessionAfterLightConnect(previousKind);
        await saveLightConfig(setup);
        await saveLightSetupSkipped(false);
        if (isDeepSeekEndpoint(setup.baseURL) && setup.apiKey?.trim()) {
          await this.syncUnifiedDeepSeekApiKey(setup.apiKey, {
            pushToHost: false,
            syncLight: false,
          });
        } else {
          this.refreshVoiceState();
        }
      }
    } catch (err) {
      this.suppressAutoOpen = false;
      client?.close();
      host?.close();
      // 失败别停在「连接中」；清掉引擎链路，回退逻辑才会重新连
      this.patch({ conn: 'closed', engineKind: null });
      this.fail(err);
      this.emitEngine({ type: 'LIGHT_FAILED', error: humanizeError(err) });
    }
  }

  private lightDaemonWsUrl: string | null = null;
  private preferInProcessLightHost = false;
  private lightDaemonUpgradePolling = false;

  private async restoreSessionAfterLightConnect(previousKind: AppState['engineKind']): Promise<void> {
    if (!this.state.currentId || this.handoffInFlight) return;
    const link = this.linkForSession(this.state.currentId);
    const marker = this.state.detailReadOnlyEngine;
    if (!link) {
      if (marker === 'light') {
        this.patch({ detailReadOnlyEngine: null });
        await this.openSession(this.state.currentId);
      } else if (marker === null && previousKind !== null && previousKind !== 'light') {
        this.patch({ detailReadOnlyEngine: 'full' });
      }
    } else if (link.activeSide === 'light' && marker === 'light') {
      this.patch({ detailReadOnlyEngine: null });
      await this.openSession(this.state.currentId);
    }
  }

  /** 首装后台解压完 Node 运行时后，趁会话空闲时无感从进程内 Hermes 升级到独立防冻结守护进程 */
  private scheduleLightDaemonUpgrade(): void {
    if (this.lightDaemonUpgradePolling) return;
    this.lightDaemonUpgradePolling = true;
    const poll = async (): Promise<void> => {
      try {
        for (let i = 0; i < 45; i += 1) {
          await sleep(4_000);
          if (this.lightDaemonWsUrl) return;
          if (this.hasActiveMcpTools() || this.hasCustomSkills() || this.preferInProcessLightHost) return;
          const setup = this.lightSetup ?? (await this.resolveLightSetup());
          if (!setup) continue;
          const res = await ensureNativeLightDaemon(JSON.stringify(setup), false);
          if (!res) return;
          if (res.ok && res.wsUrl) {
            this.lightDaemonWsUrl = res.wsUrl;
            if (
              this.state.engine.mode === 'light' &&
              this.state.engineKind === 'light' &&
              !this.activeRun &&
              !this.state.busy &&
              this.state.detail?.status !== 'running' &&
              this.state.detail?.status !== 'waiting_approval'
            ) {
              await this.connectLight(setup);
            }
            return;
          }
          if (!res.installing) return;
        }
      } finally {
        this.lightDaemonUpgradePolling = false;
      }
    };
    void poll();
  }

  /**
   * 关掉当前链路。
   *
   * `keepLightHost`：切到完整引擎时轻引擎 host 不 close，继续作为「自动回轻」
   * 的原地追加目标（`sessions.appendImport` 走它）；切回轻引擎时 connectLight
   * 会用它自己的新 host 替换并关掉旧的。
   */
  private closeEngines(options: { keepLightHost?: boolean } = {}): void {
    this.stopRunReconciler();
    this.client?.close();
    this.client = null;
    if (options.keepLightHost) return;
    this.lightHost?.close();
    this.lightHost = null;
  }

  /**
   * 连线之后的共同部分：远程宿主、本机完整引擎和轻引擎都走这里。
   * `preconnectedCaps` 用于两阶段切换：WebSocket 握手已经在外面做完了。
   */
  private async attach(
    client: EngineTransport,
    kind: 'remote' | 'proot' | 'light',
    link: EngineLink = kind === 'light' ? 'light' : 'remote',
    preconnectedCaps?: Capabilities,
  ): Promise<boolean> {
    this.client = client;
    this.lastEventSeq = 0;
    this.patch({ engineKind: kind });

    let prevConn: ConnectionState = this.state.conn;
    client.onStateChange((conn, connDetail) => {
      const wasReconnecting = prevConn === 'reconnecting';
      prevConn = conn;
      this.patch({ conn, connDetail });
      // 链路已断：不会再有权威 user turn 到达，乐观插话先清掉
      if (conn === 'closed') this.clearPendingSteers();
      if (wasReconnecting && conn === 'connected') {
        void this.syncActiveSessionAfterRecovery();
      }
    });

    client.onAny((event) => {
      if (typeof event.seq === 'number' && event.seq > 0) {
        if (event.seq <= this.lastEventSeq) return;
        this.lastEventSeq = event.seq;
      }
      this.applyEvent(event.event, event.data);
    });

    try {
      const caps = preconnectedCaps ?? (await client.connect());
      if (link === 'remote' && caps.host.kind === 'phone') {
        client.close();
        this.client = null;
        throw new Error('检测到的目标是手机本地引擎而非电脑宿主（请核对电脑 IP 与端口）');
      }
      const capsWorkspaces = (caps as Capabilities & { workspaces?: Workspace[] }).workspaces ?? [];
      const source =
        kind === 'light' ? 'phone-light' : kind === 'proot' ? 'phone-proot' : 'computer';
      const keepModalOpen = this.state.connectModalOpen;
      const keepError = keepModalOpen && Boolean(this.state.error);
      this.patch({
        caps,
        conn: 'connected',
        connectModalOpen: keepModalOpen,
        error: keepError ? this.state.error : null,
        workspaces:
          capsWorkspaces.length > 0 ? capsWorkspaces : this.state.workspaceCache[source],
        ...(capsWorkspaces.length > 0
          ? {
              workspaceCache: {
                ...this.state.workspaceCache,
                [source]: capsWorkspaces,
              },
            }
          : {}),
        draftPresetId: this.state.draftPresetId ?? caps.presets[0]?.id ?? null,
      });
      await this.refreshSessions();
      if (link === 'remote' && this.state.url.trim()) {
        this.patch({
          remoteHost: {
            url: this.state.url.trim(),
            name: caps.host.name,
            hostId: caps.host.id,
            lastSeenAt: Date.now(),
          },
        });
      }
      void ensureNotificationPermission();
      // 连上就把模型/权限/工作区拉到本地：头部徽标和新会话要立刻可用
      void this.refreshModels();
      void this.refreshPermissions();
      void this.refreshWorkspaces();
      void this.refreshAccount();
      void this.refreshProviders();
      void this.refreshCredentials('DEEPSEEK_API_KEY');
      if (this.pendingNotificationSessionId) {
        const navId = this.pendingNotificationSessionId;
        this.pendingNotificationSessionId = null;
        this.patch({ view: 'main', connectModalOpen: false });
        void this.openSession(navId);
      } else if (this.state.currentId && !this.suppressAutoOpen) {
        // 如果用户在引擎连接前已经点开或冷启动自动恢复了某个缓存会话，连上后刷新详情；
        // 若它属于另一引擎，保持只读展示而不误向当前引擎发 sessions.get。
        const resumeId = this.state.currentId;
        const linkForCurrent = this.linkForSession(resumeId);
        const currentSrc = this.sessionSource();
        const inOtherSource =
          !linkForCurrent &&
          currentSrc !== null &&
          (['phone-light', 'phone-proot', 'computer'] as const).find(
            (src) => src !== currentSrc && this.state.sessionCache[src].some((s) => s.id === resumeId),
          );
        const mappedOrigin = this.sessionEngineMap[resumeId];
        const belongsToFullOrRemote =
          !linkForCurrent &&
          (inOtherSource === 'phone-proot' ||
            inOtherSource === 'computer' ||
            (link === 'light' &&
              (mappedOrigin === 'proot' ||
                mappedOrigin === 'remote' ||
                this.state.detailReadOnlyEngine === 'full')));
        const belongsToLightOnFull =
          !linkForCurrent &&
          (inOtherSource === 'phone-light' ||
            (link !== 'light' && mappedOrigin === 'light'));
        if ((inOtherSource && this.detailCache.has(resumeId)) || belongsToFullOrRemote || belongsToLightOnFull) {
          this.patch({
            detail: this.detailCache.get(resumeId) ?? this.state.detail,
            detailLoading: false,
            detailReadOnlyEngine: belongsToLightOnFull ? 'light' : 'full',
          });
          appendHostLog(
            `[engine] defer foreign session sid=${resumeId} on=${link} expected=${belongsToLightOnFull ? 'light' : 'full'}`,
          );
        } else {
          void this.openSession(resumeId);
        }
      }
      if (link === 'light') {
        this.emitEngine({ type: 'LIGHT_READY', now: this.now() });
        if (this.pendingRestoreEngineMode === 'full' && this.engineDeps.hostAvailable) {
          this.pendingRestoreEngineMode = null;
          appendHostLog('[engine] auto-restoring full mode after cold boot');
          void this.switchEngine('full');
        }
      } else if (link === 'proot') {
        this.pendingRestoreEngineMode = null;
        // 一旦完整引擎成功跑过，后续回轻默认热备 proot；不再每次重新冷启动。
        this.keepFullWarm = true;
        this.persistUiCache();
        this.emitEngine({ type: 'PROOT_CONNECTED' });
        void this.syncUnifiedDeepSeekKeyToFullHost();
        void this.syncUnifiedProvidersToFullHost();
      } else {
        this.emitEngine({ type: 'REMOTE_ATTACHED' });
        void this.syncPhoneVaultToRemote();
      }
      // 上次退出前没回轻成功的会话：链路就绪后重试（append 幂等，不会重复）。
      // 连着电脑宿主时不动手机的轻/完整链路，等切回本机模式再说。
      if (link !== 'remote' && this.state.links.some((item) => item.pendingReturn)) {
        void this.retryPendingReturn();
      }
      return true;
    } catch (err) {
      this.patch({ conn: 'closed' });
      this.fail(err);
      if (link === 'light') this.emitEngine({ type: 'LIGHT_FAILED', error: humanizeError(err) });
      return false;
    }
  }

  disconnect(): void {
    this.closeEngines();
    this.client?.close();
    this.client = null;
    this.activeRun = null;
    this.queuedNextRounds.clear();
    this.queuedRunIds.clear();
    this.clearPendingSteers();
    this.patch({
      conn: 'closed',
      caps: hostAvailable ? LOCAL_DEFAULT_CAPS : null,
      detail: null,
      detailLoading: false,
      currentId: null,
      account: null,
      engineKind: null,
      // 断开后必须回到主路由，否则 settings/files 等页会盖住 ConnectScreen
      view: 'main',
      connectModalOpen: true,
    });
    // 用户主动断开：只更新状态机，不自动重连（effects 不执行）
    this.emitEngine({ type: 'LINK_LOST', error: '已断开当前连接', now: this.now() });
  }

  /* ------------------------------------------------------------ */

  async refreshSessions(): Promise<void> {
    if (!this.client) return;
    try {
      const { sessions: incoming } = await this.client.request('sessions.list', {});
      const links = this.state.engineKind === 'remote' ? [] : this.state.links;
      const displayLinks = this.state.engineKind === 'remote' ? [] : preferredLinks(this.state.links);
      // 被新 link 取代的旧 link：它指向的旧轻会话也不要在列表里单独出现
      const hiddenLightIds = new Set(
        links
          .filter((link) => !displayLinks.includes(link))
          .map((link) => link.lightSessionId),
      );
      const visible: SessionSummary[] = [];
      const seen = new Set<string>();
      for (const session of incoming) {
        if (hiddenLightIds.has(session.id)) continue;
        const link = displayLinks.find((item) => item.fullSessionId === session.id);
        if (link) {
          // 完整物理会话 → 逻辑条目：标题/预设用轻引擎侧，状态/preview 用完整侧
          if (seen.has(link.id)) {
            const index = visible.findIndex((item) => item.id === link.id);
            if (index >= 0) {
              visible[index] = {
                ...visible[index]!,
                status: session.status,
                updatedAt: session.updatedAt,
                preview: session.preview,
                ...(session.runningSince ? { runningSince: session.runningSince } : {}),
              };
            }
            continue;
          }
          const previous = this.state.sessions.find((item) => item.id === link.id);
          visible.push({
            ...(previous ?? { ...session, id: link.id }),
            id: link.id,
            title: link.title || session.title,
            presetId: link.presetId || session.presetId,
            status: session.status,
            updatedAt: session.updatedAt,
            preview: session.preview,
            ...(session.runningSince ? { runningSince: session.runningSince } : {}),
          });
          seen.add(link.id);
          continue;
        }
        // 任何 link 的完整会话都不单独显示（失败/孤儿也藏起来）
        if (links.some((item) => item.fullSessionId === session.id)) continue;
        if (seen.has(session.id)) continue;
        visible.push(session);
        seen.add(session.id);
      }
      // 完整引擎的 sessions.list 只有 proot 会话：把轻引擎逻辑条目留在列表里
      for (const link of displayLinks) {
        if (seen.has(link.id)) continue;
        const previous = this.state.sessions.find((item) => item.id === link.id);
        if (previous) {
          visible.push(previous);
          seen.add(link.id);
        }
      }
      visible.sort((a, b) => b.updatedAt - a.updatedAt);

      let detail = this.state.detail;
      if (detail) {
        const logicalId = this.linkForSession(detail.id)?.id ?? detail.id;
        const current = visible.find((item) => item.id === logicalId);
        if (current) {
          detail = { ...detail, ...current, turns: detail.turns };
          const last = detail.turns[detail.turns.length - 1];
          if (
            current.status !== 'running' &&
            current.status !== 'waiting_approval' &&
            last?.role === 'assistant' &&
            last.status === 'streaming' &&
            current.updatedAt >= last.createdAt
          ) {
            detail = { ...finalizeDetailTurn(detail, current.updatedAt), status: 'idle' };
          }
        }
      }
      this.patch({
        sessions: visible,
        ...(this.sessionSource()
          ? { sessionCache: { ...this.state.sessionCache, [this.sessionSource()!]: visible } }
          : {}),
        ...(detail ? { detail } : {}),
      });
      this.persistUiCache();
    } catch (err) {
      this.fail(err);
    }
  }

  private sessionSource(): SessionSource | null {
    if (this.state.engineKind === 'light') return 'phone-light';
    if (this.state.engineKind === 'proot') return 'phone-proot';
    if (this.state.engineKind === 'remote') return 'computer';
    return null;
  }

  /** 手机（轻+完整）和电脑三份来源合并，UI 再按「手机 / 电脑」分组 */
  sessionRows(): SessionRow[] {
    const current = this.sessionSource() ?? 'phone-light';
    const cached = (Object.keys(this.state.sessionCache) as SessionSource[])
      .filter((source) => source !== current)
      .map((source) => ({ source, sessions: this.state.sessionCache[source] }));
    return dedupeLinkedRows(
      mergeSessionRows(this.state.sessions, current, cached),
      this.state.links,
    );
  }

  async disconnectAndSwitchToLight(): Promise<void> {
    this.closeEngines();
    this.patch({
      conn: 'closed',
      engineKind: null,
      connectModalOpen: false,
      error: null,
    });
    this.emitEngine({ type: 'LINK_LOST', error: '已断开远程电脑', now: this.now() });
    await this.connectLightEffect();
  }

  /** 点会话行：按逻辑 link 的 activeSide 决定目标；另一个引擎只读打开，不静默切换 */
  async openSessionRow(id: string, source: SessionSource, summary?: SessionSummary): Promise<void> {
    const link = this.linkForSession(id);
    const logicalId = link?.id ?? id;
    const effectiveSource: SessionSource = link
      ? link.activeSide === 'light'
        ? 'phone-light'
        : 'phone-proot'
      : source;
    const current = this.sessionSource();
    if (current !== effectiveSource) {
      if (effectiveSource === 'computer') {
        const url = this.state.remoteHost?.url;
        if (!url) {
          this.setError('还没有连接过电脑宿主；先去连接页扫描或填地址。');
          this.patch({ connectModalOpen: true });
          return;
        }
        await this.connect(url);
        if (this.state.engineKind !== 'remote') return;
        this.patch({ connectModalOpen: false });
      } else if (effectiveSource === 'phone-light') {
        if (this.state.engineKind === 'remote') {
          await this.disconnectAndSwitchToLight();
        } else if (this.state.engineKind !== 'light') {
          // 当前在完整引擎打开轻侧会话：只读展示缓存，不强制切回轻引擎。
          await this.openForeignSession(logicalId, 'phone-light', summary);
          return;
        }
      } else {
        // phone-proot：当前在轻引擎时只读展示完整侧缓存，用户点横幅再切完整。
        if (this.state.engineKind === 'remote') {
          await this.disconnectAndSwitchToLight();
        }
        if (this.state.engineKind !== 'proot') {
          await this.openForeignSession(logicalId, 'phone-proot', summary);
          return;
        }
      }
    }
    if (!this.client) return;
    await this.openSession(logicalId);
  }

  /**
   * 打开“另一个引擎”的会话：当前引擎不切换，只展示缓存正文并标记只读。
   * 会话页的「用完整模式继续」会把轻引擎上下文交接到完整引擎。
   */
  private async openForeignSession(
    id: string,
    source: SessionSource,
    summaryHint?: SessionSummary,
  ): Promise<void> {
    this.flushDeltas();
    this.pendingDelta.clear();
    const previousDetail = this.state.detail;
    const previousId = this.state.currentId;
    if (
      previousDetail &&
      previousId &&
      previousId !== id &&
      (!this.state.detailReadOnlyEngine || previousDetail.turns.length > 0)
    ) {
      this.rememberDetail(previousId, previousDetail);
      const prevLink = this.linkForSession(previousId);
      if (!prevLink || prevLink.activeSide === 'light') {
        this.rememberBaseDetail(previousId, previousDetail);
      }
    }

    const link = this.linkForSession(id);
    const candidates = [
      this.detailCache.get(id),
      link?.fullSessionId ? this.detailCache.get(link.fullSessionId) : undefined,
      link?.lightSessionId ? this.detailCache.get(link.lightSessionId) : undefined,
      this.baseDetails.get(id),
    ];
    const cached = candidates.find((c) => c && c.turns.length > 0) ?? candidates.find(Boolean);
    const summary =
      summaryHint ??
      this.state.sessionCache[source].find((session) => session.id === id) ??
      this.state.sessions.find((session) => session.id === id);
    const detail: SessionDetail =
      cached ??
      (summary
        ? { ...summary, turns: [], contract: { tools: [], net: 'allow' } }
        : {
            id,
            title: '会话',
            presetId: this.state.draftPresetId ?? 'standard',
            workspaceId: '',
            hostId: this.state.caps?.host.id ?? 'local',
            status: 'idle',
            updatedAt: Date.now(),
            unread: 0,
            preview: '',
            turns: [],
            contract: { tools: [], net: 'allow' },
          });
    const seq = ++this.openSessionSeq;
    const canFetchProot =
      source === 'phone-proot' &&
      this.state.engine.prootWarm &&
      (!cached || cached.turns.length === 0);
    const canFallbackLight =
      source === 'phone-proot' &&
      Boolean(link?.lightSessionId) &&
      this.state.engineKind === 'light' &&
      Boolean(this.client) &&
      (!cached || cached.turns.length === 0) &&
      !canFetchProot;

    this.patch({
      currentId: id,
      detail,
      detailReadOnlyEngine: source === 'phone-light' ? 'light' : 'full',
      detailLoading: canFetchProot || canFallbackLight,
      busy: false,
      error: null,
    });

    if (canFetchProot) {
      void this.fetchForeignProotDetail(id, link ?? null, seq);
    } else if (canFallbackLight && link?.lightSessionId && this.client) {
      void this.client
        .request('sessions.get', { sessionId: link.lightSessionId })
        .then(({ session }) => {
          if (this.openSessionSeq !== seq || this.state.currentId !== id) return;
          const merged = mergeDetail(link, { ...session, turns: normalizeTurns(session.turns) }, null) ?? session;
          this.rememberDetail(id, merged);
          this.persistUiCache();
          this.patch({ detail: merged, detailLoading: false });
        })
        .catch(() => {
          if (this.openSessionSeq === seq && this.state.currentId === id) {
            this.patch({ detailLoading: false });
          }
        });
    }
  }

  /** 当前在轻引擎但完整引擎已在后台保活时，静默通过本机 8788 拉取只读历史详情 */
  private async fetchForeignProotDetail(
    logicalId: string,
    link: ConversationLink | null,
    seq: number,
  ): Promise<void> {
    const targetSessionId = link?.fullSessionId ?? logicalId;
    let client: EngineClient | null = null;
    try {
      const localPairCode = await this.ensurePairCode();
      client = new EngineClient({
        url: this.authEndpoint(LOCAL_WS_URL, localPairCode),
        autoReconnect: false,
      });
      await withTimeout(client.connect(), 3000, 'proot detail connect');
      const { session } = await withTimeout(
        client.request('sessions.get', { sessionId: targetSessionId }),
        3500,
        'proot sessions.get',
      );
      if (this.openSessionSeq !== seq || this.state.currentId !== logicalId) return;
      let turns = normalizeTurns(session.turns);
      const active = session.status === 'running' || session.status === 'waiting_approval';
      if (!active) {
        turns = turns.map((t) => (t.status === 'streaming' ? { ...t, status: 'done' as const } : t));
      }
      let nextDetail: SessionDetail = { ...session, id: logicalId, turns };
      if (link) {
        const base = this.baseDetails.get(logicalId) ?? this.detailCache.get(link.lightSessionId) ?? null;
        nextDetail = mergeDetail(link, base, { ...session, turns }) ?? nextDetail;
      }
      if (nextDetail.turns.length > 0) {
        this.rememberDetail(logicalId, nextDetail);
        this.persistUiCache();
      }
      this.patch({ detail: nextDetail, detailLoading: false });
    } catch {
      if (this.openSessionSeq === seq && this.state.currentId === logicalId) {
        this.patch({ detailLoading: false });
      }
    } finally {
      client?.close();
    }
  }

  /**
   * M2.1：官方 Web 前端的本机入口。
   *
   * 先确定要定位的完整会话（轻引擎会话无法映射到官方前端，返回首页 + 说明），
   * 再确保完整引擎在线，最后让桥下发 URL/token。token 不写日志、不落 UI cache。
   */
  async getWebFrontendTarget(options: { sessionId?: string | null } = {}): Promise<WebFrontendTarget> {
    // 冷启动直接进实验室：等缓存里的 currentId / links 恢复后再定位会话
    if (this.engineStartInFlight) await this.engineStartInFlight;
    else if (!this.engineStarted) await this.engineStart();
    // 显式传 null = 打开官方前端首页；不传才回落到当前会话
    const requested = 'sessionId' in options ? options.sessionId : this.state.currentId;
    const target = this.webSessionTargetFor(requested);
    if (this.state.engineKind !== 'remote' && this.state.engineKind !== 'proot') {
      const ok = await this.switchEngine('full');
      if (!ok) {
        throw new Error(this.state.error ?? '完整模式没起来，打不开官方 Web 界面');
      }
    }
    const endpoint = await this.requestFull('web.session', {});
    return {
      ...endpoint,
      ...(target.id ? { sessionId: target.id } : {}),
      ...(target.note ? { note: target.note } : {}),
    };
  }

  /** 逻辑会话 → 官方 Web 能定位到的完整物理会话；轻引擎侧只给降级说明 */
  private webSessionTargetFor(logicalId: string | null | undefined): { id?: string; note?: string } {
    if (!logicalId) return {};
    const link = this.linkForSession(logicalId);
    if (link) {
      if (link.activeSide === 'full' && link.fullSessionId) return { id: link.fullSessionId };
      return { note: '当前是快速模式会话，官方 Web 前端只能打开完整模式页面；已打开首页。' };
    }
    if (this.state.engineKind === 'remote' || this.state.engineKind === 'proot') {
      return { id: logicalId };
    }
    return { note: '当前会话不在完整模式，已打开官方 Web 前端首页。' };
  }

  /**
   * M2.1：WebView 里点会话 / dshpalm://session 深链回到 RN。
   * 成功才切主界面；失败留在 WebView（或原页面）并返回可读错误。
   */
  async openSessionFromWebView(
    sessionId: string,
    engine: 'full' | 'light' = 'full',
  ): Promise<{ ok: boolean; error?: string }> {
    const id = sessionId.trim();
    if (!id) return { ok: false, error: 'WebView 没给出会话 id' };

    // 冷启动直接点深链：先等本地缓存/默认引擎就绪，再切目标引擎
    if (this.engineStartInFlight) await this.engineStartInFlight;
    else if (!this.engineStarted) await this.engineStart();

    const target: EngineTarget = engine === 'light' ? 'light' : 'full';
    if (
      target === 'full'
        ? this.state.engineKind !== 'remote' && this.state.engineKind !== 'proot'
        : this.state.engineKind !== 'light'
    ) {
      const ok = await this.switchEngine(target);
      if (!ok) {
        const error =
          target === 'full'
            ? '这个 WebView 会话属于完整模式，但完整模式没起来；没有切回来。'
            : '这个会话属于快速模式，但快速模式没连上；没有切回来。';
        this.setError(error);
        return { ok: false, error };
      }
    }

    const logicalId = this.logicalIdOf(id) ?? id;
    await this.openSession(logicalId);
    if (this.state.error) return { ok: false, error: this.state.error };

    // openSession 只改 detail/currentId；这里成功后才把用户从设置/WebView 带回会话页
    this.patch({ view: 'main', connectModalOpen: false, error: null });
    return { ok: true };
  }

  /**
   * 手机会话 → 电脑：在电脑 DSH 里建一条真实会话，并把本机历史压成 seed 发过去。
   * 不是实时双向同步，是“复制/接管”；电脑侧之后可以独立继续。
   */
  async pushSessionToComputer(logicalId: string): Promise<boolean> {
    const url = this.state.remoteHost?.url;
    if (!url) {
      this.setError('还没有连接过电脑宿主；先在连接页扫描或填地址。');
      this.patch({ connectModalOpen: true });
      return false;
    }
    let detail = this.state.detail?.id === logicalId ? this.state.detail : null;
    if (!detail && this.client) {
      try {
        const res = await this.client.request('sessions.get', {
          sessionId: this.physicalIdFor(logicalId),
        });
        detail = res.session;
      } catch (error) {
        this.fail(error);
        return false;
      }
    }
    if (!detail) {
      this.setError('找不到要推送的会话内容');
      return false;
    }

    const handoff = buildHandoff({
      conversationId: logicalId,
      reason: 'cross-device',
      from: {
        engine: this.state.engineKind === 'light' ? 'light' : 'full',
        sessionId: detail.id,
      },
      presetId: detail.presetId,
      history: turnDetailToHistory(detail.turns),
      turns: detail.turns,
    });
    const seed = buildSeedText(handoff);

    if (this.state.engineKind !== 'remote') {
      await this.connect(url);
      // connect 会改 store；TS 的控制流收窄不知道这一点，用 string 比较避免误报
      if ((this.state.engineKind as string) !== 'remote') return false;
    }

    try {
      // 手机的锦囊 id（light/…）在电脑宿主上不一定存在：有同名就用，没有落到它的第一个预设
      const hostPresets = this.state.caps?.presets ?? [];
      const presetId =
        hostPresets.find((preset) => preset.id === detail.presetId)?.id ??
        hostPresets[0]?.id ??
        detail.presetId;
      const created = await this.requestFull('sessions.create', {
        presetId,
        title: detail.title,
      });
      // 不立即调 sessions.send(seed)，避免提前空跑一轮消耗额度：
      // 先把交接上下文挂在待注入池里，等用户在电脑端发出首条提问时自动拼入；同时顺手推一份进电脑 Vault。
      this.pendingRemoteSeeds.set(created.session.id, seed);
      const previewDetail: SessionDetail = {
        ...created.session,
        turns: detail.turns.slice(-12),
        contract: detail.contract,
      };
      this.rememberDetail(created.session.id, previewDetail);
      this.persistUiCache();
      await this.refreshSessions();
      void this.syncPhoneVaultToRemote();
      this.showInAppNotice({
        kind: 'done',
        title: '已在电脑端建好接力会话',
        body: '上下文已就绪，发下一条消息时会自动带上手机历史（不提前扣费）。',
        sessionId: created.session.id,
        engine: 'full',
      });
      return true;
    } catch (error) {
      this.fail(error);
      return false;
    }
  }

  /**
   * 电脑会话 → 手机：与「在电脑继续」反向的复制/接管。
   *
   * 和 pushSessionToComputer 不同，这里走轻引擎的 `sessions.import`：只重建历史 + seed，
   * 不触发模型回合（用户自己接着问）；电脑侧会话保持原样，两边之后独立。
   */
  async continueComputerInPhone(remoteSessionId: string): Promise<boolean> {
    if (this.state.engineKind !== 'remote') {
      this.setError('先在「电脑」tab 打开这个会话，再发起「在手机继续」');
      return false;
    }
    this.noteUserActivity();
    let detail: SessionDetail;
    try {
      detail = (await this.requestFull('sessions.get', { sessionId: remoteSessionId })).session;
    } catch (error) {
      this.fail(error);
      return false;
    }

    const userText = lastUserTextFromDetail(detail);
    const assistantText = lastAssistantTextFromDetail(detail);
    const handoff = buildHandoff({
      conversationId: remoteSessionId,
      reason: 'continue_in_light',
      from: { engine: 'full', sessionId: remoteSessionId },
      presetId: detail.presetId,
      history: turnDetailToHistory(detail.turns),
      turns: detail.turns,
      ...(userText ? { userText } : {}),
      ...(assistantText ? { assistantText } : {}),
      limit: 8,
    });
    const seed = buildReverseSeedText(handoff);

    if (!(await this.switchToLightForHandoff())) {
      this.setError('快速模式没连上，反向交接已取消');
      return false;
    }
    try {
      // 电脑的 presetId（standard/…）在轻引擎里没有：优先轻引擎自己的 light
      const lightPresets = this.state.caps?.presets ?? [];
      const presetId =
        lightPresets.find((preset) => preset.id === 'light')?.id ?? lightPresets[0]?.id ?? 'light';
      const { session: imported } = await this.requestLight('sessions.import', {
        presetId,
        title: detail.title,
        text: seed,
        handoffId: handoff.handoffId,
        seedMarker: handoff.seedMarker,
        ...(handoff.replay ? { replay: handoff.replay } : {}),
      });
      await this.applyLightSessionModel(imported.id, detail.model);
      // 直接把新会话推到前台：copy 语义，不建 ConversationLink（电脑侧不做只读绑定）
      const { session: lightDetail } = await this.requestLight('sessions.get', {
        sessionId: imported.id,
      });
      this.patch({ currentId: imported.id, detail: lightDetail, view: 'main', error: null });
      await this.refreshSessions();
      return true;
    } catch (error) {
      this.fail(error);
      return false;
    }
  }

  /** M2.6：完整会话 → 轻引擎继续（摘要 + 最近 8 轮 + 工具结果，原完整会话之后只读） */
  async continueFullInLight(fullSessionId: string): Promise<boolean> {
    if (this.state.engine.mode !== 'full') {
      this.setError('请先切到完整模式，再发起「在快速模式继续」');
      return false;
    }
    this.noteUserActivity();
    let fullDetail: SessionDetail;
    try {
      const result = await this.requestFull('sessions.get', { sessionId: fullSessionId });
      fullDetail = result.session;
    } catch (error) {
      this.fail(error);
      return false;
    }
    const userText = lastUserTextFromDetail(fullDetail);
    const assistantText = lastAssistantTextFromDetail(fullDetail);
    const handoff = buildHandoff({
      conversationId: fullSessionId,
      reason: 'continue_in_light',
      from: { engine: 'full', sessionId: fullSessionId },
      presetId: fullDetail.presetId,
      history: turnDetailToHistory(fullDetail.turns),
      turns: fullDetail.turns,
      ...(userText ? { userText } : {}),
      ...(assistantText ? { assistantText } : {}),
      limit: 8,
    });
    const seed = buildReverseSeedText(handoff);

    const switched = await this.switchToLightForHandoff();
    if (!switched) {
      this.setError('轻引擎没连上，反向交接已取消');
      return false;
    }
    try {
      const { session: imported } = await this.requestLight('sessions.import', {
        presetId: fullDetail.presetId,
        title: fullDetail.title,
        text: seed,
        handoffId: handoff.handoffId,
        seedMarker: handoff.seedMarker,
        ...(handoff.replay ? { replay: handoff.replay } : {}),
      });
      await this.applyLightSessionModel(imported.id, fullDetail.model);
      const { session: lightDetail } = await this.requestLight('sessions.get', {
        sessionId: imported.id,
      });
      const seedTurnId = findSeedTurnId(lightDetail, handoff.seedMarker);
      const link: ConversationLink = {
        id: imported.id,
        lightSessionId: imported.id,
        fullSessionId,
        title: fullDetail.title,
        presetId: fullDetail.presetId,
        activeSide: 'light',
        status: 'active',
        handoffId: handoff.handoffId,
        seedMarker: handoff.seedMarker,
        handoffDirection: 'full_to_light',
        // 完整出身的副本：以后即使再回完整引擎也不自动回轻。
        origin: 'full',
        ...(seedTurnId ? { seedTurnId } : {}),
        updatedAt: this.now(),
      };
      this.patch({
        links: upsertConversationLink(this.state.links, link),
        currentId: link.id,
        detail: mergeDetail(link, lightDetail, fullDetail),
        error: null,
      });
      await this.refreshSessions();
      return true;
    } catch (error) {
      this.fail(error);
      return false;
    }
  }

  /**
   * 从轻引擎界面发起「在轻引擎继续」：
   * 完整会话当前在轻引擎里只读，先临时切到完整引擎拿到真实 detail，
   * 再走 continueFullInLight 导入轻引擎并切回来。
   */
  async continueFullInLightFromLight(fullSessionId: string): Promise<boolean> {
    if (this.state.engine.mode !== 'full') {
      const ok = await this.switchEngine('full');
      if (!ok) return false;
    }
    return this.continueFullInLight(fullSessionId);
  }

  /**
   * 把当前会话交接到本地运行环境继续。
   *
   * - 带新消息 `text` 时：直接带着新问题交接并执行；
   * - 不带新消息（纯点击切换 / `/local`）：走 `deferSeed: true` 延迟注入上下文，
   *   **绝不把上一轮旧问题自动重跑一遍**，等用户发出下一条消息时再自动拼入上下文。
   */
  async continueCurrentInFull(
    text?: string,
    files?: FileRef[],
    options: { pinFull?: boolean } = {},
  ): Promise<HandoffOutcome> {
    const outcome = (ok: boolean, stage: HandoffOutcome['stage']): HandoffOutcome => ({
      ok,
      stage,
      ...(ok ? {} : this.state.error ? { error: this.state.error } : {}),
    });
    const logicalId = this.state.currentId;
    if (!logicalId) {
      const ok = await this.switchEngine('full');
      this.lastHandoffStage = ok ? 'linked' : 'before-seed';
      return outcome(ok, this.lastHandoffStage);
    }
    const link = this.linkForSession(logicalId);
    if (link?.status === 'active' && link.activeSide === 'full') {
      if (options.pinFull) this.setSessionPin('full', logicalId);
      if (this.state.engine.mode !== 'full') {
        const ok = await this.switchEngine('full');
        this.lastHandoffStage = ok ? 'linked' : 'before-seed';
        return outcome(ok, this.lastHandoffStage);
      }
      return outcome(true, 'linked');
    }
    if (!this.state.detail) {
      const ok = await this.switchEngine('full');
      this.lastHandoffStage = ok ? 'linked' : 'before-seed';
      return outcome(ok, this.lastHandoffStage);
    }
    const detail = this.state.detail;
    const newText = text?.trim();
    const deferSeed = !newText;
    const stagedFiles =
      files ?? this.state.pendingAttachments.filter((item) => item.status === 'ready').map(toFileRef);
    const ok = await this.beginHandoff({
      logicalId,
      reason: 'manual_switch',
      userText: newText ?? '',
      ...(lastAssistantTextFromDetail(detail)
        ? { assistantText: lastAssistantTextFromDetail(detail) }
        : {}),
      ...(stagedFiles.length > 0 ? { files: stagedFiles } : {}),
      ...(newText ? { title: newText.length > 18 ? `${newText.slice(0, 18)}…` : newText } : {}),
      deferSeed,
      pinFull: options.pinFull ?? deferSeed,
    });
    // 只有携带新消息且已发出 seed 时才清空附件；纯延迟切换时保留附件等用户真正发送
    if (!deferSeed && (ok || this.lastHandoffStage !== 'before-seed')) {
      this.patch({ pendingAttachments: [] });
    }
    return outcome(ok, this.lastHandoffStage);
  }

  /**
   * 手动将当前会话切回常规对话（用于 `/local` 退出或顶栏「本地运行环境」胶囊切回）：
   * - 清除当前会话的 `full` 钉选；
   * - 若尚未在本地运行环境发出过新消息（仅存在待注入的 `pendingFullSeeds`），直接无痛回切轻引擎；
   * - 若已在本地运行环境产生过新回合，优先自动同步回轻会话，原生完整会话则复制上下文回轻。
   */
  async exitLocalRuntimeForCurrent(): Promise<boolean> {
    const logicalId = this.state.currentId;
    if (!logicalId) {
      if (this.state.engine.mode === 'full') {
        return this.switchEngine('light');
      }
      return true;
    }
    if (this.state.sessionPins[logicalId] === 'full') {
      this.setSessionPin(null, logicalId);
    }
    const link = this.linkForSession(logicalId);
    if (!link) {
      if (this.state.engine.mode === 'full') {
        if (this.state.engineKind === 'proot') {
          return this.continueFullInLight(logicalId);
        }
        return this.switchEngine('light');
      }
      return true;
    }
    if (link.activeSide !== 'full') {
      if (this.state.engine.mode === 'full') {
        return this.switchEngine('light');
      }
      return true;
    }
    // 情况 1：仅切入了本地环境待命（pendingFullSeeds 还在、从未真正发送新回合）→ 直接回退到轻引擎
    if (link.fullSessionId && this.pendingFullSeeds.has(link.fullSessionId)) {
      this.pendingFullSeeds.delete(link.fullSessionId);
      const reverted: ConversationLink = {
        ...link,
        origin: 'light',
        activeSide: 'light',
        status: 'active',
        updatedAt: this.now(),
      };
      delete reverted.lease;
      delete reverted.pendingReturn;
      this.setLink(reverted);
      this.releaseFullModuleLease(`turn:${link.id}`);
      if (this.state.engine.mode !== 'light') {
        const switched = await this.switchToLightForHandoff();
        if (!switched) return false;
      }
      const base = this.baseDetails.get(link.id);
      if (base && this.state.currentId === link.id) {
        this.patch({ detail: base, busy: false, detailReadOnlyEngine: null, error: null });
      } else {
        await this.openSession(link.id);
      }
      this.persistUiCache();
      void this.refreshSessions();
      return true;
    }
    // 情况 2：轻出身且已在本地环境执行过回合 → 同步结果回轻引擎
    if (conversationOriginOf(link) === 'light') {
      const manualRunId = link.lease?.runId ?? link.pendingReturn?.runId ?? `manual_${this.now()}`;
      const ok = await this.runAutoReturn(link, {
        retry: Boolean(link.pendingReturn),
        runId: manualRunId,
      });
      if (ok) return true;
      return false;
    }
    // 情况 3：完整出身会话 → 复制上下文回轻引擎继续
    return this.continueFullInLight(link.fullSessionId ?? link.id);
  }

  async openSession(id: string): Promise<void> {
    if (!this.client) return;
    this.noteUserActivity();
    this.flushDeltas();
    this.pendingDelta.clear();
    // 从设置子页/搜索/通知进来时，聊天必须落在主界面
    this.patch({ view: 'main', viewReturn: null });

    const previousId = this.state.currentId;
    const previousDetail = this.state.detail;
    const link = this.linkForSession(id);
    const logicalId = link?.id ?? id;

    // 如果之前有打开的会话且不是当前要打开的，保存旧详情到缓存
    if (
      previousDetail &&
      previousId &&
      previousId !== logicalId &&
      (!this.state.detailReadOnlyEngine || previousDetail.turns.length > 0)
    ) {
      this.rememberDetail(previousId, previousDetail);
      const prevLink = this.linkForSession(previousId);
      if (!prevLink || prevLink.activeSide === 'light') {
        this.rememberBaseDetail(previousId, previousDetail);
      }
    }

    const cached =
      this.detailCache.get(logicalId) ??
      (previousId === logicalId && previousDetail && previousDetail.turns.length > 0
        ? previousDetail
        : undefined);
    const seq = ++this.openSessionSeq;

    // 先推一个空壳详情：点击后右侧页面立刻滑入，标题/输入框先到位，
    // sessions.get 在转场动画期间并行拉取；不要让用户等 IPC 再开始转场。
    const currentSource = this.sessionSource();
    const summary =
      this.state.sessions.find((s) => s.id === logicalId || s.id === id) ??
      (currentSource
        ? this.state.sessionCache[currentSource].find((s) => s.id === logicalId || s.id === id)
        : undefined);
    const fallback: SessionDetail = summary
      ? { ...summary, turns: [], contract: { tools: [], net: 'allow' } }
      : {
          id: logicalId,
          title: '会话',
          presetId: this.state.draftPresetId ?? 'standard',
          workspaceId: '',
          hostId: this.state.caps?.host.id ?? 'local',
          status: 'idle',
          updatedAt: Date.now(),
          unread: 0,
          preview: '',
          turns: [],
          contract: { tools: [], net: 'allow' },
        };
    this.patch({
      busy: true,
      error: null,
      currentId: logicalId,
      detail: cached ?? fallback,
      detailLoading: !cached,
      detailReadOnlyEngine: null,
    });

    if (link) {
      await this.openLinkedSession(link, cached, seq);
      if (this.openSessionSeq === seq) {
        this.patch({ detailLoading: false });
      }
      return;
    }

    try {
      let { session } = await this.client.request('sessions.get', { sessionId: id });
      if (this.openSessionSeq !== seq) return;
      let turns = normalizeTurns(session.turns);
      const active = session.status === 'running' || session.status === 'waiting_approval';
      if (!active) {
        turns = turns.map((t) => (t.status === 'streaming' ? { ...t, status: 'done' as const } : t));
      }
      if (turns.length === 0 && this.state.engineKind === 'proot' && summary?.preview?.trim()) {
        // proot 刚拉起时会话文件可能仍在恢复，稍等 450ms 重试一次避免空白闪现
        await new Promise<void>((resolve) => setTimeout(resolve, 450));
        if (this.openSessionSeq !== seq || !this.client) return;
        const retry = await this.client.request('sessions.get', { sessionId: id });
        if (this.openSessionSeq !== seq) return;
        let retryTurns = normalizeTurns(retry.session.turns);
        const retryActive =
          retry.session.status === 'running' || retry.session.status === 'waiting_approval';
        if (!retryActive) {
          retryTurns = retryTurns.map((t) =>
            t.status === 'streaming' ? { ...t, status: 'done' as const } : t,
          );
        }
        if (retryTurns.length > 0) {
          session = retry.session;
          turns = retryTurns;
        }
      }
      const baseTurns = this.state.currentId === id ? (this.state.detail?.turns ?? []) : [];
      const stableTurns = unwrapDisplayTurns(
        this.applyResolvedApprovalsToTurns(reconcileTurns(baseTurns, turns)),
      );
      const nextDetail = { ...session, turns: stableTurns };
      this.recordSessionEngine(id, this.state.engineKind);
      this.rememberDetail(id, nextDetail);
      this.persistUiCache();
      this.patch({
        detail: nextDetail,
        currentId: id,
        busy: false,
        detailLoading: false,
        detailReadOnlyEngine: null,
      });
      // 重新打开会话时把还没回答的提问捞回来（真引擎那边由桥维护）
      const { approvals } = await this.client.request('approvals.list', { sessionId: id });
      if (this.openSessionSeq !== seq) return;
      const map = this.filterUnresolvedApprovals(approvals, undefined, id);
      this.patch({ approvals: map });
      this.maybeAutoContinueInterruptedRun(nextDetail, map);
    } catch (err) {
      if (this.openSessionSeq === seq) {
        this.patch({ detailLoading: false });
        this.fail(err);
      }
    }
  }

  private maybeAutoContinueInterruptedRun(
    detail: SessionDetail,
    approvals: Record<string, Approval>,
  ): void {
    if (this.interruptedResumeSessionId !== detail.id) return;
    this.interruptedResumeSessionId = null;
    if (this.state.currentId !== detail.id || this.state.detailReadOnlyEngine) return;
    if (detail.status === 'running' || detail.status === 'waiting_approval') return;
    if (Object.keys(approvals).length > 0) return;

    const lastTurn = detail.turns[detail.turns.length - 1];
    if (!lastTurn) return;
    const hasPendingQuestion = lastTurn.blocks.some(
      (b) => b.kind === 'approval' && (!b.snapshot?.resolution || b.snapshot.resolution.by === 'timeout'),
    );
    if (hasPendingQuestion) return;

    const wasInterruptedTurn =
      lastTurn.role === 'user' ||
      (lastTurn.role === 'assistant' &&
        (lastTurn.status === 'streaming' || lastTurn.status === 'stopped' || lastTurn.status === 'error'));
    if (!wasInterruptedTurn) return;

    const turnKey = `${detail.id}:${lastTurn.id ?? detail.turns.length}`;
    if (this.autoContinuedTurnKeys.has(turnKey)) return;
    this.autoContinuedTurnKeys.add(turnKey);
    appendHostLog(`[resume] auto-continue sid=${detail.id} key=${turnKey}`);
    void this.send('应用刚才被系统回收导致生成中断，请接着上文未完成的部分继续完成（已输出的内容不要重复）。', {
      skipRoute: true,
    });
  }

  /**
   * 逻辑会话重新打开：
   * - active full 且完整链路在 → 拉 proot 详情，和轻引擎缓存合并；
   * - active full 但 proot 已停 → 只读显示缓存，绝不在 light 里重放；
   * - active light → 正常拉轻引擎详情。
   */
  private async openLinkedSession(
    link: ConversationLink,
    cached?: SessionDetail,
    seq?: number,
  ): Promise<void> {
    const base = this.baseDetails.get(link.id) ?? cached ?? null;
    const logicalId = link.id;
    try {
      if (link.activeSide === 'full') {
        if (this.state.engine.mode === 'full' && link.fullSessionId) {
          const { session } = await this.client!.request('sessions.get', {
            sessionId: link.fullSessionId,
          });
          if (seq !== undefined && this.openSessionSeq !== seq) return;
          const merged = mergeDetail(link, base, session);
          const rawResolved = merged ?? session;
          const prevTurns =
            this.state.currentId === logicalId ? (this.state.detail?.turns ?? []) : [];
          const resolved = {
            ...rawResolved,
            turns: this.applyResolvedApprovalsToTurns(reconcileTurns(prevTurns, rawResolved.turns)),
          };
          const stillRunning =
            resolved.status === 'running' || resolved.status === 'waiting_approval';
          this.rememberDetail(logicalId, resolved);
          this.persistUiCache();
          this.patch({
            detail: resolved,
            currentId: logicalId,
            busy: resolved.status === 'running',
          });
          if (link.fullSessionId) {
            const { approvals } = await this.client!.request('approvals.list', {
              sessionId: link.fullSessionId,
            });
            if (seq !== undefined && this.openSessionSeq !== seq) return;
            const map = this.filterUnresolvedApprovals(approvals, logicalId);
            this.patch({ approvals: map });
          }
          if (!stillRunning) {
            this.reportRunActive(false);
            this.stopRunReconciler();
            const lastTurn = resolved.turns[resolved.turns.length - 1];
            const stoppedOrErrored =
              lastTurn?.status === 'stopped' || lastTurn?.status === 'error';
            const pinnedFull = this.state.sessionPins[logicalId] === 'full';
            const awaitingDeferredSeed = Boolean(
              link.fullSessionId && this.pendingFullSeeds.has(link.fullSessionId),
            );
            if (
              conversationOriginOf(link) === 'light' &&
              !stoppedOrErrored &&
              !pinnedFull &&
              !awaitingDeferredSeed
            ) {
              if (link.pendingReturn) {
                void this.runAutoReturn(link, { retry: true });
              } else {
                this.scheduleAutoReturn(logicalId, {});
              }
            }
          } else {
            this.ensureRunReconciler();
          }
          return;
        }
        // proot 已经停了：只读缓存；没有缓存就退回轻引擎侧（同样只读）
        let detail = base ?? cached ?? null;
        if (!detail && this.state.engineKind === 'light') {
          try {
            const { session } = await this.client!.request('sessions.get', {
              sessionId: link.lightSessionId,
            });
            if (seq !== undefined && this.openSessionSeq !== seq) return;
            detail = mergeDetail(link, session, null);
          } catch {
            /* 连轻侧快照也拿不到时保持当前 detail */
          }
        }
        if (seq !== undefined && this.openSessionSeq !== seq) return;
        this.patch({ detail: detail ?? this.state.detail, currentId: logicalId, busy: false });
        return;
      }

      if (this.state.engineKind === 'light') {
        const { session } = await this.client!.request('sessions.get', {
          sessionId: link.lightSessionId,
        });
        if (seq !== undefined && this.openSessionSeq !== seq) return;
        let turns = normalizeTurns(session.turns);
        const active = session.status === 'running' || session.status === 'waiting_approval';
        if (!active) {
          turns = turns.map((t) => (t.status === 'streaming' ? { ...t, status: 'done' as const } : t));
        }
        const rawDetail = mergeDetail(link, { ...session, turns }, null) ?? session;
        const prevTurns =
          this.state.currentId === logicalId ? (this.state.detail?.turns ?? []) : [];
        const detail = {
          ...rawDetail,
          turns: reconcileTurns(prevTurns, rawDetail.turns),
        };
        this.rememberDetail(logicalId, detail);
        this.rememberBaseDetail(logicalId, detail);
        this.persistUiCache();
        this.patch({ detail, currentId: logicalId, busy: false });
        const { approvals } = await this.client!.request('approvals.list', {
          sessionId: link.lightSessionId,
        });
        if (seq !== undefined && this.openSessionSeq !== seq) return;
        const map: Record<string, Approval> = {};
        for (const approval of approvals) map[approval.id] = approval;
        this.patch({ approvals: map });
        return;
      }
      // 完整链路上打开一个 active-light 逻辑会话：只读缓存
      if (seq !== undefined && this.openSessionSeq !== seq) return;
      this.patch({ detail: base ?? this.state.detail, currentId: logicalId, busy: false });
    } catch (err) {
      if (seq === undefined || this.openSessionSeq === seq) {
        this.fail(err);
      }
    }
  }

  closeSession(): void {
    this.stopRunReconciler();
    this.flushDeltas();
    this.pendingDelta.clear();
    const { detail, currentId } = this.state;
    if (detail && currentId && (!this.state.detailReadOnlyEngine || detail.turns.length > 0)) {
      this.rememberDetail(currentId, detail);
      const link = this.linkForSession(currentId);
      // 只有轻引擎侧的 detail 才值得作为 merge 基底；完整侧不要反向覆盖
      if (!link || link.activeSide === 'light') this.rememberBaseDetail(currentId, detail);
    }
    this.patch({ detail: null, currentId: null, detailLoading: false, detailReadOnlyEngine: null });
    this.persistUiCache();
  }

  async createSession(presetId: string, workspaceId?: string): Promise<void> {
    if (!this.client) return;
    this.patch({ busy: true, error: null });
    try {
      const { session } = await this.client.request('sessions.create', {
        presetId,
        ...(workspaceId ? { workspaceId } : {}),
      });
      await this.openSession(session.id);
    } catch (err) {
      this.fail(err);
    }
  }

  async openSettings(): Promise<void> {
    this.patch({
      view: 'settings',
      viewReturn: null,
      settingsRoute: null,
      settingsDirectEntry: false,
      error: null,
    });
    await this.refreshCredentials();
  }

  /** 从设置二级页跳出到全屏子页（终端/工作区/搜索/插件）时记住返回目标二级页 */
  private viewReturnSettingsRoute: AppState['settingsRoute'] = null;

  /** 工作区/搜索/终端/插件统一入口：fromSettings=true 时返回设置页（可指定返回二级页如 diagnostics） */
  private openSubView(
    view: 'files' | 'search' | 'workspace' | 'terminal' | 'plugins',
    fromSettings = false,
    returnSettingsRoute: AppState['settingsRoute'] = null,
  ): void {
    this.viewReturnSettingsRoute = fromSettings ? returnSettingsRoute : null;
    this.patch({ view, viewReturn: fromSettings ? 'settings' : null, error: null });
  }

  private closeSubView(): void {
    const returnToSettings = this.state.viewReturn === 'settings';
    const nextSettingsRoute = returnToSettings ? this.viewReturnSettingsRoute : null;
    this.viewReturnSettingsRoute = null;
    this.patch({
      view: returnToSettings ? 'settings' : 'main',
      viewReturn: null,
      ...(returnToSettings && nextSettingsRoute
        ? { settingsRoute: nextSettingsRoute, settingsDirectEntry: false }
        : {}),
    });
  }

  /** U8：工作区文件浏览（轻引擎和完整引擎） */
  openFiles(fromSettings = false, returnSettingsRoute: AppState['settingsRoute'] = null): void {
    this.openSubView('files', fromSettings, returnSettingsRoute);
  }

  closeFiles(): void {
    this.closeSubView();
  }

  /** E3 / 整页搜索：全文搜索会话 */
  openSearch(fromSettings = false, returnSettingsRoute: AppState['settingsRoute'] = null): void {
    this.openSubView('search', fromSettings, returnSettingsRoute);
  }

  closeSearch(): void {
    this.closeSubView();
  }

  /** U8：工作区页（轻引擎只有单工作区，先做只读概览 + 文件入口） */
  openWorkspace(fromSettings = false, returnSettingsRoute: AppState['settingsRoute'] = null): void {
    this.openSubView('workspace', fromSettings, returnSettingsRoute);
  }

  closeWorkspace(): void {
    this.closeSubView();
  }

  /** U8 只读终端 */
  /** 为本地执行能力模块登记一份按需租约（持有期间绝不自动卸载 proot） */
  acquireFullModuleLease(leaseId: string, kind: FullModuleLeaseKind, reason?: string): void {
    if (this.fullModuleUnmountTimer) {
      clearTimeout(this.fullModuleUnmountTimer);
      this.fullModuleUnmountTimer = null;
    }
    const next = acquireFullModuleLease(this.state.fullModule, {
      id: leaseId,
      kind,
      ...(reason ? { reason } : {}),
      now: this.now(),
    });
    if (next !== this.state.fullModule) {
      this.patch({ fullModule: next });
    }
  }

  /** 释放一份本地执行能力模块租约；全部租约归零后开启 120s 短冷却自动卸载 */
  releaseFullModuleLease(leaseId: string): void {
    const next = releaseFullModuleLease(this.state.fullModule, leaseId, this.now());
    if (next !== this.state.fullModule) {
      this.patch({ fullModule: next });
    }
    if (fullModuleLeaseCount(next) === 0 && next.releasedAt !== null) {
      this.scheduleFullModuleUnmountCheck();
    }
  }

  private scheduleFullModuleUnmountCheck(): void {
    if (this.fullModuleUnmountTimer) {
      clearTimeout(this.fullModuleUnmountTimer);
      this.fullModuleUnmountTimer = null;
    }
    if (this.state.engine.tier === 'always') return;
    if (this.state.engine.link === 'remote') return;
    this.fullModuleUnmountTimer = setTimeout(() => {
      this.fullModuleUnmountTimer = null;
      this.maybeUnmountIdleFullModule();
    }, FULL_MODULE_UNMOUNT_COOLDOWN_MS + 250);
    (this.fullModuleUnmountTimer as unknown as { unref?: () => void })?.unref?.();
  }

  private maybeUnmountIdleFullModule(): void {
    const engine = this.state.engine;
    const due = canUnmountFullModule(this.state.fullModule, {
      now: this.now(),
      engineMode: engine.mode,
      prootWarm: engine.prootWarm,
      tier: engine.tier,
      busy: engine.busy,
      pendingApprovals: engine.pendingApprovals,
      isRemote: engine.link === 'remote',
    });
    if (!due) return;
    if (this.state.links.some((l) => l.activeSide === 'full' && l.status === 'active')) {
      return;
    }
    void this.reclaimProot('module-unmount');
  }

  openTerminal(fromSettings = false, returnSettingsRoute: AppState['settingsRoute'] = null): void {
    this.acquireFullModuleLease('view:terminal', 'terminal', '打开终端');
    this.openSubView('terminal', fromSettings, returnSettingsRoute);
  }

  closeTerminal(): void {
    this.releaseFullModuleLease('view:terminal');
    this.closeSubView();
  }

  /** M2.3：插件兼容矩阵（内置快照，离线可看） */
  openPlugins(fromSettings = false, returnSettingsRoute: AppState['settingsRoute'] = null): void {
    this.openSubView('plugins', fromSettings, returnSettingsRoute);
  }

  closePlugins(): void {
    this.closeSubView();
  }

  async runShell(command: string): Promise<{
    stdout: string;
    stderr: string;
    exitCode: number;
    ms: number;
    timedOut: boolean;
    truncated: boolean;
  }> {
    if (!this.client) throw new Error('还没连上宿主');
    return this.client.request('shell.run', { command });
  }

  async searchSessions(query: string): Promise<SessionSearchHit[]> {
    if (!this.client) throw new Error('还没连上宿主');
    const { results } = await this.client.request('sessions.search', { query });
    return results;
  }

  async listWorkspace(path = '/'): Promise<{ path: string; entries: WorkspaceEntry[] }> {
    if (!this.client) throw new Error('还没连上宿主');
    return this.client.request('fs.list', { path });
  }

  async renameWorkspace(path: string, to: string): Promise<void> {
    if (!this.client) throw new Error('还没连上宿主');
    await this.client.request('fs.rename', { path, to });
  }

  async deleteWorkspace(path: string): Promise<void> {
    if (!this.client) throw new Error('还没连上宿主');
    await this.client.request('fs.delete', { path });
  }

  /**
   * 轻引擎账号 401 的恢复路径（M2.7 最小版）：
   * 切完整引擎 → 打开设置账号卡，让用户重新登录；登录后点「切回轻引擎」会用新 token 重建轻引擎。
   */
  async recoverLightAuth(): Promise<void> {
    this.clearError();
    if (this.state.engine.mode !== 'full') {
      const ok = await this.switchEngine('full');
      if (!ok) {
        this.setError('完整模式没起来；也可以在设置里给快速模式配置独立 API Key。');
        return;
      }
    }
    await this.openSettings();
    this.setError('已切到完整模式：在「DeepSeek 账号」卡点「重新登录」，成功后再切回快速模式。');
  }

  /** 账号已登录但 token 过期时，先退出再重新走 OAuth（M2.7） */
  async reloginAccount(): Promise<void> {
    await this.signOutAccount();
    await this.startAccountSignIn();
  }

  closeSettings(): void {
    this.patch({ view: 'main', settingsRoute: null, lightSetupOpen: false });
  }

  async refreshCredentials(ref = 'DEEPSEEK_API_KEY'): Promise<void> {
    if (!this.client) return;
    try {
      const { credentials } = await this.client.request('credentials.describe', { refs: [ref] });
      if (
        ref === 'DEEPSEEK_API_KEY' &&
        this.state.engineKind === 'light' &&
        !credentials.DEEPSEEK_API_KEY?.configured &&
        this.deepSeekSpeechKey
      ) {
        this.patch({
          credentials: {
            ...credentials,
            DEEPSEEK_API_KEY: { configured: true, writable: true },
          },
        });
        return;
      }
      this.patch({ credentials });
    } catch (err) {
      this.fail(err);
    }
  }

  /**
   * 统一同步 DeepSeek API Key（快速模式 / 完整模式 / 语音配置单一真源）：
   * 无论用户在「设置 → API Key」「模型提供商 → DeepSeek」「快速模式配置」还是「语音配置 → DeepSeek 官方」
   * 填写或清除 DeepSeek sk-... 密钥，都统一写入本地安全存储并双向同步到轻引擎与完整引擎宿主。
   */
  private async syncUnifiedDeepSeekApiKey(
    rawKey: string,
    opts: { pushToHost?: boolean; syncLight?: boolean } = {},
  ): Promise<void> {
    const trimmed = rawKey.trim();
    const prevKey = this.deepSeekSpeechKey ?? '';
    this.deepSeekSpeechKey = trimmed || null;
    await saveDeepSeekSpeechKey(trimmed);

    if (opts.syncLight !== false) {
      const base = this.lightSetup ?? (await this.engineDeps.loadLightConfig().catch(() => null));
      if (!base || isDeepSeekEndpoint(base.baseURL)) {
        const nextSetup = normalizeSetup({
          ...(base ?? DEEPSEEK_DEFAULT),
          apiKey: trimmed,
        });
        this.lightSetup = nextSetup;
        await saveLightConfig(nextSetup).catch(() => undefined);
        if (this.lightDaemonWsUrl) {
          void configureNativeLightDaemon(JSON.stringify(nextSetup));
        }
      }
    }

    if (opts.pushToHost !== false && this.client && this.state.engineKind !== 'light') {
      if (trimmed || prevKey) {
        try {
          await this.client.request('credentials.set', { ref: 'DEEPSEEK_API_KEY', value: trimmed });
          await this.refreshCredentials('DEEPSEEK_API_KEY');
        } catch {
          // 宿主暂不支持或只读时忽略，本地统一密钥仍已持久化生效
        }
      }
    } else if (this.state.engineKind === 'light' || this.state.engineKind === null) {
      this.patch({
        credentials: {
          ...this.state.credentials,
          DEEPSEEK_API_KEY: { configured: Boolean(trimmed), writable: true },
        },
      });
    }

    this.refreshVoiceState();
  }

  /** 切到本机完整模式时，若宿主尚未存 DEEPSEEK_API_KEY 而本地统一密钥已存在，自动同步过去 */
  private async syncUnifiedDeepSeekKeyToFullHost(): Promise<void> {
    if (!this.client || this.state.engineKind !== 'proot') return;
    try {
      const { credentials } = await this.client.request('credentials.describe', {
        refs: ['DEEPSEEK_API_KEY'],
      });
      if (credentials.DEEPSEEK_API_KEY?.configured) {
        this.patch({ credentials });
        return;
      }
      await this.ensureVoiceCredentialsLoaded();
      const unified =
        this.deepSeekSpeechKey ||
        (this.lightSetup && isDeepSeekEndpoint(this.lightSetup.baseURL)
          ? this.lightSetup.apiKey?.trim() || null
          : null);
      if (!unified) {
        this.patch({ credentials });
        return;
      }
      await this.client.request('credentials.set', { ref: 'DEEPSEEK_API_KEY', value: unified });
      await this.refreshCredentials('DEEPSEEK_API_KEY');
      appendHostLog('[voice] synced unified DEEPSEEK_API_KEY to full proot host');
    } catch {
      // 忽略自动同步失败，不打扰主流程
    }
  }

  async saveCredential(ref: string, value: string): Promise<boolean> {
    try {
      if (this.client) {
        await this.client.request('credentials.set', { ref, value });
      } else if (ref !== 'DEEPSEEK_API_KEY') {
        return false;
      }
      if (ref === 'DEEPSEEK_API_KEY') {
        await this.syncUnifiedDeepSeekApiKey(value, { pushToHost: false });
        if (this.state.engineKind === 'light') {
          await this.refreshProviders().catch(() => undefined);
        }
      }
      if (this.client) {
        await this.refreshCredentials(ref);
      }
      return true;
    } catch (err) {
      this.fail(err);
      return false;
    }
  }

  /* ------------------------ 分享进来的内容 ------------------------ */

  /**
   * 冷启动 / 回前台时读一次「分享到锦囊」。
   * 文字进输入框；文件已由原生收件复制进 workspace/uploads，直接挂进待发列表。
   */
  async consumeShare(): Promise<void> {
    try {
      const share = await intakeShare();
      if (!share) return;
      if (share.files.length > 0) this.appendIntake(share.files);
      if (share.errors?.length) this.setError(share.errors[0] ?? '有附件没能读取');
      if (share.text) this.patch({ pendingShare: { text: share.text } });
    } catch (err) {
      // 分享方没给读权限 / 文件被删：别让未捕获的 Promise 抛到红屏，给人话提示
      this.setError(err instanceof Error ? err.message : '读取分享内容失败');
    }
  }

  /** 桌面小组件 / 快捷方式 / 悬浮桌宠深链处理（等待冷启动引擎就绪后再发起提问） */
  async handleWidgetDeepLink(url: string): Promise<void> {
    const queryIndex = url.indexOf('?');
    const query = queryIndex >= 0 ? url.slice(queryIndex + 1) : '';
    const params = new Map<string, string>();
    for (const pair of query.split('&')) {
      if (!pair) continue;
      const eq = pair.indexOf('=');
      const rawKey = eq >= 0 ? pair.slice(0, eq) : pair;
      const rawVal = eq >= 0 ? pair.slice(eq + 1) : '';
      try {
        const key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
        const val = decodeURIComponent(rawVal.replace(/\+/g, ' '));
        params.set(key, val);
      } catch {
        // 忽略非法转义参数
      }
    }
    const draftText = (params.get('draft') ?? '').trim();
    const autoSend = params.get('autoSend') === 'true';
    const wantNewChat = params.get('newChat') === 'true';
    const action = (params.get('action') ?? '').trim();
    const fileParam = (params.get('file') ?? '').trim();
    const wantFocus =
      params.get('focus') === 'true' || wantNewChat || action === 'screenshot';

    // 切回主视图，避免用户停在设置/文件页时点小组件/桌宠看似无反应
    this.patch({
      view: 'main',
      settingsRoute: null,
      lightSetupOpen: false,
      connectModalOpen: false,
    });

    if (action === 'resume') {
      // 「回活跃会话」保留当前会话不关闭；如果当前在首页但已有运行中的会话则自动打开
      if (!this.state.currentId) {
        const running = this.state.sessions.find(
          (s) => s.status === 'running' || s.status === 'waiting_approval',
        );
        if (running) {
          void this.openSession(running.id);
        }
      }
      return;
    }

    if (action === 'screenshot') {
      if (fileParam) {
        const cleanUri = fileParam.startsWith('file://') || fileParam.startsWith('content://')
          ? fileParam
          : `file://${fileParam}`;
        const fileName = cleanUri.split('/').pop()?.split('?')[0] || `pet-shot-${Date.now()}.png`;
        void this.attachFiles([{ uri: cleanUri, name: fileName, mime: 'image/png' }]);
      }
      this.patch({ composerFocusNonce: this.state.composerFocusNonce + 1 });
      return;
    }

    if (action === 'voice') {
      this.patch({ composerVoiceNonce: this.state.composerVoiceNonce + 1 });
      return;
    }

    if (wantNewChat || (draftText && this.state.currentId)) {
      this.closeSession();
    }
    if (wantFocus && !autoSend) {
      this.patch({ composerFocusNonce: this.state.composerFocusNonce + 1 });
    }
    if (!draftText) return;

    if (!autoSend) {
      this.setPendingShareText(draftText);
      return;
    }

    if (this.engineStartInFlight) {
      await this.engineStartInFlight.catch(() => undefined);
    }
    if (this.state.conn !== 'connected' && this.state.engineKind !== 'proot' && this.state.engineKind !== 'remote') {
      await this.connectLightEffect();
    }
    const sent = await this.startWith(draftText);
    if (!sent) {
      this.setPendingShareText(draftText);
      this.patch({ composerFocusNonce: this.state.composerFocusNonce + 1 });
    }
  }

  setPendingShareText(text: string): void {
    if (!text) return;
    this.patch({ pendingShare: { text } });
  }

  /** 首页取走分享来的文字（取完清掉，只填一次输入框） */
  takeShareText(): string | null {
    const text = this.state.pendingShare?.text;
    if (!text) return null;
    this.patch({ pendingShare: null });
    return text;
  }

  /* ------------------------ 模型提供商 ------------------------ */

  private async ensureUnifiedProvidersLoaded(): Promise<UnifiedProviderRegistry> {
    if (!this.unifiedProvidersLoaded) {
      this.unifiedProviders = await loadUnifiedProviders().catch(() => ({
        entries: [],
        pendingRemovals: [],
      }));
      this.unifiedProvidersLoaded = true;
    }
    return this.unifiedProviders;
  }

  private async persistUnifiedProviders(next: UnifiedProviderRegistry): Promise<void> {
    this.unifiedProviders = next;
    this.unifiedProvidersLoaded = true;
    await saveUnifiedProviders(next).catch(() => undefined);
  }

  /** 切入本机完整模式时，把快速模式下新增/删除的第三方模型提供商双向同步给 proot 宿主 */
  private async syncUnifiedProvidersToFullHost(): Promise<void> {
    if (!this.client || this.state.engineKind !== 'proot') return;
    try {
      let reg = await this.ensureUnifiedProvidersLoaded();

      // 1. 先消费在快速模式下删除的提供商
      if (reg.pendingRemovals.length > 0) {
        const remaining: string[] = [];
        for (const removedId of reg.pendingRemovals) {
          try {
            await this.client.request('providers.remove', { id: removedId });
          } catch {
            // 宿主本来就没有或已删除，不再重试
          }
        }
        reg = { ...reg, pendingRemovals: remaining };
        await this.persistUnifiedProviders(reg);
      }

      // 2. 兼容老版本只在 lightSetup 里保存过的非 DeepSeek 渠道
      if (
        this.lightSetup &&
        this.lightSetup.baseURL &&
        !isDeepSeekEndpoint(this.lightSetup.baseURL) &&
        this.lightSetup.apiKey?.trim()
      ) {
        const setupBase = this.lightSetup.baseURL.trim().replace(/\/+$/, '').toLowerCase();
        const exists = reg.entries.some(
          (e) => e.baseURL.trim().replace(/\/+$/, '').toLowerCase() === setupBase,
        );
        if (!exists) {
          const fallbackId =
            (this.lightSetup.providerName ?? '')
              .trim()
              .toLowerCase()
              .replace(/[^a-z0-9-]+/g, '-')
              .replace(/^-+|-+$/g, '') || 'custom-light';
          reg = upsertUnifiedProvider(reg, {
            id: fallbackId,
            mode: 'custom',
            displayName: this.lightSetup.providerName?.trim() || '自定义模型渠道',
            baseURL: this.lightSetup.baseURL.trim().replace(/\/+$/, ''),
            api: 'openai-completions',
            models: this.lightSetup.model
              ? [{ id: this.lightSetup.model, name: this.lightSetup.model }]
              : [],
            apiKey: this.lightSetup.apiKey.trim(),
            configured: true,
          });
          await this.persistUnifiedProviders(reg);
        }
      }

      // 3. 把本地统一注册表里有 Key 但完整宿主缺失的提供商补推过去
      const { providers: initialHostRows } = await this.client.request('providers.list', {});
      const hostIds = new Set(initialHostRows.map((r) => r.id));
      let pushedAny = false;
      for (const entry of reg.entries) {
        if (hostIds.has(entry.id) || !entry.apiKey?.trim()) continue;
        try {
          if (entry.mode === 'catalog') {
            await this.client.request('providers.save', {
              mode: 'catalog',
              id: entry.id,
              apiKey: entry.apiKey,
              ...(entry.baseURL ? { baseURL: entry.baseURL } : {}),
            });
          } else {
            await this.client.request('providers.save', {
              mode: 'custom',
              id: entry.id,
              ...(entry.displayName ? { displayName: entry.displayName } : {}),
              baseURL: entry.baseURL,
              api: entry.api,
              models: entry.models,
              apiKey: entry.apiKey,
            });
          }
          pushedAny = true;
        } catch {
          // 单个渠道同步失败不阻断其余渠道
        }
      }

      const finalHostRows = pushedAny
        ? (await this.client.request('providers.list', {})).providers
        : initialHostRows;
      const merged = mergeHostProvidersIntoRegistry(reg, finalHostRows);
      await this.persistUnifiedProviders(merged);
      if (JSON.stringify(finalHostRows) !== JSON.stringify(this.state.providers)) {
        this.patch({ providers: finalHostRows });
      }
      if (pushedAny) {
        appendHostLog('[providers] synced unified providers to full proot host');
        void this.refreshModels();
      }
    } catch {
      // 忽略自动同步异常，不打扰主连接流程
    }
  }

  async refreshProviders(): Promise<void> {
    // 快速模式与未连接本机态：统一从手机端提供商注册表派生（与完整模式口径严格一致，不把默认 DeepSeek 误计为 1 个）
    if (this.state.engineKind === 'light' || this.state.engineKind === null) {
      const reg = await this.ensureUnifiedProvidersLoaded();
      const providers = deriveLightProviderRows(reg, this.lightSetup);
      if (JSON.stringify(providers) !== JSON.stringify(this.state.providers)) {
        this.patch({ providers });
      }
      return;
    }
    if (!this.client) return;
    try {
      const { providers } = await this.client.request('providers.list', {});
      // 本机完整模式：把宿主上的提供商同步镜像到手机端统一注册表，确保切回快速模式数量与列表一致
      if (this.state.engineKind === 'proot') {
        const reg = await this.ensureUnifiedProvidersLoaded();
        const merged = mergeHostProvidersIntoRegistry(reg, providers);
        if (JSON.stringify(merged) !== JSON.stringify(reg)) {
          await this.persistUnifiedProviders(merged);
        }
      }
      if (JSON.stringify(providers) !== JSON.stringify(this.state.providers)) {
        this.patch({ providers });
      }
    } catch {
      if (this.state.providers.length > 0) this.patch({ providers: [] });
    }
  }

  /** 用 Base URL + Key 去服务商拉模型；失败抛错给对话框显示 */
  async discoverProviderModels(input: {
    baseURL: string;
    api: ProviderProtocol;
    apiKey?: string;
  }): Promise<ProviderModel[]> {
    if (!this.client) {
      if (this.state.engineKind === 'proot' || this.state.engineKind === 'remote') {
        throw new Error('还没连上宿主');
      }
      const models = await listProviderModels({
        baseURL: input.baseURL.trim().replace(/\/+$/, ''),
        ...(input.apiKey?.trim() ? { apiKey: input.apiKey.trim() } : {}),
      });
      if (models.length === 0) {
        throw new Error('服务商没有返回模型；检查 Base URL / API Key');
      }
      return models;
    }
    const { models } = await this.client.request('providers.discover', input);
    return models;
  }

  async saveProvider(input: RequestParams['providers.save']): Promise<void> {
    // 轻引擎（及首装尚未连接轻引擎的 null 态）只有一条模型渠道，配置在 App 侧
    if (this.state.engineKind === 'light' || this.state.engineKind === null) {
      await this.saveLightProvider(input);
      return;
    }
    if (!this.client) return;
    const { providers } = await this.client.request('providers.save', input);
    this.patch({ providers });

    // 本机完整模式：同步记录到手机端统一提供商注册表，切到快速模式后列表与个数严格一致
    if (this.state.engineKind === 'proot') {
      const reg = await this.ensureUnifiedProvidersLoaded();
      const savedRow = providers.find((p) => p.id === input.id);
      const apiKey = input.apiKey?.trim() ?? '';
      const entryMeta =
        input.mode === 'catalog'
          ? this.state.providerCatalog.find((c) => c.id === input.id)
          : undefined;
      let nextReg = upsertUnifiedProvider(reg, {
        id: input.id,
        mode: input.mode,
        displayName:
          savedRow?.displayName ||
          (input.mode === 'custom' ? input.displayName?.trim() : entryMeta?.displayName) ||
          input.id,
        baseURL:
          savedRow?.baseURL ||
          input.baseURL?.trim() ||
          entryMeta?.defaultBaseURL ||
          '',
        api:
          input.mode === 'custom'
            ? input.api
            : savedRow?.api === 'openai-responses' || savedRow?.api === 'anthropic-messages'
              ? savedRow.api
              : 'openai-completions',
        models:
          savedRow?.models.length
            ? savedRow.models
            : input.mode === 'custom'
              ? input.models
              : [],
        ...(apiKey ? { apiKey } : {}),
        configured: savedRow?.configured ?? Boolean(apiKey),
      });
      nextReg = mergeHostProvidersIntoRegistry(nextReg, providers);
      await this.persistUnifiedProviders(nextReg);
    }

    // 若在完整模式下配置了 DeepSeek 提供商 Key，同步进全模式统一密钥池，避免切快速模式或朗读时找不到 Key
    const apiKey = input.apiKey?.trim() ?? '';
    const isDs =
      input.mode === 'custom'
        ? isDeepSeekEndpoint(input.baseURL)
        : input.id.toLowerCase() === 'deepseek' || isDeepSeekEndpoint(input.baseURL ?? '');
    if (apiKey && isDs) {
      await this.syncUnifiedDeepSeekApiKey(apiKey, { pushToHost: true });
    }
    // 新渠道的模型要能马上出现在会话的模型选择里
    void this.refreshModels();
  }

  /** M2.5：把 ProvidersCard 的保存落到轻引擎单渠道并写入统一提供商注册表；失败不覆盖旧配置 */
  private async saveLightProvider(input: RequestParams['providers.save']): Promise<void> {
    const reg = await this.ensureUnifiedProvidersLoaded();
    const existingEntry = reg.entries.find((e) => e.id === input.id);

    if (input.mode === 'catalog') {
      // 第三方目录（OpenRouter / SiliconFlow / OpenAI …）：目录只给默认地址，
      // 轻引擎用它拉一次模型列表，取第一个可用模型作为单渠道。
      const entry = this.state.providerCatalog.find((item) => item.id === input.id);
      if (!entry) throw new Error('没找到这个内置提供商；刷新目录或改用手动配置');
      const baseURL = (input.baseURL?.trim() || entry.defaultBaseURL || existingEntry?.baseURL || '').replace(
        /\/+$/,
        '',
      );
      if (!baseURL) throw new Error('这个提供商没有默认地址，请手动填写 API 地址');
      const apiKey = input.apiKey.trim() || existingEntry?.apiKey?.trim() || '';
      if (!apiKey) throw new Error('先填 API Key');
      const models = await this.discoverProviderModels({
        baseURL,
        api: 'openai-completions',
        apiKey,
      });
      const model = models[0]?.id;
      if (!model) throw new Error('这个提供商没有返回可用模型，检查 Key 或换一个地址');
      const previous = this.lightSetup;
      const { authMode: _authMode, authToken: _authToken, ...base } = previous ?? DEEPSEEK_DEFAULT;
      const setup = normalizeSetup({
        ...base,
        baseURL,
        apiKey,
        model,
        providerName: entry.displayName || previous?.providerName || entry.id,
      });
      await this.connectLight(setup);
      if (this.state.engineKind !== 'light' || this.state.conn !== 'connected') {
        this.lightSetup = previous;
        throw new Error('新渠道没连上，旧配置未覆盖；检查 Base URL / API Key / 模型名');
      }
      const nextReg = upsertUnifiedProvider(reg, {
        id: input.id,
        mode: 'catalog',
        displayName: entry.displayName || input.id,
        baseURL,
        api: 'openai-completions',
        models: models.slice(0, 50),
        apiKey,
        configured: true,
      });
      await this.persistUnifiedProviders(nextReg);
      await this.refreshProviders();
      void this.refreshModels();
      return;
    }

    const setup = this.lightSetup ?? DEEPSEEK_DEFAULT;
    const effectiveKey = input.apiKey?.trim() || existingEntry?.apiKey?.trim() || '';
    const next = applyProviderSave(setup, {
      mode: 'custom',
      baseURL: input.baseURL,
      api: input.api,
      models: input.models,
      ...(input.displayName ? { displayName: input.displayName } : {}),
      ...(effectiveKey ? { apiKey: effectiveKey } : {}),
    });
    const previous = this.lightSetup;
    await this.connectLight(next);
    if (this.state.engineKind !== 'light' || this.state.conn !== 'connected') {
      // connectLight 只有连上才写 SecureStore，这里恢复内存里的旧 setup 以免下次重连读错
      this.lightSetup = previous;
      throw new Error('新渠道没连上，旧配置未覆盖；检查 Base URL / API Key / 模型名');
    }
    const nextReg = upsertUnifiedProvider(reg, {
      id: input.id,
      mode: 'custom',
      displayName: input.displayName?.trim() || existingEntry?.displayName || input.id,
      baseURL: input.baseURL.trim().replace(/\/+$/, ''),
      api: input.api,
      models: input.models,
      ...(effectiveKey ? { apiKey: effectiveKey } : {}),
      configured: Boolean(effectiveKey || existingEntry?.configured),
    });
    await this.persistUnifiedProviders(nextReg);
    await this.refreshProviders();
    void this.refreshModels();
  }

  async refreshProviderCatalog(): Promise<void> {
    if (!this.client) return;
    try {
      const { providers } = await this.client.request('providers.catalog', {});
      if (JSON.stringify(providers) !== JSON.stringify(this.state.providerCatalog)) {
        this.patch({ providerCatalog: providers });
      }
    } catch {
      /* 老宿主没有这个接口就当没有目录 */
    }
  }

  async removeProvider(id: string): Promise<void> {
    // 快速模式 / 未连接本机态：从统一注册表移除，并在下次切入完整模式时同步删除宿主侧记录
    if (this.state.engineKind === 'light' || this.state.engineKind === null) {
      const reg = await this.ensureUnifiedProvidersLoaded();
      const target = reg.entries.find((e) => e.id === id);
      const nextReg = removeUnifiedProvider(reg, id, true);
      await this.persistUnifiedProviders(nextReg);

      // 若快速模式当前正好挂在这个被删除的第三方渠道上，回落到 DeepSeek 默认渠道
      const removedBase = target?.baseURL.trim().replace(/\/+$/, '').toLowerCase();
      const currentBase = this.lightSetup?.baseURL.trim().replace(/\/+$/, '').toLowerCase();
      const matchesCurrent =
        Boolean(currentBase && !isDeepSeekEndpoint(currentBase)) &&
        (!removedBase || removedBase === currentBase);
      if (matchesCurrent) {
        const token = await loadAccountToken().catch(() => null);
        const dsKey = this.deepSeekSpeechKey || (await loadDeepSeekSpeechKey().catch(() => null));
        if (token || dsKey) {
          const fallbackSetup = normalizeSetup({
            ...DEEPSEEK_DEFAULT,
            apiKey: dsKey ?? '',
            ...(token ? { authMode: 'account' as const, authToken: token, providerName: 'DeepSeek 账号' } : {}),
          });
          await this.connectLight(fallbackSetup);
        } else {
          this.lightSetup = null;
        }
      }
      await this.refreshProviders();
      void this.refreshModels();
      return;
    }

    if (!this.client) return;
    try {
      const { providers } = await this.client.request('providers.remove', { id });
      if (this.state.engineKind === 'proot') {
        const reg = await this.ensureUnifiedProvidersLoaded();
        const nextReg = mergeHostProvidersIntoRegistry(
          removeUnifiedProvider(reg, id, false),
          providers,
        );
        await this.persistUnifiedProviders(nextReg);
      }
      this.patch({ providers });
      void this.refreshModels();
    } catch (err) {
      this.fail(err);
    }
  }

  /* ------------------------ 账号登录 ------------------------ */

  /** 读一次账号状态；保证双引擎（轻/完整）登录态同步一致 */
  async refreshAccount(): Promise<void> {
    const localToken = await loadAccountToken();
    if (this.client) {
      try {
        const { account } = await this.client.request('account.state', {});
        if (account && account.status === 'credential-stored') {
          if (JSON.stringify(account) !== JSON.stringify(this.state.account)) {
            this.applyAccount(account);
          }
          return;
        }
      } catch {
        // 宿主暂不支持或报错时，回退到本地凭据
      }
    }
    // 本地已持有登录凭据，保持 credential-stored 状态
    if (localToken && localToken.trim().length > 0) {
      if (this.state.account?.status !== 'credential-stored') {
        this.patch({
          account: {
            status: 'credential-stored',
            attempt: null,
            links: {
              usageUrl: 'https://platform.deepseek.com/usage',
              topUpUrl: 'https://platform.deepseek.com/top_up',
            },
          },
        });
        void this.refreshModels();
        void this.refreshCredentials();
      }
    } else {
      if (this.state.account !== null && this.state.account.status !== 'signed-out') {
        this.patch({
          account: { status: 'signed-out', attempt: null, links: { usageUrl: '', topUpUrl: '' } },
        });
      }
    }
  }

  /** 等桥真正连上：切引擎后 mode 会先变成 full，client 可能晚一拍 */
  private async waitForClient(timeoutMs = 10000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.client) return true;
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    return this.client !== null;
  }

  /**
   * 开始浏览器登录。
   *
   * 手机本机（轻引擎 / 完整模式）统一走内置 WebView PKCE 登录，
   * 登录成功后原子双写 SecureStore 和 .credentials.yaml (0600)，双引擎完全互通。
   * 连接远程电脑宿主时，走远程宿主的 account.signIn。
   */
  async startAccountSignIn(): Promise<void> {
    const remoteHostFlow = this.state.engineKind === 'remote';
    if (!remoteHostFlow) {
      this.patch({ error: null, accountAuth: null });
      try {
        const attempt: DeepseekAuthAttempt = await startDeepseekAuth();
        this.patch({ accountAuth: attempt });
      } catch (err) {
        this.fail(err);
      }
      return;
    }
    // 远程电脑宿主：走宿主的浏览器 OAuth
    if (!(await this.waitForClient())) {
      this.setError('电脑宿主还没连接就绪，请稍后再试。');
      return;
    }
    const client = this.client;
    if (!client) {
      this.setError('电脑宿主连接已断开，请重试。');
      return;
    }
    this.pendingSignIn = true;
    this.openedAttemptId = null;
    this.patch({ busy: true, error: null });
    try {
      const { account } = await client.request('account.signIn', {});
      this.applyAccount(account);
    } catch (err) {
      this.fail(err);
    } finally {
      this.patch({ busy: false });
    }
  }

  /**
   * 内置 WebView 的授权回调：用 code 换 token（双引擎共用）。
   * 由 AccountAuthModal 在拦截到 redirectUri 时调用。
   */
  async completeAccountAuth(callbackUrl: string): Promise<void> {
    const attempt = this.state.accountAuth;
    if (!attempt) return;
    const parsed = parseAuthCallback(callbackUrl);
    if (!parsed.code) {
      this.patch({ accountAuth: null });
      this.setError(parsed.error ? `DeepSeek 登录没有完成：${parsed.error}` : '授权回调里没有 code，请重新登录。');
      return;
    }
    if (parsed.state !== attempt.state) {
      this.patch({ accountAuth: null });
      this.setError('授权回调校验失败（state 不匹配），请重新登录。');
      return;
    }
    try {
      const { token } = await exchangeDeepseekCode(attempt, parsed.code);
      // 原子保存：同时写入 SecureStore 与 .credentials.yaml (0600)
      await saveAccountToken(token);
      this.patch({
        accountAuth: null,
        error: null,
        account: {
          status: 'credential-stored',
          attempt: null,
          links: {
            usageUrl: 'https://platform.deepseek.com/usage',
            topUpUrl: 'https://platform.deepseek.com/top_up',
          },
        },
      });
      // 首装未连过轻引擎（engineKind === null）或原本已在轻引擎：都必须用新账号 token 强制连接一次轻引擎，
      // 再立刻刷新模型与提供商目录，避免出现“登录后仍显示没有可用模型”。
      if (this.state.engineKind !== 'proot' && this.state.engineKind !== 'remote') {
        await this.connectLightEffect({ force: true });
      }
      await this.refreshModels();
      await this.refreshProviders();
      void this.refreshCredentials();
    } catch (err) {
      this.patch({ accountAuth: null });
      this.fail(err);
    }
  }

  /** 手动重开当前这次的授权页（浏览器被关掉时用） */
  openAccountAuthPage(): void {
    const attempt = this.state.account?.attempt;
    if (attempt?.authorizeUrl) this.openInAppBrowser(attempt.authorizeUrl);
  }

  async cancelAccountSignIn(): Promise<void> {
    const attempt = this.state.account?.attempt;
    this.pendingSignIn = false;
    this.authBrowserOpened = false;
    this.patch({ accountAuth: null });
    if (!this.client || !attempt) return;
    try {
      const { account } = await this.client.request('account.cancelSignIn', { attemptId: attempt.id });
      this.applyAccount(account);
    } catch (err) {
      this.fail(err);
    }
  }

  async signOutAccount(): Promise<void> {
    // 轻引擎的 token 存在 SecureStore，先清掉；完整引擎再走宿主 signOut
    await clearAccountToken();
    if (!this.client) {
      this.patch({
        account: { status: 'signed-out', attempt: null, links: { usageUrl: '', topUpUrl: '' } },
      });
      return;
    }
    try {
      const { account } = await this.client.request('account.signOut', {});
      this.applyAccount(account);
    } catch (err) {
      this.fail(err);
    }
  }

  /** 账号状态落地 + waiting-browser 时把授权页交给浏览器（每次尝试只开一次） */
  private applyAccount(account: AccountState): void {
    const wasSignedIn = this.state.account?.status === 'credential-stored';
    if (account.status === 'credential-stored') this.pendingSignIn = false;
    this.patch({ account });
    // 登录状态一变，宿主上的模型目录也会变（多/少 deepseek-account 渠道），立刻刷新
    const isSignedIn = account.status === 'credential-stored';
    if (wasSignedIn !== isSignedIn) {
      void this.refreshModels();
      void this.refreshCredentials();
    }
    // 登录成功：把 App 内置的授权页收掉（留 0.8s 让用户看到“授权成功”）
    if (isSignedIn && this.authBrowserOpened) {
      this.authBrowserOpened = false;
      setTimeout(() => {
        if (this.state.inAppBrowserUrl) this.patch({ inAppBrowserUrl: null });
      }, 800);
    }
    const attempt = account.attempt;
    if (attempt?.phase !== 'waiting-browser' || !attempt.authorizeUrl) return;
    // 不是本机发起的、已经过期的尝试，一律不自动开浏览器 —— 那只会给用户一个"授权失败"
    if (!this.pendingSignIn) return;
    if (typeof attempt.expiresAt === 'number' && attempt.expiresAt <= Date.now()) return;
    if (this.openedAttemptId === attempt.id) return;
    this.openedAttemptId = attempt.id;
    this.pendingSignIn = false;
    // 授权页在 App 内置浏览器里打开，不再跳到系统浏览器
    this.authBrowserOpened = true;
    this.openInAppBrowser(attempt.authorizeUrl);
  }

  setDraftPreset(presetId: string): void {
    this.patch({ draftPresetId: presetId });
  }

  /** 抽屉里展开工作区后选择：下一条新会话用它，不再跳转页面 */
  setDraftWorkspace(workspaceId: string | null): void {
    this.patch({ draftWorkspaceId: workspaceId });
    this.persistUiCache();
  }

  /**
   * 首页输入框直接开聊：用当前选中的锦囊建会话，再把这句话（及暂存附件）发出去。
   * 标题先取这句话的前 18 个字（如果没打字只发了附件，取首个附件文件名），之后可以再让模型改。
   */
  /** 路由输入：附件只取分类需要的字段 */
  private routeAttachments(): Array<{ name: string; mime?: string; bytes?: number; kind: string }> {
    return this.state.pendingAttachments.map((item) => ({
      name: item.name,
      ...(item.displayName ? { displayName: item.displayName } : {}),
      ...(item.mime ? { mime: item.mime } : {}),
      ...(typeof item.bytes === 'number' ? { bytes: item.bytes } : {}),
      kind: item.kind,
    }));
  }

  private currentPin(): 'light' | 'full' | null {
    const id = this.state.currentId;
    return id ? this.state.sessionPins[id] ?? null : null;
  }

  async startWith(
    text: string,
    options?: {
      planOnly?: boolean;
      planMode?: boolean;
      forceFull?: boolean;
      skipRoute?: boolean;
      preferLightForMcp?: boolean;
    },
  ): Promise<boolean> {
    const trimmed = text.trim();
    const hasAttachments = this.state.pendingAttachments.length > 0;
    if (!trimmed && !hasAttachments) return false;
    this.noteUserActivity();
    if (!this.mcpServersLoadedOnce && !options?.skipRoute && this.state.mcpServers.length === 0) {
      await this.refreshMcpServers().catch(() => undefined);
    }
    const strippedSkill = stripSkillPrefixFromText(trimmed);
    const routeInputText = strippedSkill ? strippedSkill.userText : trimmed;
    const wantsMobileMcp = Boolean(
      options?.preferLightForMcp ||
        (!options?.forceFull && textTargetsEnabledMcp(routeInputText, this.state.mcpServers)),
    );
    // 新会话命中手机端 MCP 工具但当前仍停在完整引擎：自动切回进程内轻引擎，保证 mcp_search_tools / mcp_call_tool 可用
    if (wantsMobileMcp && this.state.engineKind !== 'light') {
      this.preferInProcessLightHost = true;
      await this.switchEngine('light');
    }
    if (
      this.state.engineKind === 'light' &&
      (this.hasActiveMcpTools() || wantsMobileMcp || (routeInputText && isExtensionInstallIntent(routeInputText)) || this.hasCustomSkills())
    ) {
      await this.ensureInProcessLightHostForExtensionTools();
    }
    if (!this.client || this.state.conn !== 'connected') {
      if (this.state.engine.mode === 'starting-proot') {
        this.setError('完整模式正在启动，请稍候片刻再发送');
      } else if (!this.state.engine.lightReady) {
        this.setError('还没有可用模型：先在「设置 → DeepSeek 账号 / 模型提供商」登录或配置渠道，再发送。');
      } else {
        this.setError('引擎正在唤醒中，请稍候片刻再发送');
      }
      return false;
    }
    // 连上了但没有凭据：不要发起注定 MISSING_CREDENTIAL 的请求，也别吐底层日志
    const readiness = modelReadiness({
      accountStatus: this.state.account?.status,
      credentials: this.state.credentials,
      providers: this.state.providers,
      engineKind: this.state.engineKind,
      lightReady: this.state.engine.lightReady,
    });
    if (
      !readiness.modelReady &&
      this.state.engineKind === 'proot'
    ) {
      this.setError(
        '还没有可用的模型：先登录 DeepSeek 账号，或在「设置 → 模型提供商 / API Key」配置渠道，再发送消息。',
      );
      return false;
    }
    // 预路由在创建会话之前：错误/不支持时不建会话、不丢草稿；计划模式、非本地技能与手机端 MCP 对话保持在轻引擎（绝不把 SKILL.md 里的桌面命令误路由进完整引擎）
    const route: RouteTurnResult =
      options?.planOnly || options?.skipRoute || wantsMobileMcp
        ? {
            target: 'light',
            reason: options?.planOnly ? 'plan-only' : wantsMobileMcp ? 'mobile-mcp' : 'skill-light',
            confidence: 1,
            signals: [],
            text: trimmed,
            override: null,
          }
        : routeTurn({
            text: routeInputText,
            attachments: this.routeAttachments(),
            manualPin: options?.forceFull ? 'full' : null,
            activeFull: this.state.engine.mode === 'full',
            autoRoute: this.state.autoRoute,
            engine: this.state.engine,
          });
    if (route.target === 'blocked-unsupported') {
      this.setError(`暂不支持：${route.reason}`);
      return false;
    }
    if (
      route.override === 'light' &&
      this.state.engine.mode === 'full'
    ) {
      this.setError('请等待当前任务结束后再发，或新建会话继续。');
      return false;
    }
    if (route.target === 'full' && this.state.engine.mode !== 'full') {
      const guard = canSwitch(this.state.engine, 'full');
      if (!guard.ok || !this.engineDeps.hostAvailable) {
        this.setError(
          !this.engineDeps.hostAvailable
            ? '当前设备暂不支持此本地工具能力'
            : (guard.reason ?? '本地工具正在准备中，请稍候再试'),
        );
        return false;
      }
    }
    const outgoing = strippedSkill ? trimmed : route.text;
    const presetId = this.state.draftPresetId ?? this.state.caps?.presets[0]?.id ?? 'standard';
    const rawDraftModel =
      this.state.engineKind === 'proot'
        ? (this.state.fullModelPreference ?? this.state.defaultModel)
        : this.state.defaultModel;
    const draftModel =
      rawDraftModel &&
      (this.state.engineKind !== 'proot' ||
        (this.state.models.length > 0
          ? this.state.models.some(
              (m) => m.provider === rawDraftModel.provider && m.id === rawDraftModel.model,
            )
          : rawDraftModel.provider !== 'light'))
        ? rawDraftModel
        : undefined;
    const draftPermission = this.state.defaultPermission;
    const rawTitle = strippedSkill?.displayText || outgoing || this.state.pendingAttachments[0]?.name || '新会话';
    this.patch({ busy: true, error: null });
    try {
      const draftWorkspaceId =
        this.state.engineKind !== 'light' && this.state.draftWorkspaceId === 'workspace'
          ? null
          : this.state.draftWorkspaceId;
      const { session } = await this.client.request('sessions.create', {
        presetId,
        ...(draftWorkspaceId ? { workspaceId: draftWorkspaceId } : {}),
        title: rawTitle.length > 18 ? `${rawTitle.slice(0, 18)}…` : rawTitle,
      });
      if (session.workspaceId && !this.state.workspaces.some((w) => w.id === session.workspaceId)) {
        void this.refreshWorkspaces();
      }
      await this.openSession(session.id);
      // 首页选的模型/权限带进新会话
      if (draftPermission) await this.setPermission(draftPermission);
      if (draftModel) await this.setModel(draftModel.provider, draftModel.model, draftModel.reasoningEffort);
      if (route.target === 'full' && this.state.engine.mode !== 'full') {
        // 先有一个轻引擎源会话，再走交接；seed 里会带用户这一句
        this.patch({ busy: false });
        const ok = await this.beginHandoff({
          logicalId: session.id,
          reason: route.reason,
          userText: outgoing,
          ...(route.missing ? { missing: route.missing } : {}),
          files: this.state.pendingAttachments.filter((item) => item.status === 'ready').map(toFileRef),
          escalate: this.state.autoApproveCommands && routeNeedsFullPermission(route.signals),
          ...(options?.forceFull ? { pinFull: true } : {}),
        });
        if (ok) this.patch({ pendingAttachments: [] });
        return ok;
      }
      // 开启「自动批准命令」时：完整引擎按路由信号切完全权限，快速模式也将 workspace-write 升至免逐次审批
      if (
        this.state.autoApproveCommands &&
        ((route.target === 'full' && routeNeedsFullPermission(route.signals)) ||
          (this.state.engineKind === 'light' &&
            (this.state.detail?.permission ?? draftPermission ?? 'workspace-write') === 'workspace-write'))
      ) {
        await this.setPermission('danger-full-access').catch(() => undefined);
      }
      let sendText = outgoing;
      if (options?.planMode && this.state.engineKind !== 'light') {
        this.setLocalPlanModeFlag(session.id, true);
        const nativeEntered = await this.setPlanMode(true);
        if (!nativeEntered) {
          markSessionNextTurnPlan(session.id);
          const cur = this.state.detail;
          if (cur && cur.id === session.id) {
            const nextDetail: SessionDetail = {
              ...cur,
              planMode: { active: true, native: false },
            };
            this.rememberDetail(session.id, nextDetail);
            this.patch({ detail: nextDetail });
          }
          const planPerm = resolvePlanModePermissionForEngine(
            this.state.engineKind,
            this.state.permissions,
            this.state.detail?.permission ?? this.state.defaultPermission ?? null,
          );
          if (planPerm.apply) await this.setPermission(planPerm.apply).catch(() => undefined);
          sendText = buildPlanPrompt(outgoing);
        }
      }
      return await this.send(sendText, {
        skipRoute: true,
        ...(options?.planOnly ? { planOnly: true } : {}),
      });
    } catch (err) {
      this.fail(err);
      return false;
    }
  }

  async send(
    text: string,
    options: {
      skipRoute?: boolean;
      route?: RouteTurnResult;
      planOnly?: boolean;
      delivery?: 'steer' | 'queue';
      /** 当前仅停在原生 plan-review 等待确认时，把本次非执行消息自动转为 Keep planning 修订反馈，避免走 steer 死锁 */
      keepPlanningOnReview?: boolean;
    } = {},
  ): Promise<boolean> {
    const { currentId, detail } = this.state;
    const trimmed = text.trim();
    const stagedList = this.state.pendingAttachments.slice();
    if (!this.client || !currentId || !detail || (!trimmed && stagedList.length === 0)) return false;
    if (this.state.attaching) {
      this.setError('附件还在读取中，请稍候…');
      return false;
    }
    const link = this.linkForSession(currentId);
    // 完整侧链路断了：逻辑会话只读，绝不在轻引擎里自动重放
    if (link && isConversationReadOnly(link, this.state.engine.mode)) {
      this.setError('完整模式已停止，这个会话只读；需要继续请在顶栏重新切到完整模式。');
      return false;
    }
    this.noteUserActivity();
    if (!this.mcpServersLoadedOnce && !options.skipRoute && this.state.mcpServers.length === 0) {
      await this.refreshMcpServers().catch(() => undefined);
    }
    const strippedSkill = stripSkillPrefixFromText(trimmed);
    const routeInputText = strippedSkill ? strippedSkill.userText : trimmed;
    const wantsMobileMcp = textTargetsEnabledMcp(routeInputText, this.state.mcpServers);
    if (
      this.state.engineKind === 'light' &&
      (this.hasActiveMcpTools() || wantsMobileMcp || (routeInputText && isExtensionInstallIntent(routeInputText)) || this.hasCustomSkills())
    ) {
      await this.ensureInProcessLightHostForExtensionTools();
    }
    let outgoing = trimmed;
    let route = options.route;
    if (!options.skipRoute && !options.planOnly && !(this.state.engineKind === 'light' && wantsMobileMcp)) {
      route = routeTurn({
        text: routeInputText,
        attachments: this.routeAttachments(),
        manualPin: this.currentPin(),
        activeFull: this.state.engine.mode === 'full' || link?.activeSide === 'full',
        autoRoute: this.state.autoRoute,
        engine: this.state.engine,
      });
      outgoing = strippedSkill ? trimmed : route.text;
      if (route.target === 'blocked-unsupported') {
        this.setError(`暂不支持：${route.reason}`);
        return false;
      }
      // 明确要「轻」但当前人在完整引擎：反向交接未做，别把消息发错引擎
      // TODO(1.4): 反向交接（完整 → 轻）按裁剪顺序后置。
      if (
        route.target === 'light' &&
        this.state.engine.mode === 'full' &&
        (route.override === 'light' || this.currentPin() === 'light')
      ) {
        this.setError('请等待当前任务结束后再发，或新建会话继续。');
        return false;
      }
      // 预路由命中完整引擎且当前链路还是轻：走 Handoff（seed 带用户这句话）
      if (route.target === 'full' && this.state.engine.mode !== 'full') {
        const ok = await this.beginHandoff({
          logicalId: currentId,
          reason: route.reason,
          userText: outgoing,
          ...(route.missing ? { missing: route.missing } : {}),
          files: stagedList.filter((item) => item.status === 'ready').map(toFileRef),
          escalate: this.state.autoApproveCommands && routeNeedsFullPermission(route.signals),
        });
        if (ok) this.patch({ pendingAttachments: [] });
        return ok;
      }
      // 开启「自动批准命令」时：完整引擎按路由信号切完全权限，快速模式也将 workspace-write 升至免逐次审批
      if (
        this.state.autoApproveCommands &&
        ((route.target === 'full' && routeNeedsFullPermission(route.signals)) ||
          (this.state.engineKind === 'light' && detail.permission === 'workspace-write'))
      ) {
        await this.setPermission('danger-full-access').catch(() => undefined);
      }
    }
    const physicalId = this.physicalIdFor(currentId);
    // 非阻塞计划模式核心防死锁守卫：当会话仅因原生 exit_plan_mode（plan-review）停在 waiting_approval 时，
    // 绝不把用户输入误送进 sessions.steer（DSH 的 steer 无法回答挂起的 exit_plan_mode 等待通道）。
    const pendingPlanReview =
      findPendingPlanReviewApproval(this.state.approvals, physicalId) ??
      findPendingPlanReviewApproval(this.state.approvals, currentId);
    const waitingOnlyPlanReview =
      Boolean(pendingPlanReview) &&
      (isWaitingOnlyForPlanReview(detail.status, this.state.approvals, physicalId) ||
        isWaitingOnlyForPlanReview(detail.status, this.state.approvals, currentId));
    if (pendingPlanReview && waitingOnlyPlanReview) {
      if (options.keepPlanningOnReview === true && outgoing.length > 0 && stagedList.length === 0) {
        try {
          await this.answerPlanReview(pendingPlanReview.id, 'revise', outgoing);
          return true;
        } catch (err) {
          this.fail(err);
          return false;
        }
      }
      await this.dismissPlanReview(pendingPlanReview.id, { exitPlanMode: false });
    }
    const latestDetail = this.state.detail && this.state.detail.id === currentId ? this.state.detail : detail;
    const pendingSeed =
      this.state.engineKind === 'remote'
        ? this.pendingRemoteSeeds.get(physicalId)
        : this.state.engineKind === 'proot'
          ? this.pendingFullSeeds.get(physicalId)
          : undefined;
    const pendingTitle = pendingSeed
      ? this.state.sessions.find((s) => s.id === physicalId)?.title
      : undefined;
    let wireText = pendingSeed
      ? `${pendingSeed}${DEFERRED_SEED_USER_DELIMITER}${outgoing}`
      : outgoing;
    // 个人长期记忆注入：轻引擎已改为每轮直接注入 system prompt（永不因长会话截断丢失）；
    // 完整引擎与远端电脑宿主保留首轮用户前缀注入（气泡展示层自动剥离，不污染界面）。
    const existingUserTurns = latestDetail.turns.filter((t) => t.role === 'user').length;
    if (
      this.state.engineKind !== 'light' &&
      !pendingSeed &&
      !options.planOnly &&
      existingUserTurns === 0 &&
      !this.memoryInjectedSessions.has(currentId) &&
      !wireText.includes(MEMORY_CONTEXT_MARKER)
    ) {
      const memBlock = buildMemoryInjectionBlock(this.state.memory);
      if (memBlock) {
        wireText = wrapUserTextWithMemory(memBlock, wireText);
        this.memoryInjectedSessions.add(currentId);
      }
    }
    const running = latestDetail.status === 'running' || latestDetail.status === 'waiting_approval';
    // 附件只传路径引用；文件早已由原生收件落进 workspace/uploads
    const files = stagedList.filter((item) => item.status === 'ready').map(toFileRef);
    this.patch({ busy: true, error: null });
    // sessions.steer 不支持 planOnly：计划模式只随正常 send / 排队回退走
    const payload = {
      sessionId: physicalId,
      text: wireText,
      ...(files.length > 0 ? { files } : {}),
    };
    const sendPayload = options.planOnly ? { ...payload, planOnly: true } : payload;
    // 乐观气泡必须在请求**之前**插入：桥可能在 response 返回前就广播权威 user turn，
    // 先发请求再插气泡会让权威 turn 排在前面，替换逻辑找不到它，界面出现两条。
    const explicitQueue = running && options.delivery === 'queue';
    const optimisticText =
      files.length > 0 ? promptWithFiles(outgoing, files, '/workspace') : outgoing;
    const optimisticId = running ? this.appendOptimisticSteer(currentId, optimisticText, explicitQueue) : null;
    this.lastStreamActivityAt = this.now();
    if (!running) this.runStartedAt = this.now();
    if (this.state.backgroundKeepalive) {
      // 发消息瞬间拉起前台保活与 WakeLock，不等首包 run.started，防止切后台太快被冻结
      this.reportRunActive(true);
    }
    if (explicitQueue) {
      try {
        await this.client.request('sessions.send', sendPayload);
        this.markQueuedNextRound(currentId);
        this.finishSendAccepted(currentId);
        return true;
      } catch (queueError) {
        if (optimisticId) this.removeOptimisticSteer(optimisticId);
        this.patch({ busy: false });
        this.fail(queueError);
        return false;
      }
    }
    try {
      if (running) {
        await this.client.request('sessions.steer', payload);
      } else {
        await this.client.request('sessions.send', sendPayload);
      }
      if (pendingSeed) {
        this.pendingRemoteSeeds.delete(physicalId);
        this.pendingFullSeeds.delete(physicalId);
        this.persistUiCache();
        if (pendingTitle) {
          void this.client
            .request('sessions.rename', { sessionId: physicalId, title: pendingTitle })
            .catch(() => undefined);
        }
      }
      this.finishSendAccepted(currentId);
      return true;
    } catch (steerError) {
      if (!running) {
        if (errorKindOf(steerError) === 'timeout' && this.client) {
          const got = await this.client
            .request('sessions.get', { sessionId: physicalId })
            .catch(() => null);
          const remote = got?.session;
          if (
            remote &&
            (remote.status === 'running' ||
              remote.status === 'waiting_approval' ||
              remote.turns.length > detail.turns.length)
          ) {
            const nextTurns = reconcileTurns(detail.turns, normalizeTurns(remote.turns));
            this.patch({
              detail: {
                ...detail,
                ...remote,
                id: currentId,
                turns: nextTurns,
              },
              busy: remote.status === 'running',
            });
            this.ensureRunReconciler();
            return true;
          }
        }
        this.runStartedAt = null;
        if (!this.activeRun) this.reportRunActive(false);
        this.patch({ busy: false });
        this.fail(steerError);
        return false;
      }
      // 只有第一次 steer 失败才回退排队一次：这里不是循环，也不会再 steer
      try {
        await this.client.request('sessions.send', sendPayload);
        if (optimisticId) this.markOptimisticSteerQueued(optimisticId);
        this.markQueuedNextRound(currentId);
        this.finishSendAccepted(currentId);
        return true;
      } catch (queueError) {
        // 排队也失败：移除乐观气泡，正文由调用方放回输入框；只报这一次错
        if (optimisticId) this.removeOptimisticSteer(optimisticId);
        this.patch({ busy: false });
        this.fail(queueError);
        return false;
      }
    }
  }

  private approvingPlan = false;

  /**
   * 批准指定计划回合并开始执行：
   * 1. 先把同会话内更早的未批准计划全部标记为 planSuperseded（禁止再点执行）；
   * 2. 等待权限从 read-only 恢复后再发出执行指令（消除完整宿主权限竞态）；
   * 3. 兼容轻/完整宿主，串行防连点。
   */
  async approveAndExecutePlan(options: {
    turnId: string;
    executePrompt: string;
    restorePermission?: string | null;
    sessionId?: string;
    recordedPlanTurnIds?: Record<string, boolean>;
  }): Promise<boolean> {
    if (this.approvingPlan) return false;
    this.approvingPlan = true;
    try {
      const detail = this.state.detail;
      if (detail) {
        const targetIndex = detail.turns.findIndex((t) => t.id === options.turnId);
        if (targetIndex >= 0) {
          const nextTurns = detail.turns.map((turn, index) => {
            if (turn.role !== 'assistant') return turn;
            const isTarget = turn.id === options.turnId;
            const isPriorPlan =
              index < targetIndex &&
              !turn.meta?.planApproved &&
              isResolvedPlanTurn(detail.turns, index, {
                planTurnIds: options.recordedPlanTurnIds,
              });
            if (!isTarget && !isPriorPlan) return turn;
            return {
              ...turn,
              meta: {
                ...turn.meta,
                plan: true,
                ...(isTarget
                  ? { planApproved: true, planSuperseded: false }
                  : { planSuperseded: true }),
              },
            };
          });
          const nextDetail = { ...detail, turns: nextTurns };
          this.rememberDetail(detail.id, nextDetail);
          this.patch({ detail: nextDetail });
        }
      }

      const targetSid = options.sessionId ?? detail?.id ?? this.state.currentId ?? '';
      if (targetSid) this.setLocalPlanModeFlag(targetSid, false);
      if (detail?.planMode?.native && (detail.planMode.active || detail.planMode.pending)) {
        await this.setPlanMode(false).catch(() => undefined);
      }
      if (options.restorePermission) {
        await this.setPermission(options.restorePermission, options.sessionId).catch(
          () => undefined,
        );
      }

      return await this.send(options.executePrompt, { planOnly: false });
    } finally {
      this.approvingPlan = false;
    }
  }

  /** P1-1: 切换 DSH 原生 Plan Mode (`@deepseek-ai/dsh-plan-mode`); 不支持时返回 false 让调用方退回 legacy */
  async setPlanMode(active: boolean, prompt?: string): Promise<boolean> {
    const currentId = this.state.currentId;
    if (!this.client || !currentId || this.state.engineKind === 'light') return false;
    const link = this.linkForSession(currentId);
    if (
      this.state.detailReadOnlyEngine ||
      (link && isConversationReadOnly(link, this.state.engine.mode))
    ) {
      return false;
    }
    try {
      const physicalId = this.physicalIdFor(currentId);
      if (!active) {
        const pendingPlan =
          findPendingPlanReviewApproval(this.state.approvals, physicalId) ??
          findPendingPlanReviewApproval(this.state.approvals, currentId);
        if (pendingPlan) {
          await this.dismissPlanReview(pendingPlan.id, { exitPlanMode: false });
        }
      }
      const res = await this.client.request('sessions.setPlanMode', {
        sessionId: physicalId,
        active,
        ...(prompt ? { prompt } : {}),
      });
      if (!res?.native) return false;
      this.setLocalPlanModeFlag(currentId, active);
      const detail = this.state.detail;
      if (detail && detail.id === currentId) {
        const nextDetail: SessionDetail = {
          ...detail,
          planMode: {
            ...(res.session?.planMode ?? {}),
            active,
            native: true,
          },
        };
        this.rememberDetail(currentId, nextDetail);
        this.patch({ detail: nextDetail });
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 仅保留方案（不执行）：静默解除 DSH 原生 exit_plan_mode 阻塞等待（不消耗额外模型轮次），
   * 将卡片标记为中性「已保留」产物态并立刻恢复会话空闲，按需一并退出原生计划模式。
   */
  async dismissPlanReview(
    approvalId: string,
    options: { exitPlanMode?: boolean } = {},
  ): Promise<boolean> {
    const { currentId } = this.state;
    if (!this.client || !currentId) return false;
    const link = this.linkForSession(currentId);
    if (
      this.state.detailReadOnlyEngine ||
      (link && isConversationReadOnly(link, this.state.engine.mode))
    ) {
      return false;
    }
    const physicalId = this.physicalIdFor(currentId);
    const snapshot = this.state.approvals[approvalId] ?? this.approvalSnapshot(approvalId);
    const now = Date.now();
    const resolvedPayload: ApprovalResolution = {
      decision: 'reject',
      by: 'user',
      custom: PLAN_KEPT_RESOLUTION_MARKER,
      at: now,
    };
    // 先登记 plan_kept 标记，防止 sessions.stop 触发的 cancelled 广播抢先覆盖卡片中性「已保留」状态
    for (const key of this.approvalCacheKeys(approvalId, snapshot)) {
      this.resolvedApprovalCache[key] = resolvedPayload;
    }
    await this.client.request('sessions.stop', { sessionId: physicalId }).catch(() => undefined);
    const nextApprovals = { ...this.state.approvals };
    delete nextApprovals[approvalId];
    if (snapshot?.callId) delete nextApprovals[snapshot.callId];
    const hasOtherPendingForSession = Object.values(nextApprovals).some(
      (a) =>
        !a.resolution &&
        (!a.sessionId || a.sessionId === physicalId || a.sessionId === currentId),
    );

    const resolvedDetail = this.markApprovalResolved(approvalId, resolvedPayload, { commit: false });
    const baseDetail = resolvedDetail ?? this.state.detail;
    let nextDetail: SessionDetail | undefined;
    if (baseDetail && baseDetail.id === currentId) {
      const finalizedTurns = baseDetail.turns.map((t) =>
        t.status === 'streaming' ? { ...t, status: 'done' as const } : t,
      );
      nextDetail = {
        ...baseDetail,
        turns: finalizedTurns,
        status: hasOtherPendingForSession ? 'waiting_approval' : 'idle',
        updatedAt: now,
        ...(baseDetail.planMode?.native && options.exitPlanMode !== false
          ? { planMode: { ...baseDetail.planMode, active: false, pending: false } }
          : {}),
      };
      this.rememberDetail(currentId, nextDetail);
    }

    if (!hasOtherPendingForSession) {
      this.activeRun = null;
      this.runStartedAt = null;
      this.reportRunActive(false);
    }
    this.clearPendingSteers();
    const statusPatch = this.syncSessionStatusInCaches(
      currentId,
      hasOtherPendingForSession ? 'waiting_approval' : 'idle',
      now,
    );
    this.patch({
      approvals: nextApprovals,
      busy: false,
      ...(nextDetail ? { detail: nextDetail } : {}),
      ...statusPatch,
    });
    this.persistUiCache();

    if (options.exitPlanMode !== false) {
      this.setLocalPlanModeFlag(currentId, false);
    }
    if (options.exitPlanMode !== false && baseDetail?.planMode?.native) {
      await this.client
        .request('sessions.setPlanMode', { sessionId: physicalId, active: false })
        .catch(() => undefined);
    }
    return true;
  }

  /** P1-1: 回答 DSH 原生 exit_plan_mode 确认卡片（批准 'Approve' 或带反馈退回 'Keep planning'） */
  async answerPlanReview(
    approvalId: string,
    decision: 'approve' | 'revise',
    feedback?: string,
  ): Promise<void> {
    const snapshot = this.state.approvals[approvalId] ?? this.approvalSnapshot(approvalId);
    const approveLabel = snapshot?.intent?.approve || 'Approve';
    const selected = decision === 'approve' ? [approveLabel] : ['Keep planning'];
    const custom = decision === 'revise' && feedback?.trim() ? feedback.trim() : undefined;
    const targetSid = this.state.detail?.id ?? this.state.currentId ?? snapshot?.sessionId;
    if (decision === 'approve' && targetSid) {
      // 在发出批准 RPC 之前就立刻解除计划模式静默拦截守卫并同步清 sessions 缓存，
      // 确保 DSH 收到批准进入执行步发出的第一张写/升级审批卡就能正常弹给用户，绝不被误判为计划模式静默拒掉。
      this.setLocalPlanModeFlag(targetSid, false);
    }
    await this.answerQuestion(approvalId, snapshot?.questionId ?? 'plan-review', selected, custom);
    if (decision === 'approve') {
      const d = this.state.detail;
      if (d) this.setLocalPlanModeFlag(d.id, false);
    }
  }

  /** 发送/排队成功后的统一收尾：清附件、停 busy、立刻持久化以防强退丢失恢复标记 */
  private finishSendAccepted(logicalId: string): void {
    const { detail } = this.state;
    const now = this.now();
    this.lastStreamActivityAt = now;
    this.recordSessionEngine(logicalId, this.state.engineKind);
    const nextDetail =
      detail && detail.id === logicalId
        ? { ...detail, status: 'running' as const, updatedAt: Date.now() }
        : undefined;
    if (nextDetail) {
      this.rememberDetail(logicalId, nextDetail);
    }
    const statusPatch = this.syncSessionStatusInCaches(logicalId, 'running', Date.now());
    this.patch({
      busy: false,
      pendingAttachments: [],
      recentScreenshot: null,
      ...(nextDetail ? { detail: nextDetail } : {}),
      ...statusPatch,
    });
    this.persistUiCache();
    this.ensureRunReconciler();
  }

  /** 将指定会话的最新运行状态同步回 sessions 与分引擎 sessionCache，保证冷启列表状态精确 */
  private syncSessionStatusInCaches(
    sessionId: string,
    status: SessionSummary['status'],
    updatedAt: number,
  ): { sessions: SessionSummary[]; sessionCache: Record<SessionSource, SessionSummary[]> } {
    const updateList = (list: SessionSummary[]): SessionSummary[] => {
      let hit = false;
      const mapped = list.map((s) => {
        if (s.id !== sessionId) return s;
        hit = true;
        return { ...s, status, updatedAt };
      });
      return hit ? mapped : list;
    };
    const sessions = updateList(this.state.sessions);
    const src = this.sessionSource();
    const sessionCache: Record<SessionSource, SessionSummary[]> = {
      'phone-light':
        src === 'phone-light'
          ? updateList(this.state.sessionCache['phone-light'])
          : this.state.sessionCache['phone-light'],
      'phone-proot':
        src === 'phone-proot'
          ? updateList(this.state.sessionCache['phone-proot'])
          : this.state.sessionCache['phone-proot'],
      computer:
        src === 'computer'
          ? updateList(this.state.sessionCache.computer)
          : this.state.sessionCache.computer,
    };
    return { sessions, sessionCache };
  }

  /** 本地乐观插话/排队回合；返回 id 供排队/失败回滚定位 */
  private appendOptimisticSteer(logicalId: string, text: string, queued = false): string | null {
    const { detail, currentId } = this.state;
    if (!detail || !currentId || detail.id !== logicalId || currentId !== logicalId) return null;
    this.steerSeq += 1;
    const id = `local-steer-${this.now()}-${this.steerSeq}`;
    const turn: Turn = {
      id,
      role: 'user',
      createdAt: this.now(),
      status: 'done',
      blocks: [{ kind: 'text', id: `${id}:text`, text, done: true }],
      meta: { pending: true, steer: true, ...(queued ? { queued: true } : {}) },
    };
    this.patch({ detail: { ...detail, turns: [...detail.turns, turn] } });
    return id;
  }

  private markOptimisticSteerQueued(id: string): void {
    const detail = this.state.detail;
    if (!detail) return;
    let turns = markPendingSteerQueued(detail.turns, id);
    if (turns === detail.turns) {
      // 权威 user turn 在 sessions.send 的 response 之前就到了：乐观气泡已经被替换，
      // 但仍然要把最后一轮标成「已排队」（本地 meta，宿主快照会丢弃）。
      const last = turns[turns.length - 1];
      if (last?.role === 'user') {
        turns = turns.map((turn, index) =>
          index === turns.length - 1 ? { ...turn, meta: { ...turn.meta, queued: true } } : turn,
        );
      }
    }
    if (turns !== detail.turns) this.patch({ detail: { ...detail, turns } });
  }

  /** 排队成功：在下一轮 run.finished 之前禁止自动回轻 */
  private markQueuedNextRound(logicalId: string): void {
    this.queuedNextRounds.add(logicalId);
    this.queuedRunIds.delete(logicalId);
  }

  private removeOptimisticSteer(id: string): void {
    const detail = this.state.detail;
    if (!detail) return;
    const turns = removePendingSteer(detail.turns, id);
    if (turns !== detail.turns) this.patch({ detail: { ...detail, turns } });
  }

  /** run.finished / stop / 断开：清掉没等到权威回合的乐观插话 */
  private clearPendingSteers(): void {
    const detail = this.state.detail;
    if (detail) {
      const turns = stripPendingSteers(detail.turns);
      if (turns !== detail.turns) this.patch({ detail: { ...detail, turns } });
    }
    for (const [id, cached] of this.detailCache) {
      const turns = stripPendingSteers(cached.turns);
      if (turns !== cached.turns) this.detailCache.set(id, { ...cached, turns });
    }
  }

  /** 能力卡上的「用完整模式继续」：确认后交接；bash 会升级 proot 权限（F8） */
  async continueHandoff(block: Extract<Block, { kind: 'capability' }>): Promise<boolean> {
    const currentId = this.state.currentId;
    if (!currentId) return false;
    if (block.status === 'handed_off') return true;
    const callId = block.callId ?? (block.id.startsWith('cap_') ? block.id.slice(4) : undefined);
    return this.beginHandoff({
      logicalId: currentId,
      reason: 'capability_missing',
      userText: lastUserTextFromDetail(this.state.detail),
      ...(lastAssistantTextFromDetail(this.state.detail)
        ? { assistantText: lastAssistantTextFromDetail(this.state.detail) }
        : {}),
      missing: block.missing,
      ...(callId ? { blockedCallIds: [callId] } : {}),
      blockId: block.id,
      escalate: block.tool === 'bash',
    });
  }

  private markCapabilityHandedOff(blockId: string, handoffId: string): void {
    const detail = this.state.detail;
    if (!detail) return;
    let changed = false;
    const turns = detail.turns.map((turn) => {
      let blocks = turn.blocks;
      for (let i = 0; i < blocks.length; i += 1) {
        const block = blocks[i]!;
        if (block.kind !== 'capability' || block.id !== blockId) continue;
        if (blocks === turn.blocks) blocks = turn.blocks.slice();
        blocks[i] = { ...block, status: 'handed_off', handoffId };
        changed = true;
      }
      return blocks === turn.blocks ? turn : { ...turn, blocks };
    });
    if (changed) this.patch({ detail: { ...detail, turns } });
  }

  /** `/compact`：轻引擎把较早历史压成摘要；完整引擎优先调用 DSH `/compact`，不支持时回退提示 */
  async compactSession(): Promise<boolean> {
    const { currentId, detail, engineKind } = this.state;
    if (!this.client || !currentId || !detail) return false;
    if (this.state.busy) {
      this.setError('这一轮还在跑，等结束再压缩上下文');
      return false;
    }
    try {
      const result = await this.client.request('sessions.compact', {
        sessionId: this.physicalIdFor(currentId),
      });
      this.patch({
        detail: result.compacted ? result.session : detail,
        error: null,
      });
      this.showInAppNotice({
        kind: 'done',
        title: result.compacted ? '上下文已压缩' : '不需要压缩',
        body: result.compacted
          ? engineKind === 'light'
            ? `已把较早的 ${result.removed} 条历史压成摘要；界面历史保留，模型只读摘要和最近消息。`
            : '已触发完整模式压缩上下文，后续对话会保留摘要与近期上下文。'
          : '当前历史还不够长，暂时不需要压缩。',
        sessionId: currentId,
        engine: engineKind === 'light' ? 'light' : 'full',
      });
      return true;
    } catch (error) {
      const errCode = (error as { code?: string } | null)?.code;
      if (engineKind !== 'light' && errCode === 'unsupported') {
        this.patch({ error: null });
        this.showInAppNotice({
          kind: 'done',
          title: '完整模式自动压缩',
          body: '当前宿主由 DSH 自动管理上下文窗口，无需手动压缩。',
          sessionId: currentId,
          engine: 'full',
        });
        return false;
      }
      this.fail(error);
      return false;
    }
  }

  async stop(): Promise<void> {
    const { currentId } = this.state;
    if (!this.client || !currentId) return;
    try {
      await this.client.request('sessions.stop', { sessionId: this.physicalIdFor(currentId) });
    } catch (err) {
      this.fail(err);
    } finally {
      // 用户主动停：没等到权威 user turn 的插话气泡不能一直挂在「插话中」
      this.clearPendingSteers();
    }
  }

  /** 长按历史用户回合回退并重跑：截断后端与前端的历史，填入输入框并发送 */
  async rewindAndRerun(turnId: string, text: string): Promise<boolean> {
    const { currentId, detail } = this.state;
    if (!currentId || !detail || !this.client) return false;
    const physicalId = this.physicalIdFor(currentId);
    this.patch({ busy: true, error: null });
    try {
      if (detail.status === 'running' || detail.status === 'waiting_approval') {
        await this.stop().catch(() => undefined);
      }
      try {
        const res = await this.client.request('sessions.rewind', { sessionId: physicalId, turnId });
        this.patch({ detail: res.session, busy: false });
      } catch {
        // 如果远端宿主未实现 sessions.rewind，前端本地做 turns 截断
        const turnIndex = detail.turns.findIndex((t) => t.id === turnId);
        if (turnIndex >= 0) {
          const nextTurns = detail.turns.slice(0, turnIndex);
          this.patch({ detail: { ...detail, turns: nextTurns }, busy: false });
        }
      }
      return await this.send(text);
    } catch (err) {
      this.fail(err);
      return false;
    }
  }

  /* ------------------------ Handoff v1 ------------------------ */

  /**
   * 把轻引擎里选中的模型/档位写回轻引擎配置，重启后仍然生效。
   * 之前只改了当前会话，SecureStore 里的 model 还是 deepseek-chat，
   * 重启后思考就没了。
   */
  private async persistLightModel(
    provider: string,
    model: string,
    reasoningEffort?: string,
  ): Promise<void> {
    try {
      const setup = this.lightSetup ?? (await loadLightConfig());
      if (!setup) return;
      const next: LightEngineSetup = {
        ...setup,
        model,
        ...(setup.providerName ? {} : { providerName: provider }),
      };
      if (reasoningEffort) next.reasoningEffort = reasoningEffort;
      else delete next.reasoningEffort;
      this.lightSetup = next;
      await saveLightConfig(next);
    } catch {
      /* 写配置失败不影响当前会话 */
    }
  }

  /**
   * 反向交接时尽量把完整侧的 provider/model/effort 也带到轻会话上。
   * 轻引擎的模型目录里没有这个模型就保持它自己的默认，不硬改。
   */
  private async applyLightSessionModel(
    sessionId: string,
    source: ModelChoice | undefined,
  ): Promise<void> {
    if (!source) return;
    try {
      const { models } = await this.requestLight('models.list', {});
      const option =
        models.find(
          (item) => item.provider === source.provider && item.id === source.model,
        ) ?? models.find((item) => modelFamily(item.id) === modelFamily(source.model));
      if (!option) return;
      await this.requestLight('sessions.setModel', {
        sessionId,
        provider: option.provider,
        model: option.id,
        ...(source.reasoningEffort ? { reasoningEffort: source.reasoningEffort } : {}),
      });
      await this.persistLightModel(option.provider, option.id, source.reasoningEffort);
    } catch {
      /* 轻引擎没有这个模型 / 不支持 setModel：保持轻引擎默认 */
    }
  }

  private async requestViaLightDaemon<M extends Method>(
    wsUrl: string,
    method: M,
    params: RequestParams[M],
  ): Promise<RequestResults[M]> {
    const tempClient = new EngineClient({
      url: wsUrl,
      autoReconnect: false,
      requestTimeoutMs: 20_000,
    });
    try {
      await tempClient.connect();
      return await tempClient.request(method, params);
    } finally {
      tempClient.close();
    }
  }

  private requestLight<M extends Method>(method: M, params: RequestParams[M]): Promise<RequestResults[M]> {
    const injected = this.handoffDeps.requestLight;
    if (injected) return injected(method, params);
    if (this.state.engineKind === 'light' && this.client) return this.client.request(method, params);
    if (this.lightDaemonWsUrl) {
      return this.requestViaLightDaemon(this.lightDaemonWsUrl, method, params);
    }
    // 切到完整引擎后轻引擎 host 仍然活着（见 closeEngines 的 keepLightHost）：
    // 自动回轻的 appendImport、幂等探针都直接走它，不依赖当前链路。
    if (this.lightHost) return this.lightHost.request(method, params);
    if (!this.client) return Promise.reject(new Error('快速模式还没连上'));
    return this.client.request(method, params);
  }

  /**
   * 冷启动直接进完整模式时轻引擎 host 可能还没建过：自动回轻要先有一个
   * 能原地追加的轻引擎实例。这里只建不连（不抢当前链路）。
   */
  private async ensureLightHostReady(): Promise<LightHost | null> {
    if (this.lightHost) return this.lightHost;
    if (this.handoffDeps.requestLight) return null;
    const setup = await this.resolveLightSetup();
    if (!setup) return null;
    try {
      this.lightHost = await createLightHost(setup);
      return this.lightHost;
    } catch {
      return null;
    }
  }

  /**
   * 自动回轻专用：必须打到**轻引擎实例**，不能落到当前完整链路上。
   *
   * - 单测注入的 requestLight 优先；
   * - 有 dormant lightHost 就直接用（切到完整后 host 仍然活着）；
   * - 没有就 ensure 一个（冷启动直接进完整模式的情况）；
   * - 仍然没有就明确报错 —— 绝不把 appendImport 发给完整桥（那边只会回 unsupported）。
   */
  private async requestLightForReturn<M extends Method>(
    method: M,
    params: RequestParams[M],
  ): Promise<RequestResults[M]> {
    const injected = this.handoffDeps.requestLight;
    if (injected) return injected(method, params);
    if (this.lightDaemonWsUrl) {
      return this.requestViaLightDaemon(this.lightDaemonWsUrl, method, params);
    }
    const setup = await this.resolveLightSetup();
    if (setup) {
      const daemon = await ensureNativeLightDaemon(JSON.stringify(setup), false);
      if (daemon?.ok && daemon.wsUrl) {
        this.lightDaemonWsUrl = daemon.wsUrl;
        return this.requestViaLightDaemon(daemon.wsUrl, method, params);
      }
    }
    const host = await this.ensureLightHostReady();
    if (!host) throw new Error('快速模式实例还没起来，暂时不能回快；稍后重试');
    return host.request(method, params);
  }

  private newAttemptId(): string {
    return `ar_${this.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  private requestFull<M extends Method>(method: M, params: RequestParams[M]): Promise<RequestResults[M]> {
    const injected = this.handoffDeps.requestFull;
    if (injected) return injected(method, params);
    if (!this.client) return Promise.reject(new Error('完整模式还没连上'));
    return this.client.request(method, params);
  }

  private switchToFullForHandoff(): Promise<boolean> {
    return this.handoffDeps.switchToFull ? this.handoffDeps.switchToFull() : this.switchEngine('full');
  }

  private switchToLightForHandoff(): Promise<boolean> {
    return this.handoffDeps.switchToLight ? this.handoffDeps.switchToLight() : this.switchEngine('light');
  }

  /* ------------------------ 轻出身租约 / 自动回轻 ------------------------ */

  /**
   * 取消在途的自动回轻（用户手动切引擎、或同一会话开始了新回合）。
   * 只作废 attemptId；已经 append 进轻引擎的回合仍保留，后续按回合 id 去重。
   */
  cancelAutoReturn(logicalId?: string): void {
    if (logicalId) {
      this.autoReturnInFlight.delete(logicalId);
      return;
    }
    this.autoReturnInFlight.clear();
  }

  /** 是否还有没跑完的回合/审批/后台任务（有就等下一个 turn 边界再回轻） */
  private hasLiveWork(linkId?: string): boolean {
    if (this.state.busy) return true;
    if (Object.keys(this.state.approvals).length > 0) return true;
    if (this.state.engine.pendingApprovals > 0) return true;
    const detail = this.state.detail;
    if (!detail || (linkId && detail.id !== linkId)) return false;
    if (detail.status === 'running' || detail.status === 'waiting_approval') return true;
    // 排队中的下一轮：乐观/已排队插话还在，或 steer 失败排队后还没收到
    // 排队轮自己的 run.finished。这时回轻会把刚排上的消息留在完整引擎里，
    // 轻侧永远看不到；最后一个 turn 是 user（还没回答）同样按未完成处理。
    if (hasPendingSteers(detail.turns)) return true;
    return this.queuedNextRounds.has(detail.id);
  }

  /** 轻出身且正在完整侧：更新租约状态（full 出身/已回轻时不动） */
  private touchLease(
    logicalId: string,
    state: ConversationLeaseState,
    runId?: string,
  ): void {
    const link = this.linkForSession(logicalId);
    if (!link || link.activeSide !== 'full') return;
    if (conversationOriginOf(link) !== 'light') return;
    const lease: ConversationLease = {
      state,
      attemptId: link.lease?.attemptId ?? this.newAttemptId(),
      startedAt: link.lease?.startedAt ?? this.now(),
      ...(runId ? { runId } : link.lease?.runId ? { runId: link.lease.runId } : {}),
    };
    this.setLink({ ...link, origin: 'light', lease });
  }

  /** 完整侧一轮开始：进入 running 租约，并作废还没完成的自动回轻 */
  private onFullRunStarted(logicalId: string, runId?: string): void {
    const link = this.linkForSession(logicalId);
    if (!link || link.activeSide !== 'full') return;
    if (conversationOriginOf(link) !== 'light') return;
    if (this.state.engine.mode !== 'full') return;
    this.cancelAutoReturn(link.id);
    this.touchLease(link.id, 'running', runId);
  }

  /**
   * run.finished 之后判断能不能自动回轻：
   * 只认轻出身 + 当前在完整侧 + 本轮成功 + 没有审批/后台任务。
   */
  private scheduleAutoReturn(
    logicalId: string,
    data: { runId?: string; reason?: string; error?: string } = {},
  ): void {
    const link = this.linkForSession(logicalId);
    if (!link) return;
    if (this.state.engine.mode !== 'full') return;
    if (conversationOriginOf(link) !== 'light') return;
    if (link.status !== 'active' || link.activeSide !== 'full' || !link.fullSessionId) return;
    if (this.state.sessionPins[link.id] === 'full') return;
    if (this.pendingFullSeeds.has(link.fullSessionId)) return;
    if (data.reason === 'stopped' || data.reason === 'error') return;
    if (data.error) return;
    const currentDetail = this.state.detail;
    if (currentDetail && currentDetail.id === link.id) {
      const lastTurn = currentDetail.turns[currentDetail.turns.length - 1];
      if (lastTurn?.status === 'stopped' || lastTurn?.status === 'error') return;
    }
    if (this.handoffInFlight) {
      // seed 那一轮在交接收口前就结束了：等 beginHandoff 结束再回轻
      if (data.runId) this.deferredAutoReturn.set(link.id, data.runId);
      return;
    }
    if (this.autoReturnActive.has(link.id)) {
      // 已经有一次回轻在跑：把它记下来，等这次结束（成功/取消）后再判一次
      if (data.runId) this.deferredAutoReturn.set(link.id, data.runId);
      return;
    }
    if (this.hasLiveWork(link.id)) {
      this.touchLease(
        link.id,
        this.state.engine.pendingApprovals > 0 ? 'waiting_approval' : 'running',
      );
      return;
    }
    void this.runAutoReturn(link, { ...(data.runId ? { runId: data.runId } : {}) });
  }

  /** 交接完成后补跑被推迟的自动回轻（此时 handoffInFlight 才会被 finally 清掉） */
  private flushDeferredAutoReturn(logicalId: string): void {
    const runId = this.deferredAutoReturn.get(logicalId);
    if (!runId) return;
    this.deferredAutoReturn.delete(logicalId);
    setTimeout(() => {
      if (this.linkForSession(logicalId)) {
        this.scheduleAutoReturn(logicalId, { runId, reason: 'done' });
      }
    }, 0);
  }

  /**
   * 自动回轻的落地流程：
   *  1. 完整侧 sessions.get 拿快照；
   *  2. 轻引擎 sessions.appendImport 原地追加（幂等键 appendId）；
   *  3. keepHost 语义下切回轻引擎（不 stop proot）；
   *  4. link.activeSide='light'、清 lease，detail 用轻侧合并结果。
   *
   * 任一步失败：保留 pendingReturn（含 fullSessionId/runId/最后错误），
   * 正文仍在完整会话里，可以重试；appendId 相同不会重复追加。
   */
  private async runAutoReturn(
    source: ConversationLink,
    options: { runId?: string; retry?: boolean } = {},
  ): Promise<boolean> {
    const linkId = source.id;
    const liveLink = (): ConversationLink | undefined => this.linkForSession(linkId);
    const first = liveLink();
    if (!first || conversationOriginOf(first) !== 'light' || first.activeSide !== 'full') return false;
    const fullSessionId =
      (options.retry ? first.pendingReturn?.fullSessionId : undefined) ?? first.fullSessionId;
    if (!fullSessionId) return false;
    const runId = options.runId ?? first.pendingReturn?.runId ?? first.lease?.runId;
    const appendId =
      (options.retry ? first.pendingReturn?.appendId : undefined) ??
      (runId ? appendImportIdFor(fullSessionId, runId) : first.pendingReturn?.appendId);
    if (!appendId) return false;
    if (this.autoReturnActive.has(linkId)) return false;
    const attemptId = first.lease?.attemptId ?? this.newAttemptId();
    this.autoReturnActive.add(linkId);
    this.autoReturnInFlight.set(linkId, attemptId);
    let canceled = false;
    let settled = false;
    const alive = (): boolean => {
      if (!canceled && this.autoReturnInFlight.get(linkId) !== attemptId) canceled = true;
      const current = liveLink();
      if (!current || conversationOriginOf(current) !== 'light' || current.activeSide !== 'full') {
        canceled = true;
      }
      return !canceled;
    };
    // 租约进入 returning：UI 标签/横幅据此显示"正在回轻"
    this.setLink({
      ...first,
      origin: 'light',
      lease: {
        state: 'returning',
        attemptId,
        startedAt: first.lease?.startedAt ?? this.now(),
        ...(runId ? { runId } : {}),
      },
    });
    // 回轻后保留完整引擎热备（keepHost=true 语义）：switchEngine('light') 的
    // stop-host 分支会看这个标记，不会把刚跑过的 proot 停掉。
    if (!this.keepFullWarm) {
      this.keepFullWarm = true;
      this.persistUiCache();
    }
    try {
      // 提前把轻引擎 host 备好（冷启动直接进完整模式时 host 可能还没建过）
      await this.ensureLightHostReady();
      const snapshot = await this.requestFull('sessions.get', { sessionId: fullSessionId });
      if (!alive()) return false;
      const turns = filterAppendTurns(snapshot.session.turns, {
        ...(first.seedMarker ? { seedMarker: first.seedMarker } : {}),
        ...(first.seedTurnId ? { seedTurnId: first.seedTurnId } : {}),
      });
      const userText = lastUserTextFromDetail({ ...snapshot.session, turns });
      const appended = await this.requestLightForReturn('sessions.appendImport', {
        sessionId: first.lightSessionId,
        turns,
        appendId,
        fullSessionId,
        ...(runId ? { runId } : {}),
        ...(first.seedMarker ? { seedMarker: first.seedMarker } : {}),
        ...(first.seedTurnId ? { seedTurnId: first.seedTurnId } : {}),
        ...(userText ? { userText } : {}),
      });
      if (!alive()) return false;
      // 追加期间用户又发了消息/还有审批：等下一个回合边界，别把人拽回轻引擎
      if (this.hasLiveWork(linkId)) {
        this.touchLease(
          linkId,
          this.state.engine.pendingApprovals > 0 ? 'waiting_approval' : 'running',
        );
        return false;
      }
      if (this.state.engine.mode !== 'light') {
        this.autoReturnSwitching = true;
        let switched = false;
        try {
          switched = await this.switchToLightForHandoff();
        } finally {
          this.autoReturnSwitching = false;
        }
        if (!switched) throw new Error('自动回快失败：切回快速模式没有成功');
      }
      const latest = liveLink();
      if (!latest || conversationOriginOf(latest) !== 'light') return false;
      this.finalizeReturnedLink(latest, appended.session);
      settled = true;
      return true;
    } catch (error) {
      // 失败会落 pendingReturn，重试时覆盖全量回合：被推迟的那条 run 不用再单独排一次
      this.deferredAutoReturn.delete(linkId);
      this.recordPendingReturn(linkId, fullSessionId, appendId, runId, error);
      settled = true;
      return false;
    } finally {
      if (this.autoReturnInFlight.get(linkId) === attemptId) this.autoReturnInFlight.delete(linkId);
      this.autoReturnActive.delete(linkId);
      if (!settled) {
        // 被取消/被新回合打断：租约退回 running，下次 run.finished 再判断
        const current = liveLink();
        if (
          current &&
          current.activeSide === 'full' &&
          conversationOriginOf(current) === 'light' &&
          current.lease?.state === 'returning' &&
          !current.pendingReturn
        ) {
          this.touchLease(linkId, 'running');
        }
      }
      // 在途期间又有 run.finished 进来：锁已释放，重新判断一次
      // （已回轻的 link 会被 scheduleAutoReturn 直接挡掉，条目顺手清掉）
      this.flushDeferredAutoReturn(linkId);
    }
  }

  /** 自动回轻成功：link 回到轻侧，detail 用轻引擎侧（合并后） */
  private finalizeReturnedLink(link: ConversationLink, lightDetail: SessionDetail): void {
    this.queuedNextRounds.delete(link.id);
    this.queuedRunIds.delete(link.id);
    const next: ConversationLink = {
      ...link,
      origin: 'light',
      activeSide: 'light',
      status: 'active',
      updatedAt: this.now(),
    };
    delete next.lease;
    delete next.pendingReturn;
    this.setLink(next);
    const turns = stripSeedTurns(lightDetail.turns, link.seedMarker, link.seedTurnId);
    const detail: SessionDetail = {
      ...lightDetail,
      id: link.id,
      title: link.title || lightDetail.title,
      presetId: link.presetId || lightDetail.presetId,
      turns,
      status:
        lightDetail.status === 'running' || lightDetail.status === 'waiting_approval'
          ? 'idle'
          : lightDetail.status,
      unread: 0,
    };
    this.rememberBaseDetail(link.id, { ...lightDetail, id: link.id, turns });
    this.rememberDetail(link.id, detail);
    this.releaseFullModuleLease(`turn:${link.id}`);
    if (this.state.currentId === link.id) {
      this.patch({ detail, busy: false, detailReadOnlyEngine: null, error: null });
    }
    this.persistUiCache();
    void this.refreshSessions();
  }

  /** 自动回轻失败：保留现场（幂等键 + 最后错误），可重试；不丢正文 */
  private recordPendingReturn(
    logicalId: string,
    fullSessionId: string,
    appendId: string,
    runId: string | undefined,
    error: unknown,
  ): void {
    const link = this.linkForSession(logicalId);
    if (!link) return;
    const origin = conversationOriginOf(link);
    if (origin !== 'light') return;
    const pendingReturn: PendingReturn = {
      fullSessionId,
      appendId,
      ...(runId ? { runId } : {}),
      error: humanizeError(error),
      attempts: (link.pendingReturn?.attempts ?? 0) + 1,
      at: this.now(),
    };
    this.setLink({
      ...link,
      origin,
      lease: {
        state: 'returning',
        attemptId: link.lease?.attemptId ?? this.newAttemptId(),
        startedAt: link.lease?.startedAt ?? this.now(),
        ...(runId ? { runId } : {}),
      },
      pendingReturn,
    });
    this.patch({ busy: false, error: pendingReturn.error ?? '自动回轻失败' });
  }

  /**
   * 重试自动回轻。
   *
   * - 完整引擎在线：重新取快照 + 复用同一个 appendId 追加（幂等）再切回；
   * - 已经回到轻引擎（切换成功但 link 没收口）：先用幂等探针确认 append 落过，
   *   确认后再收口，避免把没导入的一轮标记成"已回轻"。
   */
  async retryPendingReturn(logicalId?: string): Promise<boolean> {
    const target = this.state.links.find(
      (link) => link.pendingReturn && (!logicalId || link.id === logicalId),
    );
    if (!target?.pendingReturn) return false;
    if (this.autoReturnActive.has(target.id)) return false;
    if (this.state.engineKind === 'remote') return false;
    if (this.state.engine.mode === 'full') {
      return this.runAutoReturn(target, {
        retry: true,
        ...(target.pendingReturn.runId ? { runId: target.pendingReturn.runId } : {}),
      });
    }
    const pending = target.pendingReturn;
    try {
      const probe = await this.requestLightForReturn('sessions.appendImport', {
        sessionId: target.lightSessionId,
        turns: [],
        appendId: pending.appendId,
        fullSessionId: pending.fullSessionId,
      });
      if (!probe.alreadyImported) {
        this.setError('自动回轻还没完成：切到完整模式后可以继续重试');
        return false;
      }
      const { session } = await this.requestLightForReturn('sessions.get', {
        sessionId: target.lightSessionId,
      });
      this.finalizeReturnedLink(target, session);
      return true;
    } catch (error) {
      this.fail(error);
      return false;
    }
  }

  /**
   * 一条逻辑会话的交接入口：
   *  1. 用轻引擎历史生成 HandoffV1（确定性 id/marker）；
   *  2. 两阶段切到完整引擎（失败留在轻引擎，源会话不动）；
   *  3. models.list → create → rename → permission → model → seed 一次；
   *  4. 任一步在 seed 前失败都回滚源 currentId/detail；seed 结果不确定时先查 marker。
   *
   * 并发调用复用同一个 promise，避免重复 create。
   */
  async beginHandoff(input: BeginHandoffInput): Promise<boolean> {
    const existing = this.linkForSession(input.logicalId);
    if (existing?.status === 'active' && existing.activeSide === 'full') {
      this.lastHandoffStage = 'linked';
      return true;
    }
    if (this.handoffInFlight) return this.handoffInFlight;
    const run = this.beginHandoffInner(input).finally(() => {
      if (this.handoffInFlight === run) this.handoffInFlight = null;
    });
    this.handoffInFlight = run;
    return run;
  }

  private async beginHandoffInner(input: BeginHandoffInput): Promise<boolean> {
    this.lastHandoffStage = 'before-seed';
    const logicalId = input.logicalId;
    const sourceId = this.state.currentId;
    const sourceDetail = this.state.detail;
    if (!sourceId || !sourceDetail || sourceId !== logicalId) {
      this.setError('交接失败：当前会话不在快速模式里');
      return false;
    }
    this.acquireFullModuleLease(`turn:${logicalId}`, 'turn', input.reason);
    // 切到完整引擎后 refreshModels 可能把 defaultModel 回退成 chat；
    // 先记下用户最近一次完整侧选择，交接时用它，别被轻引擎占位模型覆盖。
    const rememberedModel = this.state.fullModelPreference ?? this.state.defaultModel;
    const alreadyFull = this.state.engine.mode === 'full';
    if (!alreadyFull) {
      const guard = canSwitch(this.state.engine, 'full');
      if (!guard.ok) {
        this.setError(guard.reason ?? '现在不能切换到完整模式');
        return false;
      }
    }
    if (!this.engineDeps.hostAvailable) {
      this.setError('这台设备不支持完整模式（需要原生构建，Expo Go 不行）');
      return false;
    }
    this.noteUserActivity();
    this.rememberBaseDetail(logicalId, sourceDetail);

    let handoff: HandoffV1;
    try {
      handoff = await this.requestLight('sessions.handoff', {
        sessionId: this.physicalIdFor(logicalId),
        reason: input.reason,
        ...(input.userText ? { userText: input.userText } : {}),
        ...(input.assistantText ? { assistantText: input.assistantText } : {}),
        ...(input.missing && input.missing.length > 0 ? { missing: input.missing } : {}),
        ...(input.blockedCallIds && input.blockedCallIds.length > 0
          ? { blockedCallIds: input.blockedCallIds }
          : {}),
        ...(input.files && input.files.length > 0 ? { files: input.files } : {}),
      });
    } catch (error) {
      // 轻引擎链路已经断开（典型：先切到了完整引擎，再从抽屉点开轻引擎会话）：
      // 用当前缓存的会话正文在本地生成交接包，不要求用户先切回轻引擎。
      if (this.state.engineKind === 'light') {
        this.setError(`交接包生成失败：${humanizeError(error)}`);
        return false;
      }
      // 模型选择要整体交接：provider + model + reasoningEffort。
      // 目标是完整引擎，优先用完整侧偏好（fullModelPreference），
      // 轻会话的 chat 占位模型不能把 Low 覆盖成 High。
      const remembered = rememberedModel;
      const sessionModel = sourceDetail.model;
      const modelSource = remembered ?? sessionModel;
      const handoffModel = modelSource
        ? {
            ...modelSource,
            ...(!modelSource.reasoningEffort &&
            sessionModel?.reasoningEffort &&
            sessionModel.provider === modelSource.provider &&
            sessionModel.model === modelSource.model
              ? { reasoningEffort: sessionModel.reasoningEffort }
              : {}),
          }
        : undefined;
      handoff = buildHandoff({
        conversationId: logicalId,
        reason: input.reason,
        from: { engine: 'light', sessionId: sourceDetail.id },
        presetId: sourceDetail.presetId,
        ...(handoffModel ? { model: { source: handoffModel } } : {}),
        permission: { source: sourceDetail.permission ?? 'workspace-write' },
        history: turnDetailToHistory(sourceDetail.turns),
        turns: sourceDetail.turns,
        ...(input.userText ? { userText: input.userText } : {}),
        ...(input.assistantText ? { assistantText: input.assistantText } : {}),
        ...(input.missing && input.missing.length > 0 ? { missing: input.missing } : {}),
        ...(input.files && input.files.length > 0 ? { files: input.files } : {}),
      });
    }

    // 两阶段切换：失败时 switchEngine 自己会回轻引擎，源会话只读保留
    const switched = alreadyFull ? true : await this.switchToFullForHandoff();
    if (!switched) {
      this.patch({ currentId: sourceId, detail: sourceDetail, busy: false });
      this.setError('完整模式没启动起来，已留在快速模式；草稿还在');
      return false;
    }
    // 切换过程中 currentId 可能被引擎状态收口，这里把逻辑会话接回来
    this.patch({ currentId: sourceId, detail: sourceDetail, busy: true, error: null });

    let fullSessionId: string | undefined;
    let link: ConversationLink | undefined;
    try {
      /* 建会话之前先确认完整引擎有模型；没有就回滚，不留下不可用的会话 */
      const models = await this.requestFull('models.list', {});
      if (models.models.length === 0) {
        throw new Error('完整模式还没有可用模型：先在「设置 → DeepSeek 账号 / 模型提供商」登录或配置 Key，再切过来');
      }

      const sessionModel = handoff.model.source;
      // 轻引擎的 model 经常只是占位（chat）；完整引擎的偏好单独存一份，
      // 不被轻引擎的 models.list 回退覆盖。这里用切换前捕获的快照，避免竞态。
      const remembered = rememberedModel;
      const matchModel = (choice: ModelChoice | undefined): ModelOption | undefined =>
        choice
          ? models.models.find(
              (option) => option.provider === choice.provider && option.id === choice.model,
            )
          : undefined;
      // 轻会话的 model 可能只是轻引擎的占位（例如 chat），完整引擎没有它。
      // 这时优先用用户最近一次在完整引擎里选的模型/effort，别直接掉回宿主默认 High。
      const sessionMatch = matchModel(sessionModel);
      const rememberedMatch = matchModel(remembered);
      const matched = sessionMatch ?? rememberedMatch;
      const chosenSource = sessionMatch ? sessionModel : rememberedMatch ? remembered : sessionModel;
      const fallbackOption = models.default
        ? models.models.find(
            (option) =>
              option.provider === models.default?.provider && option.id === models.default?.model,
          ) ?? models.models[0]
        : models.models[0];
      // provider + model + reasoningEffort 是一个完整选择：交接不能把 effort 丢掉，
      // 否则用户设的 low 会在切完整后退回宿主默认的 high。
      const sourceEffort = chosenSource?.reasoningEffort;
      const effortFor = (option: ModelOption | undefined): string | undefined =>
        resolveOptionDefaultEffort(option, sourceEffort, true);
      const targetOption = matched ?? fallbackOption;
      const targetEffort = effortFor(targetOption);
      const targetModel: ModelChoice | undefined = targetOption
        ? {
            provider: targetOption.provider,
            model: targetOption.id,
            ...(targetEffort ? { reasoningEffort: targetEffort } : {}),
          }
        : undefined;
      if (targetModel) this.patch({ fullModelPreference: targetModel });
      const targetPresetIds = this.state.caps?.presets.map((preset) => preset.id) ?? [];
      const presetForTarget = mapPresetForTarget(handoff.presetId, targetPresetIds);
      const targetPermission = input.escalate
        ? 'danger-full-access'
        : handoff.permission.source;

      handoff = {
        ...handoff,
        presetForTarget,
        permission: {
          source: handoff.permission.source,
          target: targetPermission,
          escalated: input.escalate === true,
        },
        model: {
          ...handoff.model,
          ...(targetModel ? { target: targetModel } : {}),
          matched: Boolean(matched),
          ...(!matched && targetModel
            ? { notice: `模型已切换为 ${targetModel.model}（完整模式没有 ${chosenSource?.model ?? '原模型'}）` }
            : {}),
        },
      };

      const title = (input.title ?? sourceDetail.title).trim() || '交接会话';
      const created = await this.requestFull('sessions.create', {
        presetId: presetForTarget,
        title,
      });
      fullSessionId = created.session.id;

      // full 出身（例如「在轻引擎继续」复制出来的会话）再回完整引擎也不进入自动回轻；
      // 轻出身则从这一轮起进入租约，跑完自动 append 回原轻会话。
      const previousLink = this.linkForSession(logicalId);
      const origin: ConversationOrigin = previousLink
        ? conversationOriginOf(previousLink)
        : 'light';
      const lease: ConversationLease | undefined =
        origin === 'light'
          ? { state: 'starting', attemptId: this.newAttemptId(), startedAt: this.now() }
          : undefined;
      link = {
        id: logicalId,
        lightSessionId: sourceDetail.id,
        fullSessionId,
        title,
        presetId: handoff.presetId,
        activeSide: 'full',
        status: 'pending',
        handoffId: handoff.handoffId,
        seedMarker: handoff.seedMarker,
        handoffDirection: 'light_to_full',
        origin,
        ...(lease ? { lease } : {}),
        updatedAt: this.now(),
      };
      // 立刻持久化 fullSessionId：后面失败也能从 ui-cache 找到孤儿会话
      this.setLink(link);

      await this.requestFull('sessions.rename', { sessionId: fullSessionId, title });
      await this.requestFull('sessions.setPermission', {
        sessionId: fullSessionId,
        preset: targetPermission,
      });
      if (targetModel) {
        await this.requestFull('sessions.setModel', {
          sessionId: fullSessionId,
          provider: targetModel.provider,
          model: targetModel.model,
          ...(targetModel.reasoningEffort
            ? { reasoningEffort: targetModel.reasoningEffort }
            : {}),
        });
      }

      const seedText = buildSeedText(handoff);
      let fullDetail: SessionDetail | null = null;
      if (input.deferSeed) {
        // 延迟注入：只创建关联完整会话并缓存上下文，绝不立即调用 sessions.send 自动重跑上一轮
        this.pendingFullSeeds.set(fullSessionId, seedText);
        fullDetail = {
          ...created.session,
          turns: [],
          contract: sourceDetail.contract,
        };
      } else {
        try {
          await this.requestFull('sessions.send', { sessionId: fullSessionId, text: seedText });
        } catch (sendError) {
          // 发送结果不确定：先看完整引擎里有没有 seed marker；有就说明其实落地了。
          // 绝不重发 seed（更不会重放已完成的工具）。
          let seeded = false;
          try {
            const got = await this.requestFull('sessions.get', { sessionId: fullSessionId });
            seeded = detailHasSeedMarker(got.session, handoff.seedMarker);
          } catch {
            /* 查不到就按失败回滚 */
          }
          if (!seeded) throw sendError;
        }
        // 从这里开始即使后续 rename/快照失败，seed 也已经进了完整会话，不能回轻引擎重发
        this.lastHandoffStage = 'seed-sent';

        try {
          fullDetail = (await this.requestFull('sessions.get', { sessionId: fullSessionId })).session;
        } catch {
          /* seed 已发成功；拿不到快照就先显示轻引擎侧，等下一次 refresh */
        }
      }
      const seedTurnId = input.deferSeed ? undefined : findSeedTurnId(fullDetail, handoff.seedMarker);
      const activeLink: ConversationLink = {
        ...link,
        status: 'active',
        activeSide: 'full',
        ...(seedTurnId ? { seedTurnId } : {}),
        updatedAt: this.now(),
      };
      this.setLink(activeLink);
      this.lastHandoffStage = 'linked';
      const merged = mergeDetail(activeLink, sourceDetail, fullDetail);
      const running = merged?.status === 'running' || merged?.status === 'waiting_approval';
      this.patch({
        currentId: logicalId,
        detail: merged ?? sourceDetail,
        busy: running,
        error: null,
        detailReadOnlyEngine: null,
      });
      if (merged) {
        this.rememberDetail(logicalId, merged);
        this.rememberBaseDetail(logicalId, sourceDetail);
      }
      if (input.blockId) this.markCapabilityHandedOff(input.blockId, handoff.handoffId);
      // 用户手动钉选本地环境时写入 full pin；否则仅清掉冲突的 light pin
      if (input.pinFull) {
        this.setSessionPin('full', logicalId);
      } else if (this.state.sessionPins[logicalId] === 'light') {
        this.setSessionPin(null, logicalId);
      }
      if (!input.deferSeed) {
        this.flushDeferredAutoReturn(logicalId);
      }
      void this.refreshSessions();
      this.persistUiCache();
      return true;
    } catch (error) {
      // TODO(1.4): 失败的 full 会话目前只标记 failed 并隐藏，孤儿清理后置。
      if (link) {
        const failed: ConversationLink = {
          ...link,
          status: 'failed',
          activeSide: 'light',
          lastError: humanizeError(error),
        };
        delete failed.lease;
        delete failed.pendingReturn;
        this.setLink(failed);
      }
      this.deferredAutoReturn.delete(logicalId);
      await this.rollbackHandoff(sourceId, sourceDetail, error);
      return false;
    }
  }

  /** seed 之前的失败：回轻引擎、恢复源会话；完整会话只留在 link 里，列表不显示 */
  private async rollbackHandoff(
    sourceId: string,
    sourceDetail: SessionDetail,
    error: unknown,
  ): Promise<void> {
    const message = humanizeError(error);
    this.patch({ busy: false, error: null });
    if (this.state.engine.mode === 'full') {
      try {
        await this.switchToLightForHandoff();
      } catch {
        /* switchEngine 自己会把错误写进 state */
      }
    }
    this.rememberBaseDetail(sourceId, sourceDetail);
    this.rememberDetail(sourceId, sourceDetail);
    if (this.state.engine.mode === 'full') {
      // 回轻失败：至少别让下一条消息发到错误的物理会话
      this.patch({ currentId: null, detail: sourceDetail, busy: false, error: message });
      return;
    }
    this.patch({ currentId: sourceId, detail: sourceDetail, busy: false, error: message });
  }

  /* ------------------------ 会话管理 ------------------------ */

  async renameSession(id: string, title: string): Promise<void> {
    if (!this.client) return;
    const logicalId = this.linkForSession(id)?.id ?? id;
    try {
      const { session } = await this.client.request('sessions.rename', {
        sessionId: this.physicalIdFor(logicalId),
        title,
      });
      const sessions = this.state.sessions.map((s) =>
        s.id === logicalId ? { ...s, title: session.title } : s,
      );
      const link = this.linkForSession(logicalId);
      if (link) this.setLink({ ...link, title: session.title });
      const patch: Partial<AppState> = { sessions };
      if (this.state.detail?.id === logicalId) {
        patch.detail = { ...this.state.detail, title: session.title };
      }
      this.patch(patch);
      this.scheduleAutoVaultBackup();
    } catch (err) {
      this.fail(err);
    }
  }

  async setSessionPinned(id: string, pinned: boolean): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.request('sessions.pin', {
        sessionId: this.physicalIdFor(this.linkForSession(id)?.id ?? id),
        pinned,
      });
      await this.refreshSessions();
    } catch (err) {
      this.fail(err);
    }
  }

  async archiveSession(id: string, archived: boolean): Promise<void> {
    if (!this.client) return;
    const logicalId = this.linkForSession(id)?.id ?? id;
    try {
      await this.client.request('sessions.archive', {
        sessionId: this.physicalIdFor(logicalId),
        archived,
      });
      if (archived && this.state.currentId === logicalId) this.closeSession();
      await this.refreshSessions();
    } catch (err) {
      this.fail(err);
    }
  }

  /** E3：删除会话（轻引擎实现；完整引擎会报不支持） */
  async deleteSession(id: string): Promise<void> {
    if (!this.client) return;
    const logicalId = this.linkForSession(id)?.id ?? id;
    const physicalId = this.physicalIdFor(logicalId);
    try {
      await this.client.request('sessions.delete', { sessionId: physicalId });
      if (this.state.currentId === logicalId) this.closeSession();
      const links = this.state.links.filter(
        (link) =>
          link.id !== logicalId &&
          link.lightSessionId !== physicalId &&
          link.fullSessionId !== physicalId,
      );
      if (links.length !== this.state.links.length) this.patch({ links });
      if (this.state.sessionFolders[logicalId]) {
        const folders = { ...this.state.sessionFolders };
        delete folders[logicalId];
        this.patch({ sessionFolders: folders });
      }
      this.baseDetails.delete(logicalId);
      await this.refreshSessions();
      this.scheduleAutoVaultBackup();
    } catch (err) {
      this.fail(err);
    }
  }

  exportVaultMeta(): VaultUiMeta {
    const mcpBackup = exportMcpServersForVault(this.state.mcpServers);
    return {
      sessionPins: this.state.sessionPins,
      sessionFolders: this.state.sessionFolders,
      workspaceMeta: this.state.workspaceMeta,
      links: this.state.links,
      ...(mcpBackup.length > 0 ? { mcpServers: mcpBackup } : {}),
      exportedAt: Date.now(),
    };
  }

  /** 让当前运行中的轻引擎（独立守护进程或进程内实例）立即重扫磁盘上的会话文件 */
  private async syncLightSessionsFromDisk(): Promise<void> {
    if (this.lightHost) {
      await this.lightHost.syncDiskSessions().catch(() => undefined);
    }
    if (this.lightDaemonWsUrl) {
      const setup =
        this.lightSetup ?? (await this.engineDeps.loadLightConfig().catch(() => null));
      if (setup) {
        await configureNativeLightDaemon(JSON.stringify(setup)).catch(() => false);
      }
    }
  }

  /** 非轻引擎在线时（如连着电脑宿主或本地运行环境），把刚还原到本机磁盘的轻会话同步进缓存列表 */
  private async hydrateRestoredLightCacheFromDisk(): Promise<void> {
    try {
      const rawMap = await collectLocalSessions();
      const restored: SessionSummary[] = [];
      for (const [key, content] of Object.entries(rawMap)) {
        if ((!key.startsWith('light/') && !key.startsWith('light_')) || !key.endsWith('.json')) continue;
        try {
          const parsed = JSON.parse(content) as {
            id?: unknown;
            title?: unknown;
            presetId?: unknown;
            workspaceId?: unknown;
            updatedAt?: unknown;
            archived?: unknown;
            pinned?: unknown;
            turns?: Array<{ role?: string; text?: string }>;
          };
          if (!parsed || typeof parsed.id !== 'string' || parsed.archived === true) continue;
          const updatedAt =
            typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt)
              ? parsed.updatedAt
              : Date.now();
          let preview = '';
          if (Array.isArray(parsed.turns)) {
            for (let i = parsed.turns.length - 1; i >= 0; i--) {
              const txt = parsed.turns[i]?.text;
              if (typeof txt === 'string' && txt.trim()) {
                preview = txt.trim().slice(0, 120);
                break;
              }
            }
          }
          restored.push({
            id: parsed.id,
            title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title : '新会话',
            presetId: typeof parsed.presetId === 'string' && parsed.presetId ? parsed.presetId : 'standard',
            workspaceId:
              typeof parsed.workspaceId === 'string' && parsed.workspaceId
                ? parsed.workspaceId
                : 'ws_light',
            hostId: 'light',
            status: 'idle',
            updatedAt,
            unread: 0,
            preview,
            ...(parsed.pinned === true ? { pinned: true } : {}),
          });
        } catch {
          // 跳过单个损坏 JSON
        }
      }
      if (restored.length === 0) return;
      const mergedMap = new Map<string, SessionSummary>();
      for (const item of this.state.sessionCache['phone-light'] ?? []) {
        mergedMap.set(item.id, item);
      }
      for (const item of restored) {
        const existing = mergedMap.get(item.id);
        if (!existing || item.updatedAt >= existing.updatedAt) {
          mergedMap.set(item.id, item);
        }
      }
      const nextLightCache = [...mergedMap.values()].sort((a, b) => b.updatedAt - a.updatedAt);
      this.patch({
        sessionCache: {
          ...this.state.sessionCache,
          'phone-light': nextLightCache,
        },
      });
      this.persistUiCache();
    } catch {
      // 忽略缓存补全失败
    }
  }

  /** 导入/还原会话完成后的统一收尾：合并元数据 → 重载磁盘会话 → 立即刷新列表与缓存 */
  async finishVaultRestore(meta?: VaultUiMeta): Promise<void> {
    if (meta) {
      const nextPatch: Partial<AppState> = {};
      if (meta.sessionPins && typeof meta.sessionPins === 'object') {
        nextPatch.sessionPins = { ...meta.sessionPins, ...this.state.sessionPins };
      }
      if (meta.sessionFolders && typeof meta.sessionFolders === 'object') {
        nextPatch.sessionFolders = { ...meta.sessionFolders, ...this.state.sessionFolders };
      }
      if (meta.workspaceMeta && typeof meta.workspaceMeta === 'object') {
        nextPatch.workspaceMeta = mergeWorkspaceMeta(
          normalizeWorkspaceMeta(meta.workspaceMeta),
          this.state.workspaceMeta,
        );
      }
      if (Array.isArray(meta.links) && meta.links.length > 0) {
        const merged = [...this.state.links];
        for (const raw of meta.links) {
          if (
            raw &&
            typeof raw === 'object' &&
            typeof (raw as ConversationLink).id === 'string' &&
            typeof (raw as ConversationLink).lightSessionId === 'string'
          ) {
            const norm = normalizeConversationLink(raw as ConversationLink);
            if (!merged.some((item) => item.id === norm.id)) merged.push(norm);
          }
        }
        nextPatch.links = merged.slice(0, 40);
      }
      if (Object.keys(nextPatch).length > 0) {
        this.patch(nextPatch);
        this.persistUiCache();
      }
    }
    await this.syncLightSessionsFromDisk();
    await this.refreshSessions();
    if (this.state.engineKind !== 'light') {
      await this.hydrateRestoredLightCacheFromDisk();
    }
    void this.loadAgentExtensions();
  }

  async applyRestoredVaultMeta(meta?: VaultUiMeta): Promise<void> {
    await this.finishVaultRestore(meta);
  }

  /** 若用户已绑定 SAF 持久化目录，则防抖 2.5s 在后台自动增量镜像（卸载防丢） */
  scheduleAutoVaultBackup(): void {
    if (this.autoBackupTimer) clearTimeout(this.autoBackupTimer);
    this.autoBackupTimer = setTimeout(() => {
      this.autoBackupTimer = null;
      void (async () => {
        const uri = await getVaultSafUri();
        if (!uri) return;
        await syncBackupToSaf({ onlyDirty: true, meta: this.exportVaultMeta() });
      })().catch(() => undefined);
    }, 2500);
  }

  /** 连上电脑宿主后：自动把手机侧会话增量推送一份到电脑 ~/.dsh-palm/vault/ */
  async syncPhoneVaultToRemote(): Promise<{ pushed: number; remoteTotal: number }> {
    if (this.state.engineKind !== 'remote' || !this.client) {
      return { pushed: 0, remoteTotal: this.state.remoteVaultCount };
    }
    const client = this.client;
    const deviceId = 'phone-primary';
    try {
      const [manifestRes, localEntries] = await Promise.all([
        client.request('vault.manifest', { deviceId }).catch(() => ({ entries: [] })),
        collectLocalVaultPayloads(this.exportVaultMeta()),
      ]);
      const remoteMap = new Map(manifestRes.entries.map((e) => [e.key, e]));
      const dirty = localEntries.filter((item) => {
        if (item.engine === 'meta') return true;
        const remote = remoteMap.get(item.key);
        return !remote || item.updatedAt > remote.updatedAt;
      });
      let pushed = 0;
      let remoteTotal = manifestRes.entries.length;
      for (let i = 0; i < dirty.length; i += 8) {
        const chunk = dirty.slice(i, i + 8);
        const res = await client.request('vault.push', { deviceId, entries: chunk });
        pushed += res.stored;
        remoteTotal = res.total;
      }
      this.patch({ remoteVaultCount: remoteTotal });
      return { pushed, remoteTotal };
    } catch {
      return { pushed: 0, remoteTotal: this.state.remoteVaultCount };
    }
  }

  /** 从已连接的电脑宿主拉回托管的手机历史会话（重装 / 换机找回） */
  async pullPhoneVaultFromRemote(): Promise<{ count: number; error?: string }> {
    if (this.state.engineKind !== 'remote' || !this.client) {
      return { count: 0, error: '请先连接电脑宿主后再同步还原' };
    }
    try {
      const { entries } = await this.client.request('vault.pull', { deviceId: 'phone-primary' });
      const res = await applyRemoteVaultEntries(entries);
      await this.finishVaultRestore(res.meta);
      return { count: res.count, ...(res.error ? { error: res.error } : {}) };
    } catch (err) {
      return { count: 0, error: humanizeError(err) };
    }
  }

  async setPreset(presetId: string): Promise<void> {
    const { currentId, caps } = this.state;
    if (!this.client || !currentId) return;
    // 宿主没声明 switch_preset 就别发——真 dsh 没有会话内换预设的接口
    if (caps && !caps.actions.includes('switch_preset')) {
      this.setError('这个宿主不支持会话内换预设；想换工作方式，新建一个会话时选。');
      return;
    }
    try {
      const { session } = await this.client.request('sessions.setPreset', { sessionId: currentId, presetId });
      this.patch({ detail: session });
    } catch (err) {
      this.fail(err);
    }
  }

  /* ---------------------------- 附件 ---------------------------- */

  private screenshotDismissTimer: ReturnType<typeof setTimeout> | null = null;

  /** 原生捕获到截屏：弹出 18s 轻浮条提示一键附上，超时自动收起。 */
  noteScreenshotCaptured(shot: CapturedScreenshot): void {
    if (this.screenshotDismissTimer) clearTimeout(this.screenshotDismissTimer);
    this.patch({ recentScreenshot: shot });
    this.screenshotDismissTimer = setTimeout(() => {
      this.screenshotDismissTimer = null;
      if (this.state.recentScreenshot?.ts === shot.ts) {
        this.patch({ recentScreenshot: null });
      }
    }, 18_000);
  }

  dismissScreenshotPrompt(): void {
    if (this.screenshotDismissTimer) {
      clearTimeout(this.screenshotDismissTimer);
      this.screenshotDismissTimer = null;
    }
    if (this.state.recentScreenshot) this.patch({ recentScreenshot: null });
  }

  /** 一键把刚刚截好的图片附上，若作用域受限拿不到 URI 则直接拉起相册选图。 */
  async attachRecentScreenshot(): Promise<'attached' | 'picker' | 'none'> {
    const shot = this.state.recentScreenshot;
    if (!shot) return 'none';
    this.dismissScreenshotPrompt();
    if (shot.uri) {
      await this.attachFiles([
        {
          uri: shot.uri,
          name: shot.name ?? `screenshot-${shot.ts}.png`,
          ...(shot.mime ? { mime: shot.mime } : {}),
        },
      ]);
      return 'attached';
    }
    await this.attachFromPicker('image');
    return 'picker';
  }

  /**
   * 相册 / 系统文件选择器 → 原生收件进 workspace/uploads → 挂进待发列表。
   * 图片相册只拿 URI（不把图片读进 JS 内存），其它类型走 SAF（原生内部已收件）。
   */
  async attachFromPicker(kind: AttachmentKind): Promise<void> {
    if (this.state.attaching) return;
    try {
      if (kind === 'image') {
        // null = 用户在相册里取消；[] = 相册不可用，回退到系统文件选择器
        const picked = await intakeImagePicker();
        if (picked === null) return;
        if (picked.length > 0) {
          await this.attachFiles(picked);
          return;
        }
      }
      const refs = await pickAttachments(ATTACH_MIME[kind]);
      this.attachRefs(refs);
    } catch (err) {
      this.setError(err instanceof Error ? err.message : String(err));
    }
  }

  /** 一批来源交给原生收件；全失败时原生会 reject（中文原因），这里原样展示 */
  async attachFiles(sources: IntakeSource[]): Promise<void> {
    const list = sources.filter((source) => Boolean(source.uri || source.path));
    if (list.length === 0 || this.state.attaching) return;
    this.patch({ attaching: true, error: null });
    try {
      const refs = await intakeFiles(list);
      if (refs.length === 0) {
        this.setError('没能读取附件；如果是从相册/文件选择器选的，请重新选一次');
        return;
      }
      this.attachRefs(refs);
    } catch (err) {
      this.setError(err instanceof Error ? err.message : String(err));
    } finally {
      this.patch({ attaching: false });
    }
  }

  /** 已落盘的 FileRef[] → 待发列表（分类 + 去重 + 提示） */
  private attachRefs(refs: FileRef[]): void {
    if (refs.length === 0) return;
    const added = this.appendIntake(refs);
    if (added === 0) this.setError('这些附件已经在待发列表里了');
  }

  /** 按 `<hash16>:<name>` 去重后追加；返回新增数量 */
  private appendIntake(refs: FileRef[]): number {
    const existing = this.state.pendingAttachments;
    const added: PendingAttachment[] = [];
    const activeModel =
      this.state.detail?.model?.model ??
      this.state.defaultModel?.model ??
      this.lightSetup?.model ??
      '';
    const isLight = this.state.engineKind === 'light';
    const deepSeekFilesApi = Boolean(
      isLight && this.lightSetup && supportsDeepSeekFilesApi(this.lightSetup),
    );
    const supportsVision = Boolean(isLight && activeModel && supportsVisionModel(activeModel));
    for (const ref of refs) {
      const id = `${hashPrefix(ref.hash ?? ref.relPath, 16)}:${ref.name}`;
      if (existing.some((item) => item.id === id) || added.some((item) => item.id === id)) continue;
      const classified = classifyWithCapabilities(ref.mime, ref.name, ref.bytes, {
        deepSeekFilesApi,
        supportsVision,
      });
      added.push({
        ...ref,
        id,
        kind: classified.kind,
        engine: classified.engine,
        saveOnly: classified.saveOnly,
        ...(classified.hint ? { hint: classified.hint } : {}),
        status: 'ready',
      });
    }
    if (added.length > 0) this.patch({ pendingAttachments: [...existing, ...added] });
    return added.length;
  }

  removeAttachment(id: string): void {
    this.patch({ pendingAttachments: this.state.pendingAttachments.filter((a) => a.id !== id) });
  }

  /* ---------------------------- 语音（云端 API -> 本地 SenseVoice 离线 -> 系统 SpeechRecognizer / TTS） ---------------------------- */

  private voiceMode: 'native' | 'offline' | 'api' | null = null;
  private speechUnsub: (() => void) | null = null;
  private voiceResultSeq = 0;

  private clearSpeechListener(): void {
    if (this.speechUnsub) {
      this.speechUnsub();
      this.speechUnsub = null;
    }
  }

  private mergedAsrInput(lightSetupOverride?: LightEngineSetup | null): CloudAsrConfigInput {
    const setup = lightSetupOverride ?? this.lightSetup;
    const savedSpeech = this.speechSetup;
    const dsKey = this.deepSeekSpeechKey;
    return {
      ...(setup?.baseURL ? { baseURL: setup.baseURL } : {}),
      ...(setup?.apiKey ? { apiKey: setup.apiKey } : {}),
      ...(setup?.authToken ? { authToken: setup.authToken } : {}),
      ...(savedSpeech?.baseURL ? { asrBaseURL: savedSpeech.baseURL } : {}),
      ...(savedSpeech?.apiKey ? { asrApiKey: savedSpeech.apiKey } : {}),
      ...(savedSpeech?.model ? { asrModel: savedSpeech.model } : {}),
      ...(dsKey ? { deepSeekApiKey: dsKey } : {}),
    };
  }

  private maybeShowVoiceApiHint(): void {
    if (this.voiceHintShownThisSession) return;
    if (resolveCloudAsrTarget(this.mergedAsrInput())) return;
    this.voiceHintShownThisSession = true;
    this.patch({
      voiceHint:
        '已用系统语音输入 · 填写自用语音 API Key（硅基流动免费 SenseVoice / Groq / DeepSeek）可免弹窗直接录音转写',
    });
  }

  private refreshVoiceState(): void {
    const asrInput = this.mergedAsrInput();
    const hasDeepSeekKey = Boolean(resolveDeepSeekTtsTarget(asrInput));
    const voiceReadiness = computeVoiceReadiness(
      asrInput,
      this.state.offlineAsrStatus,
      this.state.ttsVoice,
    );
    if (
      hasDeepSeekKey !== this.state.hasDeepSeekKey ||
      JSON.stringify(voiceReadiness) !== JSON.stringify(this.state.voiceReadiness)
    ) {
      this.patch({ hasDeepSeekKey, voiceReadiness });
    }
  }

  private setVoiceFeedback(raw: unknown, scene: 'tts' | 'asr' | 'offline-download'): void {
    this.patch({
      voiceFeedback: classifyVoiceError(raw, scene),
      error: null,
    });
  }

  dismissVoiceFeedback(): void {
    if (this.state.voiceFeedback !== null) this.patch({ voiceFeedback: null });
  }

  dismissTtsSetupModal(): void {
    if (this.state.ttsSetupModalOpen) this.patch({ ttsSetupModalOpen: false });
  }

  /** 从朗读引导弹窗或语音反馈卡片一键跳转「模型与 API Key」配置页 */
  openTtsKeySettings(): void {
    this.patch({
      view: 'settings',
      viewReturn: null,
      settingsRoute: 'providers',
      settingsDirectEntry: true,
      ttsSetupModalOpen: false,
      voiceFeedback: null,
      voiceHint: null,
      error: null,
    });
  }

  async setTtsVoice(voice: DeepSeekVoiceId): Promise<void> {
    if (!isDeepSeekVoiceId(voice)) return;
    await saveTtsVoice(voice);
    this.patch({ ttsVoice: voice });
    this.refreshVoiceState();
  }

  dismissVoiceHint(): void {
    if (this.state.voiceHint !== null) this.patch({ voiceHint: null });
  }

  openVoiceApiSettings(): void {
    this.patch({
      view: 'settings',
      viewReturn: null,
      settingsRoute: 'voice',
      settingsDirectEntry: true,
      ttsSetupModalOpen: false,
      voiceFeedback: null,
      voiceHint: null,
      error: null,
    });
  }

  async saveSpeechConfig(input: { baseURL: string; apiKey: string; model?: string }): Promise<void> {
    const baseURL = input.baseURL.trim().replace(/\/+$/, '');
    const apiKey = input.apiKey.trim() || this.speechSetup?.apiKey?.trim() || '';
    const model = (input.model ?? '').trim();
    if (!/^https?:\/\//i.test(baseURL)) {
      throw new Error('语音服务 Base URL 需以 http:// 或 https:// 开头');
    }
    if (!apiKey) {
      throw new Error('请填写自用语音 API Key');
    }
    const next: StoredSpeechConfig = { baseURL, apiKey, model };
    await persistSpeechConfig(next);
    this.speechSetup = next;
    this.voiceHintShownThisSession = false;
    this.patch({
      voiceHint: null,
      voiceFeedback: null,
      speechConfig: { baseURL, model, hasApiKey: true },
    });
    if (isDeepSeekEndpoint(baseURL)) {
      await this.syncUnifiedDeepSeekApiKey(apiKey);
    } else {
      this.refreshVoiceState();
    }
  }

  async clearSpeechConfig(): Promise<void> {
    await eraseSpeechConfig();
    this.speechSetup = null;
    this.patch({ speechConfig: null });
    this.refreshVoiceState();
  }

  private commitVoiceText(rawText: string): string | null {
    const text = rawText.trim();
    if (!text) return null;
    this.voiceResultSeq += 1;
    this.patch({
      voicePartialText: '',
      voiceResult: { seq: this.voiceResultSeq, text },
    });
    return text;
  }

  async refreshOfflineAsrStatus(): Promise<OfflineAsrStatus | null> {
    const status = await this.voiceDeps.getOfflineAsrStatus().catch(() => null);
    if (status) {
      this.patch({ offlineAsrStatus: status });
      this.refreshVoiceState();
    }
    return status;
  }

  async downloadOfflineAsrModel(): Promise<boolean> {
    this.patch({ error: null, voiceFeedback: null });
    try {
      const started = await this.voiceDeps.downloadOfflineAsrModel();
      await this.refreshOfflineAsrStatus();
      return started;
    } catch (err) {
      this.setVoiceFeedback(err, 'offline-download');
      return false;
    }
  }

  async cancelOfflineAsrDownload(): Promise<void> {
    await this.voiceDeps.cancelOfflineAsrDownload().catch(() => false);
    await this.refreshOfflineAsrStatus();
  }

  async deleteOfflineAsrModel(): Promise<boolean> {
    const ok = await this.voiceDeps.deleteOfflineAsrModel().catch(() => false);
    await this.refreshOfflineAsrStatus();
    return ok;
  }

  async setOfflineAsrEnabled(enabled: boolean): Promise<boolean> {
    const ok = await this.voiceDeps.setOfflineAsrEnabled(enabled).catch(() => false);
    await this.refreshOfflineAsrStatus();
    return ok;
  }

  private async ensureVoiceCredentialsLoaded(): Promise<void> {
    if (!this.lightSetup) {
      this.lightSetup = await this.engineDeps.loadLightConfig().catch(() => null);
    }
    if (!this.speechSetup) {
      const saved = await loadSpeechConfig().catch(() => null);
      if (saved) {
        this.speechSetup = saved;
        this.patch({
          speechConfig: {
            baseURL: saved.baseURL,
            model: saved.model,
            hasApiKey: Boolean(saved.apiKey),
          },
        });
      }
    }
    if (!this.deepSeekSpeechKey) {
      this.deepSeekSpeechKey = await loadDeepSeekSpeechKey().catch(() => null);
    }
    this.refreshVoiceState();
  }

  private async isOfflineAsrReady(): Promise<boolean> {
    const cached = this.state.offlineAsrStatus;
    if (cached) return Boolean(cached.readyForUse);
    const fresh = await this.refreshOfflineAsrStatus();
    return Boolean(fresh?.readyForUse);
  }

  private async startAudioRecorderForMode(
    mode: 'api' | 'offline',
    permErrMsg: string,
  ): Promise<boolean> {
    const granted = await this.voiceDeps.requestAudioPermission();
    if (!granted) {
      this.setVoiceFeedback(permErrMsg, 'asr');
      return false;
    }
    try {
      const started = await this.voiceDeps.startAudioRecord();
      if (!started) {
        this.setVoiceFeedback('当前设备不支持原生录音', 'asr');
        return false;
      }
      this.voiceMode = mode;
      this.patch({ recordingVoice: true, voicePartialText: '', error: null, voiceFeedback: null });
      return true;
    } catch (err) {
      this.setVoiceFeedback(err, 'asr');
      return false;
    }
  }

  private async finishRecordedAudioForMode(
    mode: 'api' | 'offline',
    opts: { minDurationMs: number; shortErrMsg: string; logTag: string },
  ): Promise<string | null> {
    const recorded = await this.voiceDeps.stopAudioRecord();
    if (!recorded || recorded.bytes <= 44 || recorded.durationMs < opts.minDurationMs) {
      this.setVoiceFeedback(opts.shortErrMsg, 'asr');
      return null;
    }
    if (mode === 'offline') {
      const text = (await this.voiceDeps.transcribeOfflineAudio(recorded.uri)).trim();
      if (!text) {
        this.setVoiceFeedback('未识别出语音内容，请重试', 'asr');
        return null;
      }
      return text;
    }
    const asrInput = this.mergedAsrInput();
    if (!resolveCloudAsrTarget(asrInput)) {
      this.setVoiceFeedback('请先填写自用语音 API Key（支持 DeepSeek / 硅基流动 / Groq）', 'asr');
      return null;
    }
    const text = (await this.voiceDeps.transcribeCloudAsr(asrInput, recorded.uri)).trim();
    if (!text) {
      this.setVoiceFeedback('未识别出语音内容，请重试', 'asr');
      return null;
    }
    appendHostLog(`[voice] ${opts.logTag}Mode=api len=${text.length}`);
    return text;
  }

  /**
   * 按住说话：按下即开始录音（优先级：云端 ASR > 本地 SenseVoice 离线模型 > 系统实时语音识别）。
   * 返回 true 表示录音已真正启动；返回 false 时已给出温和引导，调用方无需再弹错误。
   */
  async startHoldVoiceRecording(): Promise<boolean> {
    if (this.state.transcribingVoice) return false;
    if (this.state.recordingVoice) return true;

    await this.ensureVoiceCredentialsLoaded();

    if (resolveCloudAsrTarget(this.mergedAsrInput())) {
      return this.startAudioRecorderForMode('api', '需要麦克风权限才能按住说话');
    }

    if (await this.isOfflineAsrReady()) {
      return this.startAudioRecorderForMode('offline', '需要麦克风权限才能按住说话');
    }

    const nativeAvailable = await this.voiceDeps.isNativeSpeechAvailable().catch(() => false);
    if (nativeAvailable) {
      const granted = await this.voiceDeps.requestAudioPermission();
      if (!granted) {
        this.setVoiceFeedback('需要麦克风权限才能按住说话', 'asr');
        return false;
      }
      this.clearSpeechListener();
      this.speechUnsub = onSpeechRecognitionEvent((evt) => {
        if (evt.type === 'partial' && typeof evt.text === 'string' && this.state.recordingVoice) {
          this.patch({ voicePartialText: evt.text });
        }
      });
      try {
        const started = await this.voiceDeps.startSpeechRecognition('zh-CN');
        if (started) {
          this.voiceMode = 'native';
          this.patch({ recordingVoice: true, voicePartialText: '', error: null });
          return true;
        }
      } catch (err) {
        this.clearSpeechListener();
        appendHostLog(`[voice] holdNativeError=${err instanceof Error ? err.message : String(err)}`);
      }
      this.clearSpeechListener();
    }

    this.patch({
      error: null,
      voiceHint:
        '按住说话需先配语音 API Key，或在「设置 → 模型与语音」下载本地 SenseVoice 离线模型',
    });
    return false;
  }

  /** 按住说话上滑取消：立即中止录音并丢弃临时音频文件 */
  async cancelHoldVoiceRecording(): Promise<void> {
    const mode = this.voiceMode;
    this.voiceMode = null;
    this.clearSpeechListener();
    this.patch({ recordingVoice: false, transcribingVoice: false, voicePartialText: '' });
    if (mode === 'api' || mode === 'offline') {
      await this.voiceDeps.cancelAudioRecord().catch(() => false);
    } else if (mode === 'native') {
      await this.voiceDeps.cancelSpeechRecognition().catch(() => false);
    }
  }

  /**
   * 按住说话松开发送：停止录音并转写，返回识别文本。
   * 当 commitToDraft=false 时不写入草稿框，由调用方直接发送。
   */
  async finishHoldVoiceRecording(options?: { commitToDraft?: boolean }): Promise<string | null> {
    if (!this.state.recordingVoice && !this.voiceMode) return null;
    const mode = this.voiceMode;
    this.voiceMode = null;
    this.patch({ recordingVoice: false, transcribingVoice: true });
    const commitToDraft = options?.commitToDraft ?? false;

    if (mode === 'native') {
      try {
        const fallbackPartial = this.state.voicePartialText;
        const result = await this.voiceDeps.stopSpeechRecognition();
        this.clearSpeechListener();
        const text = (result?.text || fallbackPartial).trim();
        if (!text) {
          this.patch({ voicePartialText: '' });
          this.setVoiceFeedback('没听清刚才的话，请按住重新说', 'asr');
          return null;
        }
        return commitToDraft ? this.commitVoiceText(text) : text;
      } catch (err) {
        this.clearSpeechListener();
        void this.voiceDeps.cancelSpeechRecognition();
        this.setVoiceFeedback(err, 'asr');
        return null;
      } finally {
        this.patch({ transcribingVoice: false, voicePartialText: '' });
      }
    }

    try {
      const recordMode = mode === 'offline' ? 'offline' : 'api';
      const text = await this.finishRecordedAudioForMode(recordMode, {
        minDurationMs: 250,
        shortErrMsg: '说话时间太短，请按住再说一次',
        logTag: 'hold',
      });
      if (!text) return null;
      return commitToDraft ? this.commitVoiceText(text) : text;
    } catch (err) {
      appendHostLog(`[voice] holdAsrError=${err instanceof Error ? err.message : String(err)}`);
      this.setVoiceFeedback(err, 'asr');
      return null;
    } finally {
      this.patch({ transcribingVoice: false, voicePartialText: '' });
    }
  }

  async toggleVoiceRecording(): Promise<string | null> {
    if (this.state.transcribingVoice) return null;
    if (!this.state.recordingVoice) {
      await this.ensureVoiceCredentialsLoaded();

      if (resolveCloudAsrTarget(this.mergedAsrInput())) {
        await this.startAudioRecorderForMode('api', '需要麦克风权限才能使用语音录音');
        return null;
      }

      if (await this.isOfflineAsrReady()) {
        await this.startAudioRecorderForMode('offline', '需要麦克风权限才能使用语音录音');
        return null;
      }

      // 默认路径（未填写自用语音 API Key 且未开启离线模型时）：优先调起 Android 系统语音输入弹窗
      const dialogAvailable = await this.voiceDeps.isSpeechDialogAvailable().catch(() => false);
      appendHostLog(`[voice] dialog=${dialogAvailable} cloudAsr=false`);
      if (dialogAvailable) {
        this.patch({ error: null });
        try {
          const res = await this.voiceDeps.launchSpeechDialog('zh-CN');
          appendHostLog(
            `[voice] dialogResult cancelled=${Boolean(res?.cancelled)} len=${res?.text?.length ?? 0}`,
          );
          if (res && !res.cancelled) {
            const committed = this.commitVoiceText(res.text);
            if (!committed) {
              this.setVoiceFeedback('没听清刚才的话，请再试一次', 'asr');
              return null;
            }
            this.maybeShowVoiceApiHint();
            return committed;
          }
          return null;
        } catch (err) {
          appendHostLog(
            `[voice] dialogError=${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      const nativeAvailable = await this.voiceDeps.isNativeSpeechAvailable().catch(() => false);
      appendHostLog(`[voice] native=${nativeAvailable}`);
      if (nativeAvailable) {
        const granted = await this.voiceDeps.requestAudioPermission();
        if (!granted) {
          this.setVoiceFeedback('需要麦克风权限才能使用语音输入', 'asr');
          return null;
        }
        this.clearSpeechListener();
        this.speechUnsub = onSpeechRecognitionEvent((evt) => {
          if (evt.type === 'partial') {
            if (typeof evt.text === 'string' && this.state.recordingVoice) {
              this.patch({ voicePartialText: evt.text });
            }
            return;
          }
          if (evt.type === 'result') {
            this.clearSpeechListener();
            this.voiceMode = null;
            this.patch({ recordingVoice: false, transcribingVoice: false });
            const committed = this.commitVoiceText(evt.text ?? '');
            if (!committed) this.setVoiceFeedback('没听清刚才的话，请再试一次', 'asr');
            else this.maybeShowVoiceApiHint();
            return;
          }
          if (evt.type === 'error') {
            this.clearSpeechListener();
            this.voiceMode = null;
            this.patch({ recordingVoice: false, transcribingVoice: false, voicePartialText: '' });
            if (evt.message) this.setVoiceFeedback(evt.message, 'asr');
          }
        });
        try {
          const started = await this.voiceDeps.startSpeechRecognition('zh-CN');
          if (started) {
            this.voiceMode = 'native';
            this.patch({ recordingVoice: true, voicePartialText: '', error: null });
            return null;
          }
        } catch (err) {
          this.clearSpeechListener();
          appendHostLog(
            `[voice] nativeError=${err instanceof Error ? err.message : String(err)}`,
          );
          this.patch({
            voiceHint:
              '系统语音服务不可用；点右侧填自用免费语音 Key 或下载本地离线语音模型，也可先用键盘 🎤 输入',
            composerFocusNonce: this.state.composerFocusNonce + 1,
          });
          return null;
        }
        this.clearSpeechListener();
      }

      // 国产 ROM 未提供系统 RECOGNIZE_SPEECH 弹窗且未配 Key/离线模型：给出可一键跳转设置卡片的温和引导
      this.patch({
        error: null,
        voiceHint:
          '系统未自带语音弹窗 · 点右侧「填 Key」配免费转写或下载本地 SenseVoice 模型，或用键盘 🎤',
        composerFocusNonce: this.state.composerFocusNonce + 1,
      });
      return null;
    }

    const mode = this.voiceMode;
    this.voiceMode = null;
    this.patch({ recordingVoice: false, transcribingVoice: true });
    if (mode === 'native') {
      try {
        const fallbackPartial = this.state.voicePartialText;
        const result = await this.voiceDeps.stopSpeechRecognition();
        this.clearSpeechListener();
        const text = (result?.text || fallbackPartial).trim();
        if (!text) {
          this.patch({ voicePartialText: '' });
          this.setVoiceFeedback('未识别出语音内容，请再试一次', 'asr');
          return null;
        }
        const committed = this.commitVoiceText(text);
        if (committed) this.maybeShowVoiceApiHint();
        return committed;
      } catch (err) {
        this.clearSpeechListener();
        void this.voiceDeps.cancelSpeechRecognition();
        this.patch({ voicePartialText: '' });
        this.setVoiceFeedback(err, 'asr');
        return null;
      } finally {
        this.patch({ transcribingVoice: false });
      }
    }

    try {
      const recordMode = mode === 'offline' ? 'offline' : 'api';
      const text = await this.finishRecordedAudioForMode(recordMode, {
        minDurationMs: 0,
        shortErrMsg: '录音太短，没有识别到有效语音',
        logTag: 'tap',
      });
      if (!text) return null;
      return this.commitVoiceText(text);
    } catch (err) {
      appendHostLog(`[voice] asrError=${err instanceof Error ? err.message : String(err)}`);
      this.setVoiceFeedback(err, 'asr');
      return null;
    } finally {
      this.patch({ transcribingVoice: false, voicePartialText: '' });
    }
  }

  async toggleSpeakTurn(turnId: string, text: string): Promise<void> {
    if (this.state.speakingTurnId === turnId) {
      this.ttsEpoch += 1;
      await this.voiceDeps.stopAudioPlayback();
      this.patch({ speakingTurnId: null, speakingPhase: 'idle' });
      return;
    }

    await this.ensureVoiceCredentialsLoaded();
    const asrInput = this.mergedAsrInput();
    const ttsTarget = resolveDeepSeekTtsTarget(asrInput);
    if (!ttsTarget) {
      // 未配置 DeepSeek API Key 时不弹生硬红条，弹出温和引导弹窗引导去配置
      this.patch({ ttsSetupModalOpen: true, voiceFeedback: null, error: null });
      return;
    }

    const normalized = normalizeTextForTts(text);
    if (!normalized) {
      this.setVoiceFeedback('没有可朗读的文本内容', 'tts');
      return;
    }

    const epoch = ++this.ttsEpoch;
    await this.voiceDeps.stopAudioPlayback();
    this.patch({
      speakingTurnId: turnId,
      speakingPhase: 'loading',
      error: null,
      voiceFeedback: null,
    });

    const voiceId = this.state.ttsVoice;
    const endpoint = `${deepSeekRootUrl(ttsTarget.baseURL)}/v1/tools/tts`;
    const authHeader = `Bearer ${ttsTarget.apiKey}`;
    const cacheKey = buildTtsCacheKey(voiceId, normalized);

    try {
      if (this.voiceDeps.nativeStreamingTtsAvailable) {
        await this.voiceDeps.streamTtsAndPlay({
          endpoint,
          authHeader,
          text: normalized,
          voiceId,
          turnId,
          cacheKey,
          timeoutMs: 45_000,
        });
        if (
          epoch === this.ttsEpoch &&
          this.state.speakingTurnId === turnId &&
          this.state.speakingPhase === 'loading'
        ) {
          this.patch({ speakingPhase: 'playing' });
        }
        return;
      }

      let uri: string;
      if (this.voiceDeps.nativeSpeechHttpAvailable) {
        uri = await this.voiceDeps.synthesizeTtsToFile({
          endpoint,
          authHeader,
          text: normalized,
          voiceId,
          format: 'wav',
          turnId,
          timeoutMs: 45_000,
        });
      } else {
        const wavBytes = await this.voiceDeps.synthesizeSpeech(asrInput, text, voiceId);
        if (epoch !== this.ttsEpoch || this.state.speakingTurnId !== turnId) return;
        uri = await this.voiceDeps.writeTempTtsWav(wavBytes, turnId);
      }
      if (epoch !== this.ttsEpoch || this.state.speakingTurnId !== turnId) return;
      this.patch({ speakingPhase: 'playing' });
      await this.voiceDeps.playAudioFile(uri);
    } catch (err) {
      if (epoch !== this.ttsEpoch) return;
      appendHostLog(`[voice] ttsError=${err instanceof Error ? err.message : String(err)}`);
      if (this.state.speakingTurnId === turnId) {
        this.patch({ speakingTurnId: null, speakingPhase: 'idle' });
      }
      this.setVoiceFeedback(err, 'tts');
    }
  }

  /* ---------------------------- 模型 ---------------------------- */

  /** 拉一次宿主可用模型；打开面板前调用，失败不打扰用户 */
  async refreshModels(): Promise<void> {
    if (!this.client) return;
    try {
      const { models: rawModels, default: fallback } = await this.client.request('models.list', {});
      // APK 内置 light-daemon（独立守护进程）的 models.list 不带 efforts 时，在热更新前端层统一补齐与完整模式一致的推理档位
      const models: ModelOption[] =
        this.state.engineKind === 'light'
          ? rawModels.map((item) => {
              if ((item.efforts?.length ?? 0) > 0) return item;
              const reasoning = resolveLightModelReasoning({
                modelId: item.id,
                modelName: item.name,
                baseURL: this.lightSetup?.baseURL,
                ...(item.defaultEffort ? { serverDefaultEffort: item.defaultEffort } : {}),
              });
              if (!reasoning.efforts || reasoning.efforts.length === 0) return item;
              return {
                ...item,
                efforts: reasoning.efforts,
                ...(reasoning.defaultEffort ? { defaultEffort: reasoning.defaultEffort } : {}),
              };
            })
          : rawModels;
      // 缓存里可能是旧宿主的模型 id（例如 flash）；不在列表里就回退到宿主默认。
      // provider/model/effort 是一个整体：回退时尽量保留用户设过的 effort。
      // 完整引擎优先看 fullModelPreference；轻引擎以宿主自己报告的 default 为准，
      // 否则会把完整侧的 V4.1-Flash 显示在 chat 轻会话上。
      const hostDefault = fallback
        ? {
            ...fallback,
            ...(this.state.engineKind === 'light' &&
            this.lightSetup?.model === fallback.model &&
            this.lightSetup.reasoningEffort
              ? { reasoningEffort: this.lightSetup.reasoningEffort }
              : {}),
          }
        : undefined;
      const current =
        this.state.engineKind === 'proot'
          ? this.state.fullModelPreference ?? this.state.defaultModel
          : hostDefault;
      const currentOption = current
        ? models.find((m) => m.provider === current.provider && m.id === current.model)
        : undefined;
      const preferLow = this.state.engineKind === 'proot';
      if (current && currentOption) {
        const supported = resolveOptionDefaultEffort(currentOption, current.reasoningEffort, preferLow);
        const validated: ModelChoice = {
          provider: current.provider,
          model: current.model,
          ...(supported ? { reasoningEffort: supported } : {}),
        };
        this.patch({
          models,
          defaultModel: validated,
          ...(this.state.engineKind === 'proot' ? { fullModelPreference: validated } : {}),
        });
        return;
      }
      const fallbackOption = fallback
        ? models.find((m) => m.provider === fallback.provider && m.id === fallback.model)
        : undefined;
      const keepEffort = current?.reasoningEffort;
      const fallbackEffort = resolveOptionDefaultEffort(fallbackOption, keepEffort, preferLow);
      const fallbackChoice = fallback
        ? { ...fallback, ...(fallbackEffort ? { reasoningEffort: fallbackEffort } : {}) }
        : fallback;
      this.patch({
        models,
        defaultModel: fallbackChoice,
        ...(this.state.engineKind === 'proot' && fallbackChoice
          ? { fullModelPreference: fallbackChoice }
          : {}),
      });
    } catch {
      /* 宿主没实现就当没有模型可选 */
    }
  }

  openModelSheet(): void {
    this.patch({ modelSheetOpen: true });
    void this.refreshModels();
  }

  closeModelSheet(): void {
    this.patch({ modelSheetOpen: false });
  }

  /** 拉一次权限预设目录 */
  async refreshPermissions(): Promise<void> {
    if (!this.client) return;
    try {
      const { options, default: fallback } = await this.client.request('permissions.list', {});
      this.patch({ permissions: options, defaultPermission: fallback });
    } catch {
      /* 宿主没实现就不显示 */
    }
  }

  async refreshWorkspaces(): Promise<void> {
    if (!this.client) return;
    try {
      const { workspaces } = await this.client.request('workspaces.list', {});
      const source = this.sessionSource();
      this.patch({
        workspaces,
        ...(source
          ? { workspaceCache: { ...this.state.workspaceCache, [source]: workspaces } }
          : {}),
      });
    } catch {
      /* ignore */
    }
  }

  /** 新建工作区：完整引擎可创建在 /root/work 下，轻引擎显式不支持 */
  async createWorkspace(path: string): Promise<boolean> {
    if (!this.client) return false;
    const name = path.trim();
    if (!name) return false;
    try {
      const { workspace } = await this.client.request('workspaces.create', { path: name });
      const workspaces = [...this.state.workspaces.filter((item) => item.id !== workspace.id), workspace];
      const source = this.sessionSource();
      this.patch({
        workspaces,
        ...(source
          ? { workspaceCache: { ...this.state.workspaceCache, [source]: workspaces } }
          : {}),
        error: null,
      });
      this.persistUiCache();
      return true;
    } catch (error) {
      this.setError(humanizeError(error));
      return false;
    }
  }

  toggleWorkspacePin(workspaceId: string): void {
    const pins = { ...this.state.workspaceMeta.pins };
    if (pins[workspaceId]) delete pins[workspaceId];
    else pins[workspaceId] = true;
    this.patch({ workspaceMeta: { ...this.state.workspaceMeta, pins } });
    this.persistUiCache();
    this.scheduleAutoVaultBackup();
  }

  setWorkspaceGroup(workspaceId: string, group: string): void {
    const clean = group.trim().slice(0, 24);
    const groups = { ...this.state.workspaceMeta.groups };
    if (clean) groups[workspaceId] = clean;
    else delete groups[workspaceId];
    this.patch({ workspaceMeta: { ...this.state.workspaceMeta, groups } });
    this.persistUiCache();
    this.scheduleAutoVaultBackup();
  }

  setWorkspaceSortMode(sortMode: WorkspaceSortMode): void {
    this.patch({ workspaceMeta: { ...this.state.workspaceMeta, sortMode } });
    this.persistUiCache();
    this.scheduleAutoVaultBackup();
  }

  async reorderWorkspace(workspaceId: string, direction: 'up' | 'down'): Promise<void> {
    const { order, beforeWorkspaceId } = reorderWorkspaceIds(
      this.state.workspaceMeta.order,
      this.state.workspaces,
      workspaceId,
      direction,
    );
    this.patch({
      workspaceMeta: {
        ...this.state.workspaceMeta,
        sortMode: 'manual',
        order,
      },
    });
    this.persistUiCache();
    this.scheduleAutoVaultBackup();
    if (!this.client || this.state.engineKind === 'light') return;
    try {
      const res = await this.client.request('workspaces.reorder', {
        workspaceId,
        ...(beforeWorkspaceId ? { beforeWorkspaceId } : {}),
      });
      if (Array.isArray(res.workspaceIds) && res.workspaceIds.length > 0) {
        this.patch({
          workspaceMeta: { ...this.state.workspaceMeta, sortMode: 'manual', order: res.workspaceIds },
        });
        this.persistUiCache();
      }
    } catch {
      /* 本地顺序已保存，宿主不支持时静默忽略 */
    }
  }

  async renameWorkspaceEntry(workspaceId: string, title: string): Promise<boolean> {
    if (!this.client) return false;
    const clean = title.trim();
    if (!clean) return false;
    try {
      const { workspace } = await this.client.request('workspaces.rename', {
        workspaceId,
        title: clean,
      });
      const workspaces = this.state.workspaces.map((item) =>
        item.id === workspaceId ? workspace : item,
      );
      const source = this.sessionSource();
      this.patch({
        workspaces,
        ...(source
          ? { workspaceCache: { ...this.state.workspaceCache, [source]: workspaces } }
          : {}),
        error: null,
      });
      this.persistUiCache();
      return true;
    } catch (error) {
      this.setError(humanizeError(error));
      return false;
    }
  }

  async deleteWorkspaceEntry(workspaceId: string): Promise<boolean> {
    if (!this.client) return false;
    try {
      await this.client.request('workspaces.delete', { workspaceId });
      const workspaces = this.state.workspaces.filter((item) => item.id !== workspaceId);
      const pins = { ...this.state.workspaceMeta.pins };
      delete pins[workspaceId];
      const groups = { ...this.state.workspaceMeta.groups };
      delete groups[workspaceId];
      const order = this.state.workspaceMeta.order.filter((id) => id !== workspaceId);
      const source = this.sessionSource();
      this.patch({
        workspaces,
        ...(source
          ? { workspaceCache: { ...this.state.workspaceCache, [source]: workspaces } }
          : {}),
        ...(this.state.draftWorkspaceId === workspaceId ? { draftWorkspaceId: workspaces[0]?.id ?? null } : {}),
        workspaceMeta: { ...this.state.workspaceMeta, pins, groups, order },
        error: null,
      });
      this.persistUiCache();
      this.scheduleAutoVaultBackup();
      return true;
    } catch (error) {
      this.setError(humanizeError(error));
      return false;
    }
  }

  /** 完整引擎返回的 detail 只取状态/模型/权限，逻辑会话的合并回合及本地计划审批标记不能丢 */
  private mergePhysicalDetail(session: SessionDetail): SessionDetail {
    const current = this.state.detail;
    if (!current) return session;
    const link = this.linkForSession(this.state.currentId);
    if (!link || current.id !== link.id) {
      if (current.id !== session.id) return session;
      const planMetaById = new Map<string, Pick<NonNullable<Turn['meta']>, 'plan' | 'planApproved' | 'planSuperseded'>>();
      for (const turn of current.turns) {
        if (turn.meta?.plan || turn.meta?.planApproved || turn.meta?.planSuperseded) {
          planMetaById.set(turn.id, {
            ...(turn.meta.plan ? { plan: true } : {}),
            ...(turn.meta.planApproved !== undefined ? { planApproved: turn.meta.planApproved } : {}),
            ...(turn.meta.planSuperseded !== undefined ? { planSuperseded: turn.meta.planSuperseded } : {}),
          });
        }
      }
      if (planMetaById.size === 0) return session;
      return {
        ...session,
        turns: session.turns.map((turn) => {
          const preserved = planMetaById.get(turn.id);
          if (!preserved) return turn;
          return { ...turn, meta: { ...preserved, ...turn.meta } };
        }),
      };
    }
    return {
      ...current,
      status: session.status,
      updatedAt: session.updatedAt,
      ...(session.model ? { model: session.model } : {}),
      permission: session.permission,
      contract: session.contract,
    };
  }

  /**
   * 切会话的权限（沙箱 + 审批策略一起换）；还没开会话时记成默认。
   *
   * `logicalId` 用于退出计划模式时恢复**刚刚离开的会话**（会话可能已经切走）；
   * 目标侧和当前引擎不一致时静默跳过，绝不把旧会话 id 发到另一台引擎。
   */
  async setPermission(preset: string, logicalId?: string): Promise<void> {
    const targetId = logicalId ?? this.state.currentId;
    if (!this.client) return;
    if (!targetId) {
      this.patch({ defaultPermission: preset });
      return;
    }
    const link = this.linkForSession(targetId);
    if (logicalId) {
      if (link) {
        if (link.activeSide === 'full' && this.state.engine.mode !== 'full') return;
        if (link.activeSide === 'light' && this.state.engine.mode === 'full') return;
      } else if (this.state.engineKind === null) {
        return;
      }
    }
    try {
      const { session } = await this.client.request('sessions.setPermission', {
        sessionId: this.physicalIdFor(targetId),
        preset,
      });
      // 只更新当前 detail；恢复旧会话时不覆盖现在打开的会话；容忍只返回 ok 的精简宿主响应
      if (session && (!logicalId || this.state.currentId === targetId)) {
        this.patch({ detail: this.mergePhysicalDetail(session) });
      }
    } catch (err) {
      // 计划模式恢复失败不打断当前会话；普通切换仍按原行为报错
      if (!logicalId) this.fail(err);
    }
  }

  /** 切当前会话的模型；还没开会话时记成默认，发第一条消息时带进新会话 */
  async setModel(provider: string, model: string, reasoningEffort?: string): Promise<void> {
    const { currentId } = this.state;
    if (!this.client) return;
    // 轻引擎选到完整侧同款模型时，沿用完整侧的 Low/High；否则 flash 不会进思考模式
    const effectiveEffort =
      reasoningEffort ??
      (this.state.engineKind === 'light' &&
      this.state.fullModelPreference &&
      modelFamily(this.state.fullModelPreference.model) === modelFamily(model)
        ? this.state.fullModelPreference.reasoningEffort
        : undefined);
    if (!currentId) {
      const nextChoice = {
        provider,
        model,
        ...(effectiveEffort ? { reasoningEffort: effectiveEffort } : {}),
      };
      if (this.state.engineKind === 'light') {
        await this.persistLightModel(provider, model, effectiveEffort);
        if (this.lightDaemonWsUrl && this.lightSetup) {
          void configureNativeLightDaemon(JSON.stringify(this.lightSetup)).catch(() => undefined);
        }
      }
      this.patch({
        defaultModel: nextChoice,
        ...(this.state.engineKind === 'proot' ? { fullModelPreference: nextChoice } : {}),
        modelSheetOpen: false,
      });
      this.persistUiCache();
      return;
    }
    try {
      const { session } = await this.client.request('sessions.setModel', {
        sessionId: this.physicalIdFor(currentId),
        provider,
        model,
        ...(effectiveEffort ? { reasoningEffort: effectiveEffort } : {}),
      });
      // 用户手动选的模型/effort 也记为下一次新会话的默认值，否则切完整/新建会掉回 High。
      // 完整引擎的选择另存一份 fullModelPreference，切到轻引擎时不会被模型列表回退覆盖。
      // 轻引擎还要写回 SecureStore，否则重启后又回到 deepseek-chat。
      if (this.state.engineKind === 'light') {
        await this.persistLightModel(provider, model, effectiveEffort);
      }
      const choice = { provider, model, ...(effectiveEffort ? { reasoningEffort: effectiveEffort } : {}) };
      this.patch({
        detail: this.mergePhysicalDetail(session),
        defaultModel: choice,
        ...(this.state.engineKind === 'proot' ? { fullModelPreference: choice } : {}),
        modelSheetOpen: false,
      });
      this.persistUiCache();
    } catch (err) {
      this.fail(err);
    }
  }

  private approvalSnapshot(approvalId: string): Approval | undefined {
    for (const turn of this.state.detail?.turns ?? []) {
      for (const block of turn.blocks) {
        if (block.kind === 'approval' && block.approvalId === approvalId && block.snapshot) {
          return block.snapshot;
        }
      }
    }
    return undefined;
  }

  /**
   * 把处理结果写进时间线快照与持久化缓存；后续即使重启重载，也只画只读卡。
   * 传 `commit: false` 时只返回更新后的 `SessionDetail` 供调用方与 approvals/status 合并单次原子 patch，
   * 避免点击「批准」瞬间连续触发两次全量重渲染。
   */
  private markApprovalResolved(
    approvalId: string,
    resolution: ApprovalResolution,
    options?: { commit?: boolean },
  ): SessionDetail | null {
    const base = this.state.approvals[approvalId] ?? this.approvalSnapshot(approvalId);
    const cacheKeys = this.approvalCacheKeys(approvalId, base);
    for (const key of cacheKeys) {
      this.resolvedApprovalCache[key] = resolution;
    }
    if (base) {
      for (const k of approvalNotifyKeys(base)) this.notifiedApprovals.delete(k);
    } else {
      this.notifiedApprovals.delete(approvalId);
    }
    this.schedulePersistUiCache(60);
    const detail = this.state.detail;
    if (!detail) return null;
    let turns = detail.turns;
    let changed = false;
    for (let turnIndex = 0; turnIndex < turns.length; turnIndex += 1) {
      const turn = turns[turnIndex]!;
      let blocks = turn.blocks;
      for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
        const block = blocks[blockIndex]!;
        if (block.kind !== 'approval') continue;
        const blockKeys = this.approvalCacheKeys(block.approvalId, block.snapshot);
        const matches = cacheKeys.some((k) => blockKeys.includes(k));
        if (!matches) continue;
        const snapshot = base ?? block.snapshot;
        if (!snapshot) continue;
        const merged = withApprovalResolution(snapshot, resolution);
        // 幂等校验：若快照上已写入相同决议，避免重复生成新引用引起无谓重渲染
        const prevRes = block.snapshot?.resolution;
        if (
          prevRes &&
          prevRes.decision === merged.resolution?.decision &&
          prevRes.custom === merged.resolution?.custom &&
          JSON.stringify(prevRes.selected ?? []) === JSON.stringify(merged.resolution?.selected ?? [])
        ) {
          continue;
        }
        if (blocks === turn.blocks) blocks = turn.blocks.slice();
        blocks[blockIndex] = {
          ...block,
          snapshot: merged,
        };
        changed = true;
      }
      if (blocks !== turn.blocks) {
        if (turns === detail.turns) turns = detail.turns.slice();
        turns[turnIndex] = { ...turn, blocks };
      }
    }
    if (!changed) return null;
    const nextDetail = { ...detail, turns };
    if (options?.commit !== false) {
      this.patch({ detail: nextDetail });
    }
    return nextDetail;
  }

  async resolveApproval(approvalId: string, decision: ApprovalDecision): Promise<void> {
    if (!this.client) return;
    const currentId = this.state.currentId;
    const sessionStatus = this.state.detail?.status;
    if (sessionStatus && sessionStatus !== 'running' && sessionStatus !== 'waiting_approval') {
      const next = { ...this.state.approvals };
      delete next[approvalId];
      this.patch({ approvals: next });
      this.setError('这一轮已经结束，审批卡已失效；重新发一条消息继续。');
      return;
    }
    const approvalSnap = this.approvalSnapshot(approvalId);
    // 长耗时等待审批期间（如 > 5 分钟）完整/远程 WS 可能已半开失效：提交前先快速探活重连
    if (this.state.engineKind !== 'light' && this.client.verifyOrReconnect) {
      await this.client.verifyOrReconnect(3_500).catch(() => false);
    }
    try {
      await this.client.request('approvals.resolve', { approvalId, decision });
      const resolvedDetail = this.markApprovalResolved(
        approvalId,
        {
          decision,
          by: 'user',
          at: Date.now(),
        },
        { commit: false },
      );
      const next = { ...this.state.approvals };
      delete next[approvalId];
      if (approvalSnap?.callId) delete next[approvalSnap.callId];
      const now = this.now();
      this.lastStreamActivityAt = now;
      const baseDetail = resolvedDetail ?? this.state.detail;
      const nextDetail =
        baseDetail && baseDetail.status === 'waiting_approval'
          ? { ...baseDetail, status: 'running' as const }
          : resolvedDetail;
      this.patch({
        approvals: next,
        lastStreamActivityAt: now,
        ...(nextDetail ? { detail: nextDetail } : {}),
        ...(baseDetail && baseDetail.status === 'waiting_approval' ? { busy: true } : {}),
      });
      // 若长等待期间上游 $events 已静默断流导致「正在准备下一步」不推进，复用回前台僵尸流探测自动自愈
      if (this.state.engineKind !== 'light') {
        this.scheduleForegroundStallCheck();
      }
    } catch (err) {
      // 卡片先撤掉，别让用户对着一个已经失效的审批反复点
      const next = { ...this.state.approvals };
      delete next[approvalId];
      this.patch({ approvals: next });
      const errCode = (err as { code?: unknown })?.code;
      const isStale =
        errCode === 'not_found' ||
        (err instanceof Error && /已失效|已经失效|not_found|不存在/i.test(err.message));
      if (isStale && currentId && this.state.currentId === currentId) {
        this.markApprovalResolved(approvalId, {
          decision,
          by: 'user',
          at: Date.now(),
        });
        appendHostLog(
          `[approval] stale approval recovery id=${approvalId} decision=${decision} sid=${currentId}`,
        );
        await this.syncActiveSessionAfterRecovery().catch(() => undefined);
        const latest = this.state.detail;
        if (latest && latest.id === currentId && latest.status === 'running') {
          const physicalId = this.physicalIdFor(currentId);
          await this.client.request('sessions.stop', { sessionId: physicalId }).catch(() => undefined);
          const finalizedTurns = latest.turns.map((t) =>
            t.status === 'streaming' ? { ...t, status: 'done' as const } : t,
          );
          this.activeRun = null;
          this.patch({
            detail: { ...latest, status: 'idle', turns: finalizedTurns },
            busy: false,
          });
        } else {
          this.patch({ busy: false });
        }
        if (decision === 'approve') {
          const subject = approvalSnap?.command || approvalSnap?.title || '刚才等待确认的命令';
          await this.send(
            `刚才等待确认的操作（${subject.slice(0, 80)}）我已同意，请继续执行未完成的步骤。`,
            { skipRoute: true },
          );
          return;
        }
        this.setError('这条审批等待超时已失效，已帮你同步到最新状态。');
        return;
      }
      this.fail(err);
    }
  }

  /**
   * 回答 ask_user_question。
   * selected 是选中的选项文案；custom 是"自己说"的自由文本（两者可以同时有）。
   */
  async answerQuestion(callId: string, questionId: string, selected: string[], custom?: string): Promise<void> {
    const { currentId } = this.state;
    if (!this.client || !currentId) return;
    const link = this.linkForSession(currentId);
    if (
      this.state.detailReadOnlyEngine ||
      (link && isConversationReadOnly(link, this.state.engine.mode))
    ) {
      this.setError('当前引擎与会话所属引擎不一致，请先点上方横幅切回对应引擎后再作答。');
      return;
    }

    const snapshot = this.state.approvals[callId] ?? this.approvalSnapshot(callId);
    const physicalId = this.physicalIdFor(currentId);
    const resolvedPayload: ApprovalResolution = {
      decision: 'approve',
      selected,
      ...(custom ? { custom } : {}),
      by: 'user',
      at: Date.now(),
    };

    const removeApprovals = (prev: Record<string, Approval>): Record<string, Approval> => {
      const next = { ...prev };
      delete next[callId];
      if (snapshot?.callId) delete next[snapshot.callId];
      if (snapshot?.intent?.callId) delete next[snapshot.intent.callId];
      return next;
    };

    const sendFallbackAnswer = async (): Promise<void> => {
      const answer = custom?.trim() || selected.join('、');
      const subject = snapshot?.summary || snapshot?.title || '刚才的问题';
      const text = answer
        ? `关于「${subject}」，我选择：${answer}。请继续。`
        : `关于「${subject}」，我先跳过，你按自己的判断继续。`;
      const curDetail = this.state.detail;
      if (curDetail && curDetail.id === currentId && (curDetail.status === 'waiting_approval' || curDetail.status === 'running')) {
        await this.client?.request('sessions.stop', { sessionId: physicalId }).catch(() => undefined);
        const finalizedTurns = curDetail.turns.map((t) =>
          t.status === 'streaming' ? { ...t, status: 'done' as const } : t,
        );
        this.activeRun = null;
        this.patch({
          detail: { ...curDetail, status: 'idle', turns: finalizedTurns },
          busy: false,
        });
      }
      const resolvedDetail = this.markApprovalResolved(callId, resolvedPayload, { commit: false });
      this.patch({
        approvals: removeApprovals(this.state.approvals),
        ...(resolvedDetail ? { detail: resolvedDetail } : {}),
      });
      const ok = await this.send(text, { skipRoute: true });
      if (!ok) return;
    };

    const sessionStatus = this.state.detail?.status;
    if (sessionStatus && sessionStatus !== 'running' && sessionStatus !== 'waiting_approval') {
      await sendFallbackAnswer();
      return;
    }
    // 长耗时等待期间完整/远程 WS 可能已半开失效：提交回答前先快速探活重连
    if (this.state.engineKind !== 'light' && this.client.verifyOrReconnect) {
      await this.client.verifyOrReconnect(3_500).catch(() => false);
    }
    try {
      await this.client.request('questions.answer', {
        sessionId: physicalId,
        callId,
        answers: [{ id: questionId, selected, ...(custom ? { custom } : {}) }],
      });
      const resolvedDetail = this.markApprovalResolved(
        callId,
        { ...resolvedPayload, at: Date.now() },
        { commit: false },
      );
      const next = removeApprovals(this.state.approvals);
      const now = this.now();
      this.lastStreamActivityAt = now;
      const baseDetail = resolvedDetail ?? this.state.detail;
      const nextDetail =
        baseDetail && baseDetail.status === 'waiting_approval'
          ? { ...baseDetail, status: 'running' as const }
          : resolvedDetail;
      this.patch({
        approvals: next,
        lastStreamActivityAt: now,
        ...(nextDetail ? { detail: nextDetail } : {}),
        ...(baseDetail && baseDetail.status === 'waiting_approval' ? { busy: true } : {}),
      });
      // 若回答后等待流/事件未推进，启动僵尸流对账巡检自动对齐或自愈
      if (this.state.engineKind !== 'light') {
        this.scheduleForegroundStallCheck();
      }
    } catch {
      appendHostLog(`[qa] questions.answer expired for ${callId}, reconciling before fallback`);
      // 先对账一次：若服务端其实已经收到并完成/正在运行，不重发冗余消息
      if (this.state.engineKind !== 'light') {
        await this.syncActiveSessionAfterRecovery().catch(() => undefined);
      }
      await sendFallbackAnswer();
    }
  }

  /* ------------------------ EngineManager ------------------------ */

  /**
   * 冷启动入口：恢复本地缓存 → 通知权限 → 连轻引擎。
   *
   * 完整引擎**不会**在这里被连接；只有 tier==='always'（或智能预热条件满足）时
   * 才 `warmLocalHost()` 把 proot 拉起来（只预热、不连接）。
   * BOOT 事件本身只发 connect-light —— 回归锁在 engineManager 里。
   */
  engineStart(): Promise<void> {
    if (this.engineStartInFlight) return this.engineStartInFlight;
    if (this.engineStarted) return Promise.resolve();
    this.engineStarted = true;
    const run = this.engineStartInner().finally(() => {
      if (this.engineStartInFlight === run) this.engineStartInFlight = null;
    });
    this.engineStartInFlight = run;
    return run;
  }

  private async engineStartInner(): Promise<void> {
    await this.hydrateLocalCache();
    await this.loadAgentExtensions();
    void ensureNotificationPermission();
    // 没有轻引擎配置、且用户上次选了「先用完整模式」：直接起完整引擎，不再弹配置页
    if (!this.lightSetup) {
      const saved = await this.engineDeps.loadLightConfig().catch(() => null);
      if (!saved) {
        const skipped = await this.engineDeps.loadLightSetupSkipped().catch(() => false);
        if (skipped && this.engineDeps.hostAvailable) {
          this.emitEngine({ type: 'BOOT', tier: this.state.prewarmTier, now: this.now() });
          this.startIdleSweeper();
          const ok = await this.switchEngine('full');
          if (ok) {
            this.closeLightSetup();
            this.closeSettings();
          } else {
            this.setError('完整模式没启动起来；可以稍后重试，或在设置里登录账号 / 配置模型渠道。');
          }
          return;
        }
      }
    }

    const effects = this.emitEngine({ type: 'BOOT', tier: this.state.prewarmTier, now: this.now() });
    this.startIdleSweeper();
    await this.runEngineEffects(effects);
    if (this.state.engine.mode !== 'light') return;
    // trigger 档冷启动绝不自动拉起 proot（严格按需挂载、用完即卸）；仅常备档自动预热
    if (this.state.engine.tier === 'always') void this.warmLocalHost();
    else void this.maybeSmartPrewarm();
  }

  /** 用户有动作：空闲回收计时重新开始（发送/开会话/回前台时调用） */
  noteUserActivity(): void {
    this.emitEngine({ type: 'USER_ACTIVITY', now: this.now() });
  }

  /** 切预热档位：触发式（默认）/ 智能 / 常备，写进 ui-cache */
  setPrewarmTier(tier: PrewarmTier): void {
    this.emitEngine({ type: 'SET_TIER', tier });
    this.persistUiCache();
    if (!this.engineDeps.hostAvailable) return;
    if (tier === 'always' && !this.state.engine.prootWarm) void this.warmLocalHost();
    if (tier === 'smart') void this.maybeSmartPrewarm();
  }

  /**
   * 首页/抽屉的“去配置”入口：打开设置并直接落在账号 / 模型提供商页。
   * 标记 settingsDirectEntry 为 true，返回时直接退回首页。
   */
  openSettingsPage(
    route: 'account' | 'providers' | 'engine' | 'light' | 'vault' | 'memory' | 'skills' | 'mcp',
  ): void {
    this.patch({
      view: 'settings',
      viewReturn: null,
      settingsRoute: route,
      settingsDirectEntry: true,
      lightSetupOpen: route === 'light',
      error: null,
    });
  }

  /* ------------------ Stage 1 & 2：长期记忆 / 个人技能 / 移动端 MCP ------------------ */

  hasActiveMcpTools(): boolean {
    return this.state.mcpServers.some((s) => s.enabled && s.tools.length > 0);
  }

  hasCustomSkills(): boolean {
    return this.state.skills.some((s) => !s.builtin);
  }

  private buildDynamicSystemPrompt(): string {
    return [
      buildMcpSystemPromptCatalog(this.state.mcpServers),
      buildInstalledSkillsSystemCatalog(this.state.skills),
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  private resolveActiveSkillDirective(slug: string): string | null {
    const clean = slug.trim().toLowerCase();
    if (!clean) return null;
    const hit = this.state.skills.find((s) => s.slug.toLowerCase() === clean);
    if (!hit) return null;
    return buildActiveSkillSystemDirective(hit, this.state.mcpServers);
  }

  /** 启动或 Vault 还原后并行加载 MEMORY.md、技能目录与 MCP 服务配置 */
  async loadAgentExtensions(): Promise<void> {
    try {
      const [memory, skills, mcpServers] = await Promise.all([
        loadPersonalMemory().catch(() => ({ enabled: true, entries: [] })),
        loadPersonalSkills().catch(() => []),
        loadMcpServers().catch(() => []),
      ]);
      this.patch({ memory, skills, mcpServers });
      await this.ensureMcpToolsAttached();
    } catch {
      // 扩展加载失败不阻塞主流程
    }
  }

  async refreshPersonalMemory(): Promise<MemoryState> {
    const memory = await loadPersonalMemory().catch(() => this.state.memory);
    this.patch({ memory });
    return memory;
  }

  async setMemoryEnabled(enabled: boolean): Promise<void> {
    const next: MemoryState = { ...this.state.memory, enabled };
    this.patch({ memory: next });
    await savePersonalMemory(next);
  }

  async setMemoryAutoCollect(autoCollect: boolean): Promise<void> {
    const next: MemoryState = { ...this.state.memory, autoCollect };
    this.patch({ memory: next });
    await savePersonalMemory(next);
  }

  private async resolveActiveDistillModel(): Promise<LightModelConfig | null> {
    const saved =
      this.lightSetup ?? (await this.engineDeps.loadLightConfig().catch(() => null));
    const token = (await loadAccountToken().catch(() => null))?.trim() || '';
    const baseURL = saved?.baseURL?.trim() || 'https://api.deepseek.com/v1';
    const apiKey = saved?.apiKey?.trim() || '';
    const authToken = saved?.authToken?.trim() || token;
    if (!apiKey && !authToken) return null;
    const model =
      this.state.detail?.model?.model?.trim() ||
      saved?.model?.trim() ||
      'deepseek-chat';
    return {
      baseURL,
      apiKey,
      ...(authToken ? { authToken } : {}),
      model,
      ...(saved?.providerName ? { providerName: saved.providerName } : {}),
    };
  }

  private async distillTurnsIntoPersonalMemory(turns: readonly Turn[]): Promise<number> {
    if (turns.length === 0) return 0;
    const model = await this.resolveActiveDistillModel();
    if (!model) return 0;
    await this.refreshPersonalMemory();
    const candidates = await distillTurnsWithLlm({
      turns,
      existingEntries: this.state.memory.entries,
      model,
      summarize: async (cfg, msgs, sig) => {
        const out = await streamChat(cfg, {
          messages: msgs,
          tools: [],
          ...(sig ? { signal: sig } : {}),
          idleTimeoutMs: 20_000,
        });
        return out.text;
      },
    });
    if (candidates.length === 0) return 0;
    return this.addMemoryEntries(candidates);
  }

  /**
   * 手动/补齐扫描最近若干个会话，调用当前模型自动整理值得长期保留的个人记忆。
   */
  async distillRecentSessionsMemory(
    limit = 5,
  ): Promise<{ scanned: number; added: number; error?: string }> {
    const model = await this.resolveActiveDistillModel();
    if (!model) {
      return { scanned: 0, added: 0, error: '尚未登录账号或配置 API Key，暂时无法调用 AI 整理记忆。' };
    }
    const candidates = this.state.sessions.slice(0, Math.max(1, limit));
    let scanned = 0;
    let added = 0;

    // 若当前已打开会话且不在列表前几位，也纳入本次扫描
    const seenIds = new Set<string>();
    const toScan: Array<{ id: string; detail?: SessionDetail }> = [];
    if (this.state.detail && this.state.detail.turns.length > 0) {
      seenIds.add(this.state.detail.id);
      toScan.push({ id: this.state.detail.id, detail: this.state.detail });
    }
    for (const s of candidates) {
      if (toScan.length >= limit) break;
      if (seenIds.has(s.id)) continue;
      seenIds.add(s.id);
      toScan.push({ id: s.id, detail: this.detailCache.get(s.id) });
    }

    for (const item of toScan) {
      let detail = item.detail;
      if (!detail && this.client) {
        const physicalId = this.physicalIdFor(item.id);
        const got = await this.client
          .request('sessions.get', { sessionId: physicalId })
          .catch(() => null);
        if (got?.session) detail = got.session;
      }
      if (!detail || detail.turns.length === 0) continue;
      const userCount = detail.turns.filter((t) => t.role === 'user').length;
      if (userCount === 0) continue;
      scanned += 1;
      try {
        const count = await this.distillTurnsIntoPersonalMemory(detail.turns);
        added += count;
        this.distilledSessionCounts.set(item.id, userCount);
      } catch {
        // 单条会话整理失败不阻断其他会话
      }
    }
    await this.refreshPersonalMemory();
    return { scanned, added };
  }

  async addMemoryEntry(category: MemoryCategory, text: string): Promise<boolean> {
    const entry = createMemoryEntry(category, text);
    if (!entry) return false;
    const entries = upsertMemoryEntries(this.state.memory.entries, [
      { category: entry.category, text: entry.text, enabled: true },
    ]);
    const next: MemoryState = { ...this.state.memory, entries };
    this.patch({ memory: next });
    await savePersonalMemory(next);
    this.scheduleAutoVaultBackup();
    return true;
  }

  async addMemoryEntries(candidates: MemoryCandidate[]): Promise<number> {
    const before = this.state.memory.entries.length;
    const entries = upsertMemoryEntries(this.state.memory.entries, candidates);
    const added = entries.length - before;
    if (added <= 0) return 0;
    const next: MemoryState = { ...this.state.memory, entries };
    this.patch({ memory: next });
    await savePersonalMemory(next);
    this.scheduleAutoVaultBackup();
    return added;
  }

  async toggleMemoryEntry(id: string): Promise<void> {
    const entries = this.state.memory.entries.map((item) =>
      item.id === id ? { ...item, enabled: !item.enabled, updatedAt: this.now() } : item,
    );
    const next: MemoryState = { ...this.state.memory, entries };
    this.patch({ memory: next });
    await savePersonalMemory(next);
    this.scheduleAutoVaultBackup();
  }

  async updateMemoryEntry(id: string, category: MemoryCategory, text: string): Promise<boolean> {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return false;
    const entries = this.state.memory.entries.map((item) =>
      item.id === id ? { ...item, category, text: clean, updatedAt: this.now() } : item,
    );
    const next: MemoryState = { ...this.state.memory, entries };
    this.patch({ memory: next });
    await savePersonalMemory(next);
    this.scheduleAutoVaultBackup();
    return true;
  }

  async deleteMemoryEntry(id: string): Promise<void> {
    const entries = this.state.memory.entries.filter((item) => item.id !== id);
    const next: MemoryState = { ...this.state.memory, entries };
    this.patch({ memory: next });
    await savePersonalMemory(next);
    this.scheduleAutoVaultBackup();
  }

  async readRawMemoryMarkdown(): Promise<string> {
    return readRawMemoryMarkdown();
  }

  async saveRawMemoryMarkdown(markdown: string): Promise<MemoryState> {
    const parsed = await writeRawMemoryMarkdown(markdown);
    this.patch({ memory: parsed });
    this.scheduleAutoVaultBackup();
    return parsed;
  }

  extractMemoryCandidatesFromCurrent(): MemoryCandidate[] {
    const detail = this.state.detail;
    if (!detail || detail.turns.length === 0) return [];
    return extractCandidateMemoriesFromTurns(detail.turns, this.state.memory.entries);
  }

  async refreshPersonalSkills(): Promise<PersonalSkill[]> {
    const skills = await loadPersonalSkills().catch(() => this.state.skills);
    this.patch({ skills });
    await this.ensureMcpToolsAttached();
    return skills;
  }

  async savePersonalSkill(skill: PersonalSkill): Promise<PersonalSkill[]> {
    const skills = await savePersonalSkill(skill);
    this.patch({ skills });
    await this.ensureMcpToolsAttached();
    this.scheduleAutoVaultBackup();
    return skills;
  }

  async deletePersonalSkill(slug: string): Promise<PersonalSkill[]> {
    const skills = await deletePersonalSkill(slug);
    this.patch({ skills });
    await this.ensureMcpToolsAttached();
    this.scheduleAutoVaultBackup();
    return skills;
  }

  async toggleSkillPinnedHome(slug: string): Promise<void> {
    const target = this.state.skills.find((s) => s.slug === slug);
    if (!target) return;
    await this.savePersonalSkill({ ...target, pinnedHome: !target.pinnedHome });
  }

  distillSkillFromCurrentSession(): PersonalSkill | null {
    const detail = this.state.detail;
    if (!detail || detail.turns.length === 0) return null;
    return distillSkillFromSession(detail);
  }

  /** 调用当前模型把一句话需求生成规范的 `SKILL.md` 草稿（离线或无模型时平滑降级为本地模板） */
  async generateSkillDraftWithLlm(idea: string): Promise<{ skill: PersonalSkill; usedLlm: boolean }> {
    const fallback = draftSkillFromNaturalLanguage(idea);
    const model = await this.resolveActiveDistillModel();
    if (!model) return { skill: fallback, usedLlm: false };
    try {
      const out = await streamChat(model, {
        messages: [
          {
            role: 'system',
            content: [
              '你是专业的 Agent Skill（SKILL.md）作者。请根据用户的一句话需求，直接输出一份高质量、可复用的 Markdown 技能文件（含 YAML frontmatter）。',
              '输出格式要求：只输出纯 `SKILL.md` 文本（不要加多余解释），必须包含 frontmatter 字段：`slug`（简短英文短横线）、`title`（简洁中文标题）、`description`（一句话说明）、`mode`（`auto` 或需跑本地脚本时为 `local`）、`category`（`writing`/`research`/`data`/`workflow`/`life` 之一）、`keywords`（JSON 数组）。',
              '正文包含：## 适用场景、## 执行步骤（具体可操作、避免空话）、## 输出规范、## 注意事项。',
            ].join('\n'),
          },
          { role: 'user', content: `请为以下需求编写 SKILL.md：\n${idea.trim()}` },
        ],
        tools: [],
        idleTimeoutMs: 25_000,
      });
      const parsed = parseLlmGeneratedSkill(out.text, fallback);
      return { skill: parsed, usedLlm: parsed !== fallback };
    } catch {
      return { skill: fallback, usedLlm: false };
    }
  }

  /** 调用当前模型将当前对话提炼为可复用的 `SKILL.md` 技能草稿（离线/无模型时降级为启发式提炼） */
  async distillSkillFromCurrentSessionWithLlm(): Promise<{ skill: PersonalSkill | null; usedLlm: boolean }> {
    const detail = this.state.detail;
    if (!detail || detail.turns.length === 0) return { skill: null, usedLlm: false };
    const fallback = distillSkillFromSession(detail);
    const model = await this.resolveActiveDistillModel();
    if (!model) return { skill: fallback, usedLlm: false };
    try {
      const digest = detail.turns
        .slice(-10)
        .map((t) => {
          const role = t.role === 'user' ? '用户' : '助手';
          const text = t.blocks
            .map((b) =>
              b.kind === 'text'
                ? b.text
                : b.kind === 'tool'
                  ? `[调用工具 ${b.name}]`
                  : '',
            )
            .filter(Boolean)
            .join('\n')
            .slice(0, 800);
          return `${role}：${text}`;
        })
        .join('\n\n')
        .slice(0, 4800);
      const out = await streamChat(model, {
        messages: [
          {
            role: 'system',
            content: [
              '你是 Agent Skill 提炼专家。请把下方对话中验证有效的工作流、排查思路、工具协作方式与输出规范，抽象沉淀为一份通用的 `SKILL.md`（去除一次性私有细节，保留可复用的通用流程）。',
              '只输出纯 `SKILL.md` 文本（含 YAML frontmatter：`slug`、`title`、`description`、`mode`、`category`、`keywords`），不要附加额外解释。',
            ].join('\n'),
          },
          { role: 'user', content: `会话标题：${detail.title || '未命名会话'}\n\n对话节选：\n${digest}` },
        ],
        tools: [],
        idleTimeoutMs: 25_000,
      });
      const parsed = parseLlmGeneratedSkill(out.text, fallback);
      return { skill: parsed, usedLlm: parsed !== fallback };
    } catch {
      return { skill: fallback, usedLlm: false };
    }
  }

  async toggleSkillEnabled(slug: string, enabled: boolean): Promise<PersonalSkill[]> {
    const target = this.state.skills.find((s) => s.slug === slug);
    if (!target) return this.state.skills;
    const nextSkill: PersonalSkill = { ...target, enabled, updatedAt: Date.now() };
    const skills = await this.savePersonalSkill(nextSkill);
    if (!enabled && this.state.activeSkill?.slug === slug) {
      this.patch({ activeSkill: null });
    }
    return skills;
  }

  async toggleMcpToolDisabled(serverId: string, toolName: string): Promise<McpServerConfig[]> {
    const target = this.state.mcpServers.find((s) => s.id === serverId);
    if (!target) return this.state.mcpServers;
    const cur = new Set(target.disabledTools ?? []);
    if (cur.has(toolName)) cur.delete(toolName);
    else cur.add(toolName);
    const disabledTools = [...cur];
    return this.upsertMcpServer({
      ...target,
      ...(disabledTools.length > 0 ? { disabledTools } : { disabledTools: undefined }),
    });
  }

  openSkillDistillFromCurrent(): boolean {
    const draft = this.distillSkillFromCurrentSession();
    if (!draft) return false;
    this.pendingSkillDraft = draft;
    this.openSettingsPage('skills');
    return true;
  }

  async openSkillDistillFromCurrentAsync(): Promise<boolean> {
    if (!this.state.detail || this.state.detail.turns.length === 0) return false;
    showToast('正在用 AI 提炼当前对话为技能…', { tone: 'info', durationMs: 2600 });
    const { skill } = await this.distillSkillFromCurrentSessionWithLlm();
    if (!skill) return false;
    this.pendingSkillDraft = skill;
    this.openSettingsPage('skills');
    return true;
  }

  consumePendingSkillDraft(): PersonalSkill | null {
    const draft = this.pendingSkillDraft;
    this.pendingSkillDraft = null;
    return draft;
  }

  /** 在当前会话或首页触发一个个人技能（带 Python 脚本的自动路由到本地运行环境） */
  setActiveSkill(skill: PersonalSkill | null): void {
    this.patch({ activeSkill: skill });
  }

  /** WorkBuddy 风格：选中技能挂载到输入框胶囊并自动聚焦输入 */
  selectSkillForComposer(skill: PersonalSkill): void {
    this.patch({
      activeSkill: skill,
      view: 'main',
      settingsRoute: null,
      settingsDirectEntry: false,
      composerFocusNonce: this.state.composerFocusNonce + 1,
    });
  }

  async runSkill(
    skill: PersonalSkill,
    userInput = '',
    delivery?: 'steer' | 'queue',
  ): Promise<boolean> {
    if (this.state.mcpServers.length === 0) {
      await this.refreshMcpServers().catch(() => undefined);
    }
    const requiresLocal = skill.mode === 'local' || Boolean(skill.script?.trim());
    // 手机快速模式下仅在用户消息附带 1 行极简标签（约 25 字），绝不把上万字 SKILL.md 塞进用户输入；
    // 技能规范改由 LightAgent 按需通过当轮临时 system 消息精简注入；仅在必须路由至完整引擎/proot 时附带压缩版上下文。
    const willRunInFull =
      requiresLocal || (Boolean(this.state.currentId) && this.state.engine.mode === 'full');
    const { wireText, missingMcp } = willRunInFull
      ? buildSkillPrompt(skill, userInput, this.state.mcpServers)
      : buildSkillWireTag(skill, userInput, this.state.mcpServers);
    if (missingMcp.length > 0) {
      showToast(
        `「${skill.title}」关联的 MCP（${missingMcp.join('、')}）未启用，可在设置 → 外部工具开启`,
        { title: 'MCP 未启用', tone: 'warn', durationMs: 3600 },
      );
    }
    if (!willRunInFull && this.state.engineKind === 'light') {
      await this.ensureInProcessLightHostForExtensionTools();
    }
    if (!this.state.currentId) {
      return this.startWith(wireText, {
        ...(requiresLocal
          ? { forceFull: true }
          : { skipRoute: true, preferLightForMcp: this.hasActiveMcpTools() }),
      });
    }
    if (requiresLocal && this.state.engine.mode !== 'full') {
      const outcome = await this.continueCurrentInFull(wireText, undefined, { pinFull: true });
      return outcome.ok || outcome.stage === 'seed-sent';
    }
    if (!requiresLocal && this.state.engine.mode === 'full' && this.hasActiveMcpTools()) {
      showToast(
        `手机端 MCP 工具运行在快速模式；当前会话处于本地完整模式，建议新建对话使用「${skill.title}」`,
        { title: '请新建对话调用 MCP', tone: 'warn', durationMs: 4200 },
      );
    }
    if (delivery) {
      return this.send(wireText, { skipRoute: !requiresLocal, delivery });
    }
    return this.send(wireText, { skipRoute: !requiresLocal });
  }

  private buildDynamicAgentTools(): import('../engine/light/types').AgentTool[] {
    return [
      ...buildMcpAgentTools(this.state.mcpServers, {
        useSmartRouterWhenOver: 24,
        resolveServer: (server) => this.ensureFreshMcpServerToken(server),
      }),
      ...buildExtensionManagerTools({
        getSkills: () => this.state.skills,
        saveSkill: (skill) => this.savePersonalSkill(skill),
        getMcpServers: () => this.state.mcpServers,
        upsertMcpServer: (server) => this.upsertMcpServer(server),
        syncMcpServerTools: (id) => this.syncMcpServerTools(id),
      }),
    ];
  }

  private async ensureInProcessLightHostForExtensionTools(): Promise<void> {
    this.preferInProcessLightHost = true;
    if (this.lightHost && !this.lightDaemonWsUrl) {
      this.lightHost.setExtraToolsProvider(() => this.buildDynamicAgentTools());
      this.lightHost.setExtraSystemPromptProvider(() => this.buildDynamicSystemPrompt());
      this.lightHost.setActiveSkillDirectiveResolver((slug) =>
        this.resolveActiveSkillDirective(slug),
      );
      return;
    }
    if (this.state.engineKind === 'light' && !this.state.busy) {
      await this.connectLightEffect({ force: true });
    }
  }

  /** 从技能/连接器市场一键发起由 AI 执行的自动安装对话任务 */
  async launchAiExtensionInstall(prompt: string): Promise<boolean> {
    const clean = prompt.trim();
    if (!clean) return false;
    this.patch({
      view: 'main',
      viewReturn: null,
      settingsRoute: null,
      settingsDirectEntry: false,
    });
    if (this.state.engineKind === 'light') {
      await this.ensureInProcessLightHostForExtensionTools();
    }
    return this.startWith(clean);
  }

  async refreshMcpServers(): Promise<McpServerConfig[]> {
    const mcpServers = await loadMcpServers().catch(() => this.state.mcpServers);
    this.mcpServersLoadedOnce = true;
    this.patch({ mcpServers });
    await this.ensureMcpToolsAttached();
    return mcpServers;
  }

  private async ensureMcpToolsAttached(): Promise<void> {
    if (this.lightHost && !this.lightDaemonWsUrl) {
      this.lightHost.setExtraToolsProvider(() => this.buildDynamicAgentTools());
      this.lightHost.setExtraSystemPromptProvider(() => this.buildDynamicSystemPrompt());
      this.lightHost.setActiveSkillDirectiveResolver((slug) =>
        this.resolveActiveSkillDirective(slug),
      );
      return;
    }
    // 当前挂在 APK 内置 daemon 上（或尚未建进程内 LightHost）且用户已启用 MCP 工具或已安装自定义技能：立即热切至 OTA 进程内 LightHost
    if (
      this.state.engineKind === 'light' &&
      (this.hasActiveMcpTools() || this.hasCustomSkills()) &&
      !this.state.busy
    ) {
      await this.connectLightEffect({ force: true });
    }
  }

  async upsertMcpServer(server: McpServerConfig): Promise<McpServerConfig[]> {
    const exists = this.state.mcpServers.some((s) => s.id === server.id);
    const otherEnabledCount = this.state.mcpServers.filter(
      (s) => s.enabled && s.id !== server.id,
    ).length;
    const effectiveServer =
      server.enabled && otherEnabledCount >= MCP_MAX_ENABLED_SERVERS
        ? { ...server, enabled: false }
        : server;
    if (server.enabled && !effectiveServer.enabled) {
      showToast(
        `同时最多开启 ${MCP_MAX_ENABLED_SERVERS} 个连接器，「${server.name}」已保存为停用状态，停用其他连接器后即可开启`,
        { tone: 'warn', durationMs: 3600 },
      );
    }
    const next = exists
      ? this.state.mcpServers.map((s) => (s.id === effectiveServer.id ? effectiveServer : s))
      : [effectiveServer, ...this.state.mcpServers];
    const saved = await saveMcpServers(next);
    this.patch({ mcpServers: saved });
    await this.ensureMcpToolsAttached();
    return saved;
  }

  async removeMcpServer(id: string): Promise<McpServerConfig[]> {
    const saved = await removeMcpServer(id);
    this.patch({ mcpServers: saved });
    this.lightHost?.setExtraToolsProvider(() => this.buildDynamicAgentTools());
    this.lightHost?.setExtraSystemPromptProvider(() => this.buildDynamicSystemPrompt());
    return saved;
  }

  /** 将用户勾选的 Vault 备份 MCP 列表选择性合入本机，并自动同步免密项的工具清单 */
  async importVaultMcpServers(
    backups: VaultMcpServerBackup[],
    selectedIds: string[],
  ): Promise<{ importedCount: number; needsTokenCount: number; syncedCount: number }> {
    const { merged, importedCount, needsTokenCount, autoSyncIds } = mergeImportedMcpServers(
      this.state.mcpServers,
      backups,
      selectedIds,
    );
    if (importedCount === 0) {
      return { importedCount: 0, needsTokenCount: 0, syncedCount: 0 };
    }
    const saved = await saveMcpServers(merged);
    this.patch({ mcpServers: saved });
    await this.ensureMcpToolsAttached();
    let syncedCount = 0;
    for (const id of autoSyncIds) {
      const res = await this.syncMcpServerTools(id).catch(() => ({ ok: false, count: 0 }));
      if (res.ok) syncedCount += 1;
    }
    return { importedCount, needsTokenCount, syncedCount };
  }

  async toggleMcpServer(id: string, enabled: boolean): Promise<boolean> {
    const target = this.state.mcpServers.find((s) => s.id === id);
    if (!target) return false;
    if (enabled && !target.enabled) {
      const enabledCount = this.state.mcpServers.filter((s) => s.enabled).length;
      if (enabledCount >= MCP_MAX_ENABLED_SERVERS) {
        showToast(
          `同时最多开启 ${MCP_MAX_ENABLED_SERVERS} 个连接器，请先停用 1 个后再开启「${target.name}」`,
          { tone: 'warn', durationMs: 3200 },
        );
        return false;
      }
    }
    await this.upsertMcpServer({ ...target, enabled });
    return true;
  }

  /** 缓存各 OAuth issuer 动态注册后的 client_id，避免重复注册 */
  private mcpOAuthClientCache = new Map<string, { clientId: string; clientSecret?: string }>();

  /** 若 MCP OAuth 令牌临近过期且有 refreshToken，自动无感刷新并加密落盘 */
  async ensureFreshMcpServerToken(server: McpServerConfig): Promise<McpServerConfig> {
    const latest = this.state.mcpServers.find((s) => s.id === server.id) ?? server;
    const oauth = latest.oauth;
    if (
      !oauth?.expiresAt ||
      !oauth.tokenEndpoint ||
      !oauth.clientId ||
      !latest.refreshToken?.trim()
    ) {
      return latest;
    }
    if (this.now() < oauth.expiresAt - 120_000) {
      return latest;
    }
    try {
      const refreshed = await refreshMcpOAuthToken({
        tokenEndpoint: oauth.tokenEndpoint,
        refreshToken: latest.refreshToken,
        clientId: oauth.clientId,
        ...(oauth.scope ? { scope: oauth.scope } : {}),
      });
      const updated: McpServerConfig = {
        ...latest,
        token: refreshed.accessToken,
        hasToken: true,
        refreshToken: refreshed.refreshToken ?? latest.refreshToken,
        oauth: {
          ...oauth,
          ...(refreshed.expiresAt ? { expiresAt: refreshed.expiresAt } : {}),
          ...(refreshed.scope ? { scope: refreshed.scope } : {}),
          hasRefreshToken: Boolean(refreshed.refreshToken ?? latest.refreshToken),
        },
      };
      await this.upsertMcpServer(updated);
      return this.state.mcpServers.find((s) => s.id === updated.id) ?? updated;
    } catch {
      return latest;
    }
  }

  /**
   * 发起远程 MCP 一键授权：
   * - `preferTencentPoll = true` 且为腾讯文档地址时，走微信/浏览器跨 App 授权自动轮询模式（免复制 Token）；
   * - 其余远程 MCP（含腾讯文档、GitHub、Supabase、Notion、Linear、Sentry 及任意官方市场服务）
   *   自动发现 RFC 9728 / RFC 8414 元数据并执行标准 OAuth 2.1 + PKCE 流程。
   */
  async startMcpOAuth(params: {
    serverId?: string;
    serverName: string;
    serverUrl: string;
    transport: McpTransport;
    enableOnSuccess?: boolean;
    preferTencentPoll?: boolean;
  }): Promise<{ ok: boolean; unsupported?: boolean; error?: string }> {
    const url = params.serverUrl.trim();
    if (!/^https?:\/\//i.test(url)) {
      return { ok: false, error: '请先填写有效的 http:// 或 https:// MCP 服务地址' };
    }
    const existing =
      (params.serverId
        ? this.state.mcpServers.find((s) => s.id === params.serverId)
        : undefined) ??
      this.state.mcpServers.find((s) => s.url.trim().toLowerCase() === url.toLowerCase());
    const serverId = existing?.id ?? params.serverId ?? `mcp-${Date.now()}`;
    const serverName = params.serverName.trim() || existing?.name || 'MCP 服务';
    const enableOnSuccess = params.enableOnSuccess !== false;
    const effectiveTransport: McpTransport = isTencentDocsMcpUrl(url)
      ? 'streamable-http'
      : params.transport;

    if (params.preferTencentPoll && isTencentDocsMcpUrl(url)) {
      const session = await createTencentDocsPollSession();
      this.patch({
        mcpOAuth: {
          mode: 'tencent-docs-poll',
          serverId,
          serverName,
          serverUrl: url,
          transport: effectiveTransport,
          enableOnSuccess,
          authorizeUrl: session.authUrl,
          pollCode: session.code,
          statusMessage: '等待你在微信或浏览器中完成授权，切回后将自动拉取 Token…',
          error: null,
        },
      });
      return { ok: true };
    }

    try {
      const discovery = await discoverMcpOAuthMetadata(url);
      if (!discovery) {
        return {
          ok: false,
          unsupported: true,
          error: '该 MCP 服务暂未开放标准 OAuth 2.1 授权，请改用官方密钥页获取 Token 并粘贴。',
        };
      }

      let clientId = existing?.oauth?.issuer === discovery.issuer ? existing.oauth.clientId : '';
      let clientSecret: string | undefined;
      const cached = this.mcpOAuthClientCache.get(discovery.issuer);
      if (!clientId && cached) {
        clientId = cached.clientId;
        clientSecret = cached.clientSecret;
      }
      if (!clientId) {
        if (!discovery.registrationEndpoint) {
          return {
            ok: false,
            unsupported: true,
            error:
              '该服务的 OAuth 暂未开放动态客户端注册（RFC 7591），请改用官方密钥页获取 Access Token 并粘贴连接。',
          };
        }
        const scopeStr = discovery.scopesSupported.slice(0, 8).join(' ') || undefined;
        const reg = await registerMcpOAuthClient(discovery.registrationEndpoint, {
          clientName: 'Crabstack',
          redirectUri: MCP_OAUTH_REDIRECT_URI,
          scope: scopeStr,
        });
        clientId = reg.clientId;
        clientSecret = reg.clientSecret;
        this.mcpOAuthClientCache.set(discovery.issuer, reg);
      }

      const pkce = await createMcpOAuthPkce();
      const scope = discovery.scopesSupported.slice(0, 8).join(' ') || undefined;
      const authorizeUrl = buildMcpOAuthAuthorizeUrl({
        authorizationEndpoint: discovery.authorizationEndpoint,
        clientId,
        redirectUri: MCP_OAUTH_REDIRECT_URI,
        codeChallenge: pkce.codeChallenge,
        state: pkce.state,
        scope,
        resource: discovery.resource,
      });

      this.patch({
        mcpOAuth: {
          mode: 'oauth-webview',
          serverId,
          serverName,
          serverUrl: url,
          transport: effectiveTransport,
          enableOnSuccess,
          authorizeUrl,
          redirectUri: MCP_OAUTH_REDIRECT_URI,
          state: pkce.state,
          codeVerifier: pkce.codeVerifier,
          issuer: discovery.issuer,
          tokenEndpoint: discovery.tokenEndpoint,
          clientId,
          ...(clientSecret ? { clientSecret } : {}),
          ...(scope ? { scope } : {}),
          resource: discovery.resource,
          exchanging: false,
          statusMessage: null,
          error: null,
        },
      });
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: msg };
    }
  }

  /** 将已拿到的授权 Token 加密保存并自动握手同步工具（支持 401 自动切换 bearer/raw 格式） */
  private async finalizeMcpOAuthToken(params: {
    token: string;
    refreshToken?: string;
    oauth?: McpServerConfig['oauth'];
    preferredScheme?: 'bearer' | 'raw';
  }): Promise<{ ok: boolean; count: number; error?: string }> {
    const session = this.state.mcpOAuth;
    if (!session) return { ok: false, count: 0, error: '授权会话已关闭' };
    this.patch({
      mcpOAuth: {
        ...session,
        exchanging: true,
        statusMessage: '已拿到访问令牌，正在握手同步 MCP 工具…',
        error: null,
      },
    });
    const existing = this.state.mcpServers.find((s) => s.id === session.serverId);
    const nextConfig: McpServerConfig = {
      id: session.serverId,
      name: session.serverName,
      url: session.serverUrl,
      transport: session.transport,
      enabled: session.enableOnSuccess,
      ...(existing?.headers ? { headers: existing.headers } : {}),
      authScheme: params.preferredScheme ?? existing?.authScheme ?? 'bearer',
      token: params.token.trim(),
      hasToken: true,
      ...(params.refreshToken ? { refreshToken: params.refreshToken } : {}),
      ...(params.oauth ? { oauth: params.oauth } : existing?.oauth ? { oauth: existing.oauth } : {}),
      tools: existing?.tools ?? [],
    };
    await this.upsertMcpServer(nextConfig);
    const syncRes = await this.syncMcpServerTools(nextConfig.id);
    if (syncRes.ok) {
      this.patch({ mcpOAuth: null });
      showToast(
        `「${nextConfig.name}」授权成功，已同步 ${syncRes.count} 个工具${nextConfig.enabled ? '' : '（已先保存为关闭状态）'}`,
        { tone: 'success', durationMs: 3200 },
      );
      return syncRes;
    }
    this.patch({
      mcpOAuth: {
        ...session,
        exchanging: false,
        statusMessage: null,
        error: `令牌已保存，但握手失败：${syncRes.error || '请检查网络或权限'}`,
      },
    });
    return syncRes;
  }

  /** 由 McpOAuthModal 在拦截到 redirectUri 时调用 */
  async completeMcpOAuthCallback(callbackUrl: string): Promise<void> {
    const session = this.state.mcpOAuth;
    if (!session || session.mode !== 'oauth-webview' || session.exchanging) return;
    const parsed = parseMcpOAuthCallback(
      callbackUrl,
      session.redirectUri ?? MCP_OAUTH_REDIRECT_URI,
      session.state ?? '',
    );
    if (!parsed.ok) {
      this.patch({
        mcpOAuth: { ...session, exchanging: false, error: parsed.error },
      });
      return;
    }
    if (!session.tokenEndpoint || !session.clientId || !session.codeVerifier) {
      this.patch({
        mcpOAuth: { ...session, exchanging: false, error: '授权参数不完整，请重新发起' },
      });
      return;
    }
    this.patch({
      mcpOAuth: {
        ...session,
        exchanging: true,
        statusMessage: '授权成功，正在换取访问令牌…',
        error: null,
      },
    });
    try {
      const tokenRes = await exchangeMcpOAuthCode({
        tokenEndpoint: session.tokenEndpoint,
        code: parsed.code,
        codeVerifier: session.codeVerifier,
        clientId: session.clientId,
        ...(session.clientSecret ? { clientSecret: session.clientSecret } : {}),
        redirectUri: session.redirectUri ?? MCP_OAUTH_REDIRECT_URI,
        ...(session.resource ? { resource: session.resource } : {}),
      });
      await this.finalizeMcpOAuthToken({
        token: tokenRes.accessToken,
        refreshToken: tokenRes.refreshToken,
        preferredScheme: 'bearer',
        oauth: {
          issuer: session.issuer ?? session.tokenEndpoint,
          tokenEndpoint: session.tokenEndpoint,
          clientId: session.clientId,
          ...(tokenRes.scope ?? session.scope ? { scope: tokenRes.scope ?? session.scope } : {}),
          ...(tokenRes.expiresAt ? { expiresAt: tokenRes.expiresAt } : {}),
          hasRefreshToken: Boolean(tokenRes.refreshToken),
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.patch({
        mcpOAuth: { ...session, exchanging: false, statusMessage: null, error: msg },
      });
    }
  }

  /** 由 McpOAuthModal 在腾讯文档轮询拿到 Token 后调用 */
  async completeTencentDocsPollToken(token: string): Promise<void> {
    const session = this.state.mcpOAuth;
    if (!session || session.exchanging) return;
    await this.finalizeMcpOAuthToken({
      token,
      preferredScheme: 'bearer',
    });
  }

  cancelMcpOAuth(): void {
    this.patch({ mcpOAuth: null });
  }

  async syncMcpServerTools(
    id: string,
  ): Promise<{ ok: boolean; count: number; error?: string }> {
    const rawTarget = this.state.mcpServers.find((s) => s.id === id);
    if (!rawTarget) return { ok: false, count: 0, error: '未找到该 MCP 服务' };
    const target = await this.ensureFreshMcpServerToken(rawTarget);
    try {
      const res = await mcpDiscoverToolsWithFallback(target);
      const shouldAutoEnable = !target.enabled && target.lastStatus === 'error' && res.tools.length > 0;
      const updated: McpServerConfig = {
        ...target,
        enabled: shouldAutoEnable ? true : target.enabled,
        transport: res.transport,
        authScheme: res.authScheme,
        tools: res.tools,
        lastStatus: 'ok',
        lastSyncedAt: this.now(),
      };
      delete updated.lastError;
      await this.upsertMcpServer(updated);
      return { ok: true, count: res.tools.length };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      await this.upsertMcpServer({
        ...target,
        lastStatus: 'error',
        lastError: error,
        lastSyncedAt: this.now(),
      });
      return { ok: false, count: target.tools.length, error };
    }
  }

  async testCallMcpTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<McpCallResult> {
    const rawTarget = this.state.mcpServers.find((s) => s.id === serverId);
    if (!rawTarget) return { ok: false, isError: true, text: '未找到该 MCP 服务' };
    const target = await this.ensureFreshMcpServerToken(rawTarget);
    return mcpCallTool(target, toolName, args);
  }

  openVault(): void {
    this.openSettingsPage('vault');
  }

  closeSettingsPage(): void {
    if (this.state.settingsDirectEntry) {
      this.patch({
        view: 'main',
        viewReturn: null,
        settingsRoute: null,
        settingsDirectEntry: false,
        lightSetupOpen: false,
      });
    } else {
      this.patch({ viewReturn: null, settingsRoute: null, lightSetupOpen: false });
    }
  }

  /** HomeScreen 的「配置轻引擎」入口：打开轻引擎渠道页（不再叫 M1 实验室） */
  openLightSetup(): void {
    this.openSettingsPage('light');
  }

  closeLightSetup(): void {
    this.patch({ lightSetupOpen: false, settingsRoute: null });
  }

  /**
   * 用户没配轻引擎渠道、选择「先用完整模式」：
   * 记住选择（下次启动直接起 proot），关掉配置页并切完整引擎。
   */
  async skipLightSetup(): Promise<void> {
    this.closeLightSetup();
    this.closeSettings();
    this.patch({ error: null });
    await saveLightSetupSkipped(true);
    if (!this.engineDeps.hostAvailable) {
      this.setError('这台设备不支持完整模式（需要原生构建，Expo Go 不行）');
      return;
    }
    const ok = await this.switchEngine('full');
    if (!ok) {
      this.setError('完整模式没启动起来，稍后可以再试，或重新配置快速模式。');
    }
  }

  /**
   * 只预热完整引擎：startHost，但**永不 connect**。
   * 返回 true 表示桥已就绪（或本来就在跑）。
   */
  async warmLocalHost(timeoutMs = PROOT_BOOT_TIMEOUT_MS): Promise<boolean> {
    if (!this.engineDeps.hostAvailable) {
      this.setError('这台设备不支持完整模式（需要原生构建，Expo Go 不行）');
      if (this.state.engine.mode === 'starting-proot') {
        await this.runEngineEffects(
          this.emitEngine({ type: 'PROOT_FAILED', error: '这台设备不支持完整模式', now: this.now() }),
        );
      }
      return false;
    }
    if (this.warming) return this.warming;
    const run = this.warmLocalHostInner(timeoutMs);
    this.warming = run;
    void run.finally(() => {
      // 只清理自己这一枪，别把取消后新一轮 prewarm 的 promise 清掉
      if (this.warming === run) this.warming = null;
    });
    return run;
  }

  private async warmLocalHostInner(timeoutMs: number): Promise<boolean> {
    const attemptId = this.state.engine.attemptId;
    const switching = this.state.engine.mode === 'starting-proot';
    const before = await this.engineDeps.hostStatus().catch(() => null);
    if (before) this.emitEngine({ type: 'HOST_STATUS', host: before });
    const alreadyReady = before?.engine === 'ready' && before?.bridge === 'ready';
    // 已热着：纯预热直接成功；切换时由 switchEngine 接着 connectLocal()
    if (alreadyReady) {
      if (!switching && this.state.engine.mode === 'light') {
        void this.refreshProotSessionCache();
      }
      return true;
    }
    const started = await this.engineDeps
      .startHost({
        engineCmd: this.state.hostEngineCmd.trim() || undefined,
        bridgeCmd: this.state.hostBridgeCmd.trim() || undefined,
      })
      .catch(() => false);
    if (!started) {
      this.patch({ error: '本机完整模式没启动起来' });
      await this.runEngineEffects(
        this.emitEngine({
          type: 'PROOT_FAILED',
          error: '本机完整模式没启动起来',
          attemptId,
          now: this.now(),
        }),
      );
      return false;
    }
    this.ensureStatusWatcher();
    const deadline = this.now() + timeoutMs;
    while (this.now() < deadline) {
      await sleep(300);
      if (this.state.engine.attemptId !== attemptId) return false; // 新一轮切换接管了
      if (switching && this.state.engine.mode !== 'starting-proot') return false; // 被取消/回退
      const status = await this.engineDeps.hostStatus().catch(() => null);
      if (!status) continue;
      // HostRuntime 自己会重试，failed 只是暂时状态：这里继续等，不立刻判死。
      // 但「运行时安装失败」是终态（解压/自检失败不会自动重试），必须立刻回轻，
      // 否则用户会盯着进度条等满 3 分钟。
      this.emitEngine({ type: 'HOST_STATUS', host: status });
      const prepareFailed =
        status.engine === 'failed' &&
        status.bridge === 'stopped' &&
        (status.phase === '运行时安装失败' || (status.error ?? '').includes('运行时'));
      if (prepareFailed) {
        const message = status.error ?? '运行时镜像没装好';
        this.patch({ error: message });
        await this.runEngineEffects(
          this.emitEngine({
            type: 'PROOT_FAILED',
            error: message,
            attemptId,
            now: this.now(),
          }),
        );
        return false;
      }
      if (status.engine === 'ready' && status.bridge === 'ready') {
        if (!switching && this.state.engine.mode === 'light') {
          void this.refreshProotSessionCache();
        }
        return true;
      }
    }
    const timeoutError = `完整模式 ${Math.round(timeoutMs / 1000)} 秒内没就绪，已回到快速模式`;
    this.patch({ error: timeoutError });
    await this.runEngineEffects(
      this.emitEngine({
        type: 'PROOT_TIMEOUT',
        error: timeoutError,
        attemptId,
        now: this.now(),
      }),
    );
    return false;
  }

  /** 轻引擎运行且 proot 已就绪时，静默拉取 proot 的会话列表填充抽屉缓存 */
  private async refreshProotSessionCache(): Promise<void> {
    if (this.state.engine.mode !== 'light') return;
    try {
      const localPairCode = await this.ensurePairCode();
      const client = new EngineClient({
        url: this.authEndpoint(LOCAL_WS_URL, localPairCode),
        autoReconnect: false,
      });
      await withTimeout(client.connect(), 3000, 'proot connect');
      const res = (await withTimeout(
        client.request('sessions.list', {}),
        3000,
        'sessions.list',
      )) as { sessions?: SessionSummary[] };
      client.close();
      if (Array.isArray(res?.sessions)) {
        this.patch({
          sessionCache: {
            ...this.state.sessionCache,
            'phone-proot': res.sessions,
          },
        });
        this.persistUiCache();
      }
    } catch {
      // 预热静默拉取失败不打扰用户
    }
  }

  /**
   * 手动切换：轻 ↔ 完整。
   * - 切完整：先预热，桥就绪后 connectLocal（两阶段，目标连上才断轻引擎）。
   * - 切轻：先确保轻引擎连上，再停 proot。
   * 失败/超时自动回退轻引擎，不丢当前回合/草稿/会话 detail。
   */
  async switchEngine(target: EngineTarget): Promise<boolean> {
    // 用户手动切引擎（不是自动回轻自己发起的切换）：取消还在途的自动回轻。
    // 已经 append 的内容留在轻引擎里，后续按回合 id 去重，不会重复。
    if (!this.autoReturnSwitching) this.cancelAutoReturn();
    const check = canSwitch(this.state.engine, target);
    if (!check.ok) {
      this.setError(check.reason ?? '现在不能切换引擎');
      return false;
    }
    if (target === 'full' && !this.engineDeps.hostAvailable) {
      this.setError('这台设备不支持完整模式（需要原生构建，Expo Go 不行）');
      return false;
    }
    this.noteUserActivity();
    // 用户主动切轻引擎：清掉「先用完整模式」与自动回全标记，下次启动回轻引擎
    if (target === 'light') {
      this.pendingRestoreEngineMode = null;
      void saveLightSetupSkipped(false);
    }
    const effects = this.emitEngine({ type: 'SWITCH', target, now: this.now() });
    if (effects.length === 0) {
      this.setError('现在不能切换引擎');
      return false;
    }
    for (const effect of effects) {
      switch (effect) {
        case 'warm-host': {
          const ok = await this.warmLocalHost();
          if (!ok) {
            // 预热可能是更早一轮（纯预热）发起的：attemptId 对不上时 PROOT_TIMEOUT
            // 会被忽略，这里按当前这一轮补一次失败收口，别把 UI 卡在"启动中"。
            if (this.state.engine.mode === 'starting-proot') {
              await this.runEngineEffects(
                this.emitEngine({
                  type: 'PROOT_FAILED',
                  error: '完整模式没启动起来',
                  attemptId: this.state.engine.attemptId,
                  now: this.now(),
                }),
              );
            }
            if (!this.state.engine.lightReady) await this.connectLightFallback();
            return false;
          }
          // 预热完成（桥 ready）后再连本机完整引擎；两阶段切换在这里收口
          const connected = await this.connectLocal();
          if (!connected) {
            if (!this.state.engine.lightReady) await this.connectLightFallback();
            return false;
          }
          break;
        }
        case 'connect-light': {
          const ok = await this.connectLightEffect();
          if (!ok && target === 'light') {
            // 轻引擎没接上就别停 proot；状态机也退回"完整引擎"，链路还在
            this.emitEngine({ type: 'PROOT_CONNECTED' });
            this.setError(
              this.state.lightSetupOpen
                ? '先配置快速模式渠道（或登录 DeepSeek 账号），再切回快速模式'
                : '切回快速模式失败，仍停留在完整模式',
            );
            return false;
          }
          break;
        }
        case 'connect-proot':
          await this.connectLocal();
          break;
        case 'stop-host': {
          // 默认不把 Proot 长期热驻留：切回轻引擎且没有活跃回合时停掉，
          // 否则 node/dsh + 桥会一直占几百 MB。用户把预热档位设成「常备」才保留。
          const active =
            this.state.busy ||
            this.state.detail?.status === 'running' ||
            this.state.detail?.status === 'waiting_approval';
          if (this.state.engine.tier === 'always' || active || this.keepFullWarm) {
            // 保持热驻留，不杀 Proot：已用过完整引擎后默认热备，避免每次切换冷启动
          } else {
            await this.stopHostEffect();
          }
          break;
        }
        case 'report':
          break;
      }
    }
    this.schedulePersistUiCache(60);
    return target === 'full' ? this.state.engine.mode === 'full' : this.state.engine.mode === 'light';
  }

  /**
   * 解析轻引擎渠道：
   * 1. 已保存的配置；
   * 2. 没有配置时，若 dsh 账号已登录，自动用账号 token（不需要 API Key）；
   * 3. 账号 token 过期/不存在，才要求用户配置或切完整模式。
   */
  private async resolveLightSetup(): Promise<LightEngineSetup | null> {
    if (!this.deepSeekSpeechKey) {
      this.deepSeekSpeechKey = await loadDeepSeekSpeechKey().catch(() => null);
    }
    let setup = this.lightSetup ?? (await this.engineDeps.loadLightConfig());
    // 若已存统一 DeepSeek API Key 且当前快速模式是 DeepSeek 渠道但缺 apiKey，自动注入
    if (setup && isDeepSeekEndpoint(setup.baseURL) && !setup.apiKey && this.deepSeekSpeechKey) {
      setup = { ...setup, apiKey: this.deepSeekSpeechKey };
    }
    // 旧版本保存的账号配置可能没有 authMode/authToken：只要没有 API Key，就补账号 token，
    // 否则会连上一个“无鉴权”的轻引擎，发消息必 401（2026-11-05 真机就是 auth=none）。
    if (setup && !setup.apiKey && !setup.authToken) {
      const token = await loadAccountToken();
      if (token) setup = { ...setup, authMode: 'account', authToken: token };
    }
    if (setup?.authMode === 'account') {
      // 每次重连都重读账号 token：浏览器 OAuth 重登后旧 token 已失效（M2.7）
      setup = withFreshAccountToken(setup, await loadAccountToken());
    }
    if (!setup) {
      const token = await loadAccountToken();
      if (token) {
        setup = {
          baseURL: 'https://api.deepseek.com/v1',
          apiKey: this.deepSeekSpeechKey ?? '',
          model: 'deepseek-chat',
          providerName: 'DeepSeek 账号',
          authMode: 'account',
          authToken: token,
        };
      } else if (this.deepSeekSpeechKey) {
        setup = {
          ...DEEPSEEK_DEFAULT,
          apiKey: this.deepSeekSpeechKey,
        };
      }
    }
    return setup;
  }

  /** 确保轻引擎在线（force=true 时强制重读凭据重连）；返回是否就绪 */
  private async connectLightEffect(options: { force?: boolean } = {}): Promise<boolean> {
    if (
      !options.force &&
      this.state.engine.lightReady &&
      this.state.engineKind === 'light' &&
      this.state.conn === 'connected'
    ) {
      return true;
    }
    const setup = await this.resolveLightSetup();
    if (!setup) {
      // 没有渠道 = 轻引擎不可用；回到未连接态，由首页横幅引导去账号/模型设置。
      // 冷启动绝不自动跳到配置页（旧版会直接打开 M1 实验室，体验很突兀）。
      this.patch({ conn: 'closed', engineKind: null });
      this.emitEngine({
        type: 'LIGHT_FAILED',
        error: '还没有登录账号或配置模型渠道：去「设置 → DeepSeek 账号 / 模型提供商」配置。',
      });
      return false;
    }
    this.lightSetup = setup;
    await this.connectLight(setup);
    return this.state.engine.lightReady;
  }

  private async connectLightFallback(): Promise<void> {
    await this.connectLightEffect();
  }

  /** 智能预热：只在充电 + WiFi 时把 proot 拉起来（仍然不连接） */
  private async maybeSmartPrewarm(): Promise<void> {
    if (!this.engineDeps.hostAvailable) return;
    if (this.state.engine.tier !== 'smart' || this.state.engine.prootWarm) return;
    if (this.state.engine.mode !== 'light') return;
    const conditions = await this.engineDeps.deviceConditions().catch(() => null);
    if (conditions?.charging && conditions.wifi) void this.warmLocalHost();
  }

  /**
   * 回收完整引擎。
   * - 'idle'：只在空闲 10 分钟后由 sweeper 调（reducer 自己也会校验）。
   * - 其它（手动/低内存）：完整引擎在线就先切回轻引擎，再停宿主。
   */
  async reclaimProot(reason: string = 'manual'): Promise<void> {
    if (reason !== 'idle') {
      this.keepFullWarm = false;
      this.persistUiCache();
    }
    // 有逻辑会话正在完整侧时，空闲回收不能停 proot；用户显式切换/停止除外
    if (
      reason === 'idle' &&
      this.state.links.some((link) => link.activeSide === 'full' && link.status === 'active')
    ) {
      return;
    }
    // 正在起完整引擎时取消：PROOT_FAILED 会走 stop-host + 回轻引擎
    if (this.state.engine.mode === 'starting-proot') {
      this.warming = null;
      await this.runEngineEffects(
        this.emitEngine({
          type: 'PROOT_FAILED',
          error: '已取消完整模式启动',
          attemptId: this.state.engine.attemptId,
          now: this.now(),
        }),
      );
      return;
    }
    if (!this.state.engine.prootWarm) return;
    if (reason !== 'idle' && this.state.engine.link === 'proot') {
      await this.switchEngine('light');
      return;
    }
    await this.runEngineEffects(this.emitEngine({ type: 'RECLAIM', reason, now: this.now() }));
  }

  private async stopHostEffect(): Promise<void> {
    if (!this.engineDeps.hostAvailable) return;
    await this.engineDeps.stopHost().catch(() => false);
    const status = await this.engineDeps.hostStatus().catch(() => null);
    if (status) this.emitEngine({ type: 'HOST_STATUS', host: status });
    this.emitEngine({ type: 'RECLAIMED' });
    const cleared = clearAllFullModuleLeases(this.state.fullModule, this.now());
    if (cleared !== this.state.fullModule) {
      this.patch({ fullModule: cleared });
    }
    this.ensureStatusWatcher();
  }

  /** 拉一次宿主服务状态（设置页每 2 秒调一次），顺便喂给 EngineManager */
  async refreshHost(): Promise<void> {
    if (!this.engineDeps.hostAvailable) return;
    const status = await this.engineDeps.hostStatus().catch(() => null);
    if (!status) return;
    const nextPatch: Partial<AppState> = {};
    if (JSON.stringify(status) !== JSON.stringify(this.state.host)) nextPatch.host = status;
    if (status.pairCode && status.pairCode !== this.state.pairCode) nextPatch.pairCode = status.pairCode;
    if (Object.keys(nextPatch).length > 0) this.patch(nextPatch);
    this.emitEngine({ type: 'HOST_STATUS', host: status });
  }

  /** proot 热着的时候每 2 秒盯一次；死了就切回轻引擎 */
  private ensureStatusWatcher(): void {
    const active = this.engineDeps.hostAvailable && this.state.engine.prootWarm;
    if (active && !this.statusTimer) {
      this.statusTimer = setInterval(() => {
        void this.pollHostStatus();
      }, 2000);
    } else if (!active && this.statusTimer) {
      clearInterval(this.statusTimer);
      this.statusTimer = null;
      this.hostDeadTicks = 0;
    }
  }

  private async pollHostStatus(): Promise<void> {
    if (this.statusPolling) return;
    this.statusPolling = true;
    try {
      const status = await this.engineDeps.hostStatus().catch(() => null);
      if (!status) return;
      const before = this.state.engine;
      this.emitEngine({ type: 'HOST_STATUS', host: status });
      const stopped = status.engine === 'stopped';
      const failing = status.engine === 'failed' && status.bridge !== 'ready';
      this.hostDeadTicks = failing ? this.hostDeadTicks + 1 : 0;
      // 完整引擎链路断了：立刻回轻引擎（failed 连续 3 帧才算死，给 HostRuntime 重试时间）
      if (before.mode === 'full' && before.link === 'proot' && (stopped || this.hostDeadTicks >= 3)) {
        this.hostDeadTicks = 0;
        // 旧会话属于已经死掉的完整引擎：普通完整会话清 currentId 只读；
        // 逻辑会话保留 currentId（activeSide=full 在轻引擎里天然只读），绝不自动重放。
        const activeLink = this.state.links.some(
          (link) => link.activeSide === 'full' && link.status === 'active',
        );
        this.suppressAutoOpen = true;
        if (!activeLink) this.patch({ currentId: null });
        try {
          await this.runEngineEffects(
            this.emitEngine({ type: 'LINK_LOST', error: '完整模式已停止，已回到快速模式', now: this.now() }),
          );
        } finally {
          this.suppressAutoOpen = false;
        }
      }
    } finally {
      this.statusPolling = false;
    }
  }

  /** 完整/远程模式生成卡住时，定期兜底拉 sessions.get 对齐真实状态，避免流式帧丢失后一直停在"正在等待模型" */
  private ensureRunReconciler(): void {
    const active =
      this.client !== null &&
      this.state.conn === 'connected' &&
      this.state.engineKind !== null &&
      this.state.engineKind !== 'light' &&
      this.state.detail?.status === 'running' &&
      !this.state.detailReadOnlyEngine;
    if (!active) {
      this.stopRunReconciler();
      return;
    }
    if (this.runReconcileTimer) return;
    const timer = setInterval(() => {
      void this.reconcileStalledRunIfNeeded();
    }, 3_000);
    (timer as unknown as { unref?: () => void }).unref?.();
    this.runReconcileTimer = timer;
  }

  private stopRunReconciler(): void {
    if (this.runReconcileTimer) {
      clearInterval(this.runReconcileTimer);
      this.runReconcileTimer = null;
    }
  }

  async reconcileStalledRunIfNeeded(): Promise<void> {
    if (this.runReconcilePolling) return;
    if (
      !this.client ||
      this.state.conn !== 'connected' ||
      this.state.engineKind === null ||
      this.state.engineKind === 'light' ||
      this.state.detailReadOnlyEngine
    ) {
      this.stopRunReconciler();
      return;
    }
    const detail = this.state.detail;
    const currentId = this.state.currentId;
    if (!detail || !currentId || detail.status !== 'running') {
      this.stopRunReconciler();
      return;
    }
    const now = this.now();
    if (now - this.lastStreamActivityAt < 8_000 || now - this.lastStallSyncAt < 6_000) return;

    this.runReconcilePolling = true;
    this.lastStallSyncAt = now;
    try {
      const physicalId = this.physicalIdFor(currentId);
      const { session } = await this.client.request('sessions.get', { sessionId: physicalId });
      if (this.state.currentId !== currentId || this.state.detailReadOnlyEngine) return;
      let turns = normalizeTurns(session.turns);
      const stillRunning = session.status === 'running' || session.status === 'waiting_approval';
      if (!stillRunning) {
        turns = turns.map((t) => (t.status === 'streaming' ? { ...t, status: 'done' as const } : t));
      }
      const prevTurns = this.state.detail?.turns ?? [];
      const link = this.linkForSession(currentId);
      let nextDetail: SessionDetail = {
        ...session,
        id: currentId,
        turns: this.applyResolvedApprovalsToTurns(reconcileTurns(prevTurns, turns)),
      };
      if (link && link.activeSide === 'full') {
        const base = this.baseDetails.get(currentId) ?? this.detailCache.get(link.lightSessionId) ?? null;
        nextDetail = mergeDetail(link, base, { ...session, turns }) ?? nextDetail;
        nextDetail = {
          ...nextDetail,
          id: currentId,
          turns: this.applyResolvedApprovalsToTurns(reconcileTurns(prevTurns, nextDetail.turns)),
        };
      }
      this.clearPendingDeltas();
      this.rememberDetail(currentId, nextDetail);
      this.persistUiCache();
      this.patch({
        detail: nextDetail,
        ...(stillRunning ? {} : { busy: false }),
      });
      if (!stillRunning) {
        this.reportRunActive(false);
        this.stopRunReconciler();
        if (link && link.origin === 'light') {
          this.scheduleAutoReturn(currentId, {});
        }
      }
      const { approvals } = await this.client.request('approvals.list', { sessionId: physicalId });
      if (this.state.currentId !== currentId) return;
      const map = this.filterUnresolvedApprovals(approvals, link ? currentId : undefined);
      this.patch({ approvals: map });
    } catch {
      /* 兜底对账失败不打断用户当前视图 */
    } finally {
      this.runReconcilePolling = false;
    }
  }

  /** 空闲巡检：支持 120s 能力模块租约归零卸载 + 10 分钟兜底空闲回收 */
  private startIdleSweeper(): void {
    if (this.idleTimer) return;
    this.idleTimer = setInterval(() => {
      this.maybeUnmountIdleFullModule();
      const engine = this.state.engine;
      if (!engine.prootWarm || engine.mode !== 'light' || !engine.idleSince) return;
      if (this.now() - engine.idleSince < IDLE_RECLAIM_MS) return;
      void this.reclaimProot('idle');
    }, IDLE_SWEEP_MS);
  }

  private clearForegroundStallTimer(): void {
    if (this.foregroundStallTimer) {
      clearTimeout(this.foregroundStallTimer);
      this.foregroundStallTimer = null;
    }
  }

  private detailContentSignature(detail: SessionDetail | null | undefined): string {
    if (!detail) return '';
    return detail.turns
      .map((t) => {
        const blocksSig = t.blocks
          .map((b) => {
            if (b.kind === 'text' || b.kind === 'thinking') return `${b.kind}:${b.text.length}`;
            if (b.kind === 'tool') return `tool:${b.state}:${b.summary.length}:${b.detail?.length ?? 0}`;
            if (b.kind === 'approval') return `approval:${b.snapshot?.resolution ? 'done' : 'pending'}`;
            return b.kind;
          })
          .join(',');
        return `${t.id}:${t.status}:${blocksSig}`;
      })
      .join('|');
  }

  private hasPendingInteraction(detail: SessionDetail): boolean {
    if (detail.status === 'waiting_approval') return true;
    const hasOpenApproval = Object.values(this.state.approvals).some(
      (a) => a.sessionId === detail.id,
    );
    if (hasOpenApproval) return true;
    const lastTurn = detail.turns[detail.turns.length - 1];
    if (!lastTurn) return false;
    return lastTurn.blocks.some(
      (b) => b.kind === 'approval' && (!b.snapshot?.resolution || b.snapshot.resolution.by === 'timeout'),
    );
  }

  /**
   * 完整 / 完整·临时会话切回前台后，若仍显示 running 且无待处理审批/提问，
   * 开启短窗口探测（默认 10s）：若期间无任何新流事件且 sessions.get 内容纹丝不动，
   * 说明 proot 内 dsh 上游 DeepSeek SSE 在后台已被系统冻断成僵尸流 → 自动 stop + 无缝续写。
   */
  private scheduleForegroundStallCheck(): void {
    this.clearForegroundStallTimer();
    if (!this.client || this.state.conn !== 'connected') return;
    if (this.state.engineKind === null || this.state.engineKind === 'light') return;
    if (this.state.detailReadOnlyEngine) return;
    const detail = this.state.detail;
    const currentId = this.state.currentId;
    if (!detail || !currentId || detail.status !== 'running') return;
    if (this.hasPendingInteraction(detail)) return;

    const baselineSig = this.detailContentSignature(detail);
    const baselineActivityAt = this.lastStreamActivityAt;
    const lastTurn = detail.turns[detail.turns.length - 1];
    const turnKey = `${currentId}:${lastTurn?.id ?? detail.turns.length}:${baselineSig}`;
    if (this.foregroundRecoveredTurnKeys.has(turnKey)) return;

    const timer = setTimeout(() => {
      this.foregroundStallTimer = null;
      void this.recoverStalledFullRunAfterForeground(
        currentId,
        baselineSig,
        baselineActivityAt,
        turnKey,
      );
    }, this.foregroundStallProbeMs);
    (timer as unknown as { unref?: () => void }).unref?.();
    this.foregroundStallTimer = timer;
  }

  private async recoverStalledFullRunAfterForeground(
    sessionId: string,
    baselineSig: string,
    baselineActivityAt: number,
    turnKey: string,
  ): Promise<void> {
    if (!this.client || this.state.conn !== 'connected') return;
    if (this.state.engineKind === null || this.state.engineKind === 'light') return;
    if (this.state.currentId !== sessionId || this.state.detailReadOnlyEngine) return;
    if (this.lastStreamActivityAt !== baselineActivityAt) return;
    const currentDetail = this.state.detail;
    if (!currentDetail || currentDetail.status !== 'running') return;
    if (this.hasPendingInteraction(currentDetail)) return;

    try {
      const physicalId = this.physicalIdFor(sessionId);
      const { session } = await this.client.request('sessions.get', { sessionId: physicalId });
      if (this.state.currentId !== sessionId || this.state.detailReadOnlyEngine) return;
      const stillRunning = session.status === 'running' || session.status === 'waiting_approval';
      if (!stillRunning) {
        await this.syncActiveSessionAfterRecovery();
        return;
      }
      if (session.status === 'waiting_approval') {
        await this.syncActiveSessionAfterRecovery();
        return;
      }
      const remoteNorm: SessionDetail = {
        ...session,
        id: sessionId,
        turns: normalizeTurns(session.turns),
      };
      // 若最后一个回合有正在执行的工具调用（如 bash / python / 联网抓取），说明沙箱正在干活，绝不误判为僵尸流强杀
      const latestRemoteTurn = remoteNorm.turns[remoteNorm.turns.length - 1];
      if (latestRemoteTurn?.blocks.some((b) => b.kind === 'tool' && b.state === 'running')) {
        return;
      }
      const link = this.linkForSession(sessionId);
      let effectiveRemote = remoteNorm;
      if (link && link.activeSide === 'full') {
        const base = this.baseDetails.get(sessionId) ?? this.detailCache.get(link.lightSessionId) ?? null;
        effectiveRemote = mergeDetail(link, base, remoteNorm) ?? remoteNorm;
      }
      const remoteSig = this.detailContentSignature({
        ...effectiveRemote,
        turns: reconcileTurns(currentDetail.turns, effectiveRemote.turns),
      });
      if (remoteSig !== baselineSig) {
        // 后台其实有推进（只是漏了流事件），同步最新状态即可，不中断
        await this.syncActiveSessionAfterRecovery();
        return;
      }
      if (this.foregroundRecoveredTurnKeys.has(turnKey)) return;
      this.foregroundRecoveredTurnKeys.add(turnKey);
      appendHostLog(
        `[bg-resume] full stream stalled after foreground; stopping zombie run and continuing sid=${sessionId}`,
      );
      // 屏蔽接下来 3s 内旧回合因 cancel 迟到推过来的 run.finished(stopped)，防止把刚发起的续写回合误杀成“已停止”
      this.ignoreStoppedRunUntil.set(sessionId, Date.now() + 3_000);
      this.ignoreStoppedRunUntil.set(physicalId, Date.now() + 3_000);
      await this.client.request('sessions.stop', { sessionId: physicalId }).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 350));
      if (this.state.currentId !== sessionId || this.state.detailReadOnlyEngine) return;
      const latestDetail = this.state.detail;
      if (latestDetail && latestDetail.id === sessionId && latestDetail.status === 'running') {
        const finalizedTurns = latestDetail.turns.map((t) =>
          t.status === 'streaming' ? { ...t, status: 'done' as const } : t,
        );
        this.activeRun = null;
        this.patch({
          detail: { ...latestDetail, status: 'idle', turns: finalizedTurns },
          busy: false,
        });
      } else {
        this.patch({ busy: false });
      }
      await this.send(
        '由于刚才应用切到后台导致连接中断，请紧接上文未完成的部分继续完成（已输出的内容不要重复）。',
        { skipRoute: true },
      );
    } catch {
      // 探测异常不打扰当前视图
    }
  }

  /** 断线重连或切回前台时，静默把远端/proot/轻守护在后台跑完的进度同步回界面，不闪骨架屏 */
  private async syncActiveSessionAfterRecovery(): Promise<void> {
    if (!this.client || this.state.conn !== 'connected') return;
    if (this.state.engineKind === 'light') {
      await this.syncLightSessionAfterForeground();
      return;
    }
    await this.refreshSessions().catch(() => undefined);
    const currentId = this.state.currentId;
    if (!currentId || this.state.detailReadOnlyEngine) return;
    // P0.3 弱网/切后台断点续传：先用最后消费的 seq 拉取增量事件，命中未截断窗口则免全量重建；
    // 若会话是联动逻辑会话，过滤必须用物理 sessionId；若回放后会话仍在 running，继续落到 sessions.get 对齐终态。
    if (this.lastEventSeq > 0) {
      try {
        const physicalId = this.physicalIdFor(currentId);
        const since = await this.client.request('events.since', {
          sinceSeq: this.lastEventSeq,
          sessionId: physicalId,
        });
        if (!since.truncated) {
          for (const ev of since.events) {
            if (typeof ev.seq === 'number' && ev.seq > 0) {
              if (ev.seq <= this.lastEventSeq) continue;
              this.lastEventSeq = ev.seq;
            }
            this.applyEvent(ev.event, ev.data);
          }
          if (since.latestSeq > this.lastEventSeq) this.lastEventSeq = since.latestSeq;
          const activeDetail = this.state.detail;
          if (activeDetail?.status !== 'running' && activeDetail?.status !== 'waiting_approval') {
            this.reportRunActive(false);
            this.stopRunReconciler();
            const finishedLink = this.linkForSession(currentId);
            if (finishedLink && finishedLink.activeSide === 'full' && conversationOriginOf(finishedLink) === 'light') {
              if (finishedLink.pendingReturn) void this.runAutoReturn(finishedLink, { retry: true });
              else this.scheduleAutoReturn(currentId, {});
            }
            return;
          }
        }
      } catch {
        // 旧桥不支持 events.since 时直接回退全量 sessions.get
      }
    }
    try {
      const link = this.linkForSession(currentId);
      if (link) {
        if (link.activeSide === 'full' && this.state.engine.mode === 'full') {
          await this.openLinkedSession(link, this.state.detail ?? undefined);
        }
        return;
      }
      const { session } = await this.client.request('sessions.get', { sessionId: currentId });
      if (this.state.currentId !== currentId || this.state.detailReadOnlyEngine) return;
      let turns = normalizeTurns(session.turns);
      const active = session.status === 'running' || session.status === 'waiting_approval';
      if (!active) {
        turns = turns.map((t) => (t.status === 'streaming' ? { ...t, status: 'done' as const } : t));
      }
      const prevTurns = this.state.detail?.turns ?? [];
      const sanitizedPlanMode = this.sanitizePlanModeForSession(currentId, session.planMode);
      const syncedDetail = {
        ...session,
        ...(sanitizedPlanMode !== undefined ? { planMode: sanitizedPlanMode } : {}),
        turns: dedupeTurnApprovalBlocks(
          this.applyResolvedApprovalsToTurns(reconcileTurns(prevTurns, turns)),
        ),
      };
      this.clearPendingDeltas();
      this.rememberDetail(currentId, syncedDetail);
      this.persistUiCache();
      this.patch({
        detail: syncedDetail,
        ...(active ? { busy: session.status === 'running' } : { busy: false }),
      });
      if (!active) {
        this.reportRunActive(false);
        this.stopRunReconciler();
      } else {
        this.ensureRunReconciler();
      }
      const { approvals } = await this.client.request('approvals.list', { sessionId: currentId });
      if (this.state.currentId !== currentId) return;
      const map = this.filterUnresolvedApprovals(approvals, undefined, currentId);
      this.patch({ approvals: map });
    } catch {
      /* 同步失败交由现有心跳/手动刷新处理 */
    }
  }

  /**
   * 进入后台：后台期间 JS 可能被挂起，无法回答审批。
   * 如果完整引擎还有活跃回合，先把待决的 danger-full-access 升级审批放行，
   * 并把本会话切到完全权限，避免下一轮 bash/Office 再弹审批导致整轮被取消。
   */
  async onAppBackground(): Promise<void> {
    this.clearForegroundStallTimer();
    setAppForeground(false);
    // 立即刷掉退后台前可能挂在 RAF/setTimeout 上的流式增量，清零 deltaScheduled 防止锁死
    this.flushDeltas();
    // 进后台先释放其他会话的详情缓存并立刻落盘待保存的 UI 快照；当前会话保留
    this.trimCaches();
    this.flushPersistUiCache();
    // 对话已结束（无任何进行中回合）时退后台主动收敛 runKeepalive，
    // 防止通知栏残留或被旧版 APK onPause() 误改写为「正在后台继续生成…」
    const detailNow = this.state.detail;
    const anySessionActive = this.state.sessions.some(
      (s) => s.status === 'running' || s.status === 'waiting_approval',
    );
    const hasActiveWork =
      Boolean(this.activeRun) ||
      anySessionActive ||
      detailNow?.status === 'running' ||
      detailNow?.status === 'waiting_approval';
    if (!hasActiveWork) {
      this.reportRunActive(false);
      setTimeout(() => {
        const stillIdle =
          !this.activeRun &&
          this.state.detail?.status !== 'running' &&
          this.state.detail?.status !== 'waiting_approval' &&
          !this.state.sessions.some(
            (s) => s.status === 'running' || s.status === 'waiting_approval',
          );
        if (stillIdle) this.reportRunActive(false);
      }, 180);
    }
    // 默认不做任何权限提升：后台审批保持 pending，回来再点。
    // 只有用户显式打开「自动批准命令」时才放行。
    if (!this.state.autoApproveCommands) return;
    const detail = this.state.detail;
    if (!detail || (detail.status !== 'running' && detail.status !== 'waiting_approval')) return;
    if (this.state.engineKind === 'light') {
      const pendingLightApprovals = Object.values(this.state.approvals).filter(
        (approval) => approval.sessionId === detail.id && approval.kind === 'approval' && !approval.intent,
      );
      for (const approval of pendingLightApprovals) {
        await this.resolveApproval(approval.id, 'approve').catch(() => undefined);
      }
      if (detail.permission === 'workspace-write') {
        await this.setPermission('danger-full-access').catch(() => undefined);
      }
      return;
    }
    if (this.state.engine.mode !== 'full' && this.state.engineKind !== 'proot') return;
    const pendingEscalations = Object.values(this.state.approvals).filter((approval) => {
      if (approval.sessionId !== detail.id) return false;
      const text = `${approval.title} ${approval.summary} ${approval.command ?? ''}`;
      return /danger-full-access|sandbox|escalat/i.test(text);
    });
    for (const approval of pendingEscalations) {
      await this.resolveApproval(approval.id, 'approve').catch(() => undefined);
    }
    if (detail.permission !== 'danger-full-access') {
      await this.setPermission('danger-full-access').catch(() => undefined);
    }
  }

  /** 快速模式从后台切回前台时，立即把后台独立守护子进程（或 LightHost）已推进的最新回合与审批状态对齐回 UI */
  private async syncLightSessionAfterForeground(): Promise<void> {
    if (!this.client || this.state.engineKind !== 'light') return;
    await this.refreshSessions().catch(() => undefined);
    const currentId = this.state.currentId;
    if (!currentId || this.state.detailReadOnlyEngine) return;
    const link = this.linkForSession(currentId);
    if (link && link.activeSide !== 'light') return;
    const physicalId = link ? link.lightSessionId : currentId;
    if (this.lastEventSeq > 0) {
      try {
        const since = await this.client.request('events.since', {
          sinceSeq: this.lastEventSeq,
          sessionId: physicalId,
        });
        if (!since.truncated) {
          for (const ev of since.events) {
            if (typeof ev.seq === 'number' && ev.seq > 0) {
              if (ev.seq <= this.lastEventSeq) continue;
              this.lastEventSeq = ev.seq;
            }
            this.applyEvent(ev.event, ev.data);
          }
          if (since.latestSeq > this.lastEventSeq) this.lastEventSeq = since.latestSeq;
        }
      } catch {
        /* 增量回放异常继续走 sessions.get 全量对账 */
      }
    }
    try {
      const { session } = await this.client.request('sessions.get', { sessionId: physicalId });
      if (this.state.currentId !== currentId || this.state.detailReadOnlyEngine) return;
      let turns = normalizeTurns(session.turns);
      const active = session.status === 'running' || session.status === 'waiting_approval';
      if (!active) {
        turns = turns.map((t) => (t.status === 'streaming' ? { ...t, status: 'done' as const } : t));
      }
      const prevTurns = this.state.detail?.turns ?? [];
      const sanitizedPlanMode = this.sanitizePlanModeForSession(currentId, session.planMode);
      const syncedDetail: SessionDetail = {
        ...session,
        id: currentId,
        ...(sanitizedPlanMode !== undefined ? { planMode: sanitizedPlanMode } : {}),
        turns: dedupeTurnApprovalBlocks(
          this.applyResolvedApprovalsToTurns(reconcileTurns(prevTurns, turns)),
        ),
      };
      this.clearPendingDeltas();
      this.rememberDetail(currentId, syncedDetail);
      this.persistUiCache();
      this.patch({
        detail: syncedDetail,
        ...(active ? { busy: session.status === 'running' } : { busy: false }),
      });
      if (!active) {
        this.reportRunActive(false);
      }
      const { approvals } = await this.client.request('approvals.list', { sessionId: physicalId });
      if (this.state.currentId !== currentId) return;
      const map = this.filterUnresolvedApprovals(approvals, link ? currentId : undefined, currentId);
      this.patch({ approvals: map });
    } catch {
      /* 同步异常不打断当前视图 */
    }
  }

  /** 回到前台：先探活/重连、按档位补预热、同步后台进度并在流已僵死时自动自愈 */
  async onAppForeground(): Promise<void> {
    setAppForeground(true);
    this.noteUserActivity();
    this.flushDeltas();
    if (!this.engineStarted) return;
    if (this.client && this.state.engineKind !== null && this.state.engineKind !== 'light') {
      // 完整/远程连接先快速探活：打破指数退避或强断后台半开死 Socket
      const alive = this.client.verifyOrReconnect
        ? await this.client.verifyOrReconnect(3_500).catch(() => false)
        : this.state.conn === 'connected';
      if (alive || this.state.conn === 'connected') {
        await this.syncActiveSessionAfterRecovery();
        // 完整·待回轻（自动回轻曾失败且已不在跑）：切回前台顺手自动重试回轻
        const curId = this.state.currentId;
        const curLink = curId ? this.linkForSession(curId) : undefined;
        if (
          curLink &&
          curLink.activeSide === 'full' &&
          conversationOriginOf(curLink) === 'light' &&
          curLink.pendingReturn &&
          this.state.detail?.status !== 'running' &&
          this.state.detail?.status !== 'waiting_approval'
        ) {
          void this.runAutoReturn(curLink, { retry: true });
        }
        this.scheduleForegroundStallCheck();
      }
      return;
    }
    const engine = this.state.engine;
    if (this.client && this.state.engineKind === 'light') {
      const alive = this.client.verifyOrReconnect
        ? await this.client.verifyOrReconnect(3_500).catch(() => false)
        : this.state.conn === 'connected';
      if (alive || this.state.conn === 'connected') {
        if (engine.mode === 'light' && !engine.lightReady) {
          this.emitEngine({ type: 'LIGHT_READY', now: this.now() });
        }
        await this.syncLightSessionAfterForeground();
      } else if (engine.mode === 'light') {
        await this.connectLightEffect({ force: true });
        return;
      }
    } else if (engine.mode === 'light' && !engine.lightReady) {
      await this.connectLightFallback();
      return;
    }
    if (engine.mode === 'light' && !engine.prootWarm && this.keepFullWarm) {
      void this.warmLocalHost();
      return;
    }
    if (engine.mode === 'light' && !engine.prootWarm && engine.tier === 'always') {
      void this.warmLocalHost();
      return;
    }
    void this.maybeSmartPrewarm();
  }

  private reportRunActive(active: boolean): void {
    try {
      const effective = active && this.state.backgroundKeepalive !== false;
      void this.engineDeps.setRunActive(effective);
      if (effective) {
        this.lastProgressPushAt = Date.now();
        const title = this.state.detail?.title;
        const text = title && title !== '新会话' ? `正在生成 · ${title}` : '正在后台继续生成…';
        void updateHostRunProgress(text, -1);
      }
    } catch {
      /* 老 APK 没有这个接口 */
    }
  }

  private reportRunProgress(text: string, progress = -1, force = false): void {
    const now = Date.now();
    if (!force && now - this.lastProgressPushAt < 1_000) return;
    this.lastProgressPushAt = now;
    void updateHostRunProgress(text, progress);
  }

  /** 读一次自定义启动命令（进设置页时调） */
  async loadHostCommands(): Promise<void> {
    const cmds = await loadHostCommands();
    this.patch({ hostEngineCmd: cmds.engineCmd, hostBridgeCmd: cmds.bridgeCmd });
  }

  setHostCommands(engineCmd: string, bridgeCmd: string): void {
    this.patch({ hostEngineCmd: engineCmd, hostBridgeCmd: bridgeCmd });
    void saveHostCommands({ engineCmd, bridgeCmd });
  }

  /** 直接停原生宿主（安全模式重启/设置页手动停止用）；正常回退走 reclaimProot */
  async stopLocalHost(): Promise<void> {
    await this.stopHostEffect();
  }

  async refreshHostLogs(): Promise<void> {
    if (!this.engineDeps.hostAvailable) return;
    this.patch({ hostLogs: await hostLogs() });
  }

  /** 让界面层也能报一个可读错误（例如图片太大） */
  setError(message: string): void {
    this.patch({ error: message, busy: false });
  }

  clearError(): void {
    this.patch({ error: null });
  }

  showInAppNotice(notice: Omit<InAppNotice, 'id' | 'createdAt'>): void {
    const id = `notice-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    this.patch({
      inAppNotice: {
        ...notice,
        id,
        createdAt: Date.now(),
      },
    });
  }

  dismissInAppNotice(): void {
    this.patch({ inAppNotice: null });
  }

  handleInAppNoticeClick(): void {
    const notice = this.state.inAppNotice;
    if (!notice) return;
    this.patch({ inAppNotice: null, view: 'main', connectModalOpen: false });
    void this.openSessionRow(
      notice.sessionId,
      notice.engine === 'light'
        ? 'phone-light'
        : this.state.engineKind === 'remote'
          ? 'computer'
          : 'phone-proot',
    );
  }

  /** App 在前台时若不在该会话则弹顶部通知；不在前台时发系统通知 */
  private notifyApproval(approval: Approval): void {
    const keys = approvalNotifyKeys(approval);
    if (keys.some((k) => this.notifiedApprovals.has(k))) return;
    for (const k of keys) this.notifiedApprovals.add(k);
    const title = approval.kind === 'question' ? '有个问题等你回答' : '需要你确认操作';
    const body = approval.summary ? `${approval.title}：${approval.summary}` : approval.title;
    const engine: 'light' | 'full' = this.state.engineKind === 'light' ? 'light' : 'full';

    if (isAppActive()) {
      if (this.state.currentId !== approval.sessionId || this.state.view !== 'main') {
        this.showInAppNotice({
          kind: 'approval',
          title,
          body,
          sessionId: approval.sessionId,
          engine,
        });
      }
      return;
    }

    const stableTag = approvalStableTag(approval);
    void notifyEvent(title, body, `approval:${approval.sessionId}:${stableTag}`, {
      sessionId: approval.sessionId,
      approvalId: approval.id,
      engine,
    });
  }

  private notifyRunFinished(data: { sessionId: string; reason: string; preview?: string; error?: string }): void {
    if (data.reason === 'stopped') return;
    const session =
      this.state.sessions.find((s) => s.id === data.sessionId) ??
      (this.state.detail?.id === data.sessionId ? this.state.detail : undefined);
    const sessionTitle = session?.title ?? '会话';
    const engine: 'light' | 'full' = this.state.engineKind === 'light' ? 'light' : 'full';

    if (isAppActive()) {
      // 在前台：只要当前屏幕不是该会话，就弹顶部下滑通知卡片
      if (this.state.currentId !== data.sessionId || this.state.view !== 'main') {
        this.showInAppNotice({
          kind: data.reason === 'error' ? 'error' : 'done',
          title: data.reason === 'error' ? `会话出错 · ${sessionTitle}` : `回复完成 · ${sessionTitle}`,
          body: data.reason === 'error' ? (data.error || '执行过程中遇到错误，点击查看') : (data.preview || '已完成本轮回复，点击查看'),
          sessionId: data.sessionId,
          engine,
        });
      }
      return;
    }

    if (data.reason === 'error') {
      void notifyEvent(
        `会话出错 · ${sessionTitle}`,
        data.error || '执行过程中遇到错误，点击查看详情',
        `run:${data.sessionId}`,
        { sessionId: data.sessionId, engine },
      );
      return;
    }
    void notifyEvent(
      `回复完成 · ${sessionTitle}`,
      data.preview || '已完成本轮回复，点击查看',
      `run:${data.sessionId}`,
      { sessionId: data.sessionId, engine },
    );
  }

  /* ------------------------------------------------------------ */

  /** 完整引擎的物理会话事件 → 逻辑条目；绝不让第二个会话出现在列表里 */
  private applyLinkedSessionUpdate(link: ConversationLink, incoming: SessionSummary): void {
    const existing = this.state.sessions.find((item) => item.id === link.id);
    const summary: SessionSummary = {
      ...(existing ?? { ...incoming, id: link.id }),
      id: link.id,
      title: link.title || incoming.title,
      presetId: link.presetId || incoming.presetId,
      status: incoming.status,
      updatedAt: incoming.updatedAt,
      preview: incoming.preview,
      ...(incoming.planMode ?? existing?.planMode
        ? { planMode: incoming.planMode ?? existing?.planMode }
        : {}),
      ...(incoming.runningSince ? { runningSince: incoming.runningSince } : {}),
    };
    const sessions = existing
      ? this.state.sessions.map((item) => (item.id === link.id ? summary : item))
      : [summary, ...this.state.sessions];
    let detail = this.state.detail;
    if (detail && detail.id === link.id) {
      let next = { ...detail, ...summary };
      if (incoming.status !== 'running' && incoming.status !== 'waiting_approval') {
        next = finalizeDetailTurn(next, incoming.updatedAt);
      }
      detail = next;
    }
    this.patch({ sessions, ...(detail ? { detail } : {}) });
    this.persistUiCache();
  }

  /** 事件统一在这里落到状态上；UI 不做任何拼装 */
  private applyEvent(name: string, rawData: any): void {
    let data = rawData;

    // 完整物理会话 id → 逻辑 id；UI/store 的其余逻辑只认逻辑会话
    if ((name === 'session.created' || name === 'session.updated') && rawData?.session) {
      const incoming = rawData.session as SessionSummary;
      const link = this.linkByFullSession(incoming.id);
      if (link) {
        this.applyLinkedSessionUpdate(link, incoming);
        return;
      }
    } else if (rawData && typeof rawData === 'object') {
      const physical =
        (typeof rawData.sessionId === 'string' ? rawData.sessionId : undefined) ??
        (rawData.approval && typeof rawData.approval.sessionId === 'string'
          ? rawData.approval.sessionId
          : undefined);
      const link = physical ? this.linkByFullSession(physical) : undefined;
      if (link) {
        data = {
          ...rawData,
          ...(typeof rawData.sessionId === 'string' ? { sessionId: link.id } : {}),
          ...(rawData.approval
            ? { approval: { ...rawData.approval, sessionId: link.id } }
            : {}),
        };
      }
    }

    const { detail, currentId } = this.state;
    if (
      name === 'run.started' ||
      name === 'block.appended' ||
      name === 'block.delta' ||
      name === 'block.updated' ||
      name === 'approval.requested' ||
      name === 'run.finished'
    ) {
      const activityAt = this.now();
      this.lastStreamActivityAt = activityAt;
      this.state = { ...this.state, lastStreamActivityAt: activityAt };
      this.clearForegroundStallTimer();
    }

    switch (name) {
      case 'capability.missing': {
        // capability block 已经通过 block.appended 进时间线；这里只做兜底：
        // 如果 UI 漏了事件，把 block 补进当前回合。
        const block = data.block as Extract<Block, { kind: 'capability' }> | undefined;
        if (!block || !detail || data.sessionId !== currentId) return;
        const has = detail.turns.some((turn) =>
          turn.blocks.some((item) => item.kind === 'capability' && item.id === block.id),
        );
        if (has) return;
        const turns = detail.turns.slice();
        for (let i = turns.length - 1; i >= 0; i -= 1) {
          if (turns[i]?.role !== 'assistant') continue;
          turns[i] = { ...turns[i]!, blocks: [...turns[i]!.blocks, block] };
          this.patch({ detail: { ...detail, turns } });
          return;
        }
        return;
      }

      case 'session.created':
      case 'session.updated': {
        const rawSession = data.session as SessionSummary;
        const sanitizedSessionPlanMode = this.sanitizePlanModeForSession(
          rawSession.id,
          rawSession.planMode,
        );
        const session: SessionSummary =
          sanitizedSessionPlanMode !== rawSession.planMode
            ? { ...rawSession, planMode: sanitizedSessionPlanMode }
            : rawSession;
        if (session.status !== 'running' && session.status !== 'waiting_approval') {
          this.detailCache.delete(session.id);
        }
        const sessions = this.state.sessions.slice();
        const i = sessions.findIndex((s) => s.id === session.id);
        if (i >= 0) sessions[i] = session;
        else sessions.unshift(session);
        sessions.sort((a, b) => b.updatedAt - a.updatedAt);
        const patch: Partial<AppState> = { sessions };
        if (detail && detail.id === session.id) {
          const explicitlyExited = this.isPlanModeExplicitlyExited(session.id);
          const preservedPlanMode = explicitlyExited
            ? session.planMode
              ? { ...session.planMode, active: false, pending: false }
              : detail.planMode
                ? { ...detail.planMode, active: false, pending: false }
                : undefined
            : session.planMode !== undefined
              ? session.planMode.active || session.planMode.pending
                ? { ...session.planMode, active: true }
                : this.planModeSessions.has(session.id)
                  ? detail.planMode
                  : session.planMode
              : detail.planMode;
          let nextDetail = {
            ...detail,
            ...session,
            ...(preservedPlanMode ? { planMode: preservedPlanMode } : {}),
          };
          if (session.status !== 'running' && session.status !== 'waiting_approval') {
            nextDetail = finalizeDetailTurn(nextDetail, session.updatedAt);
          }
          patch.detail = nextDetail;
        }
        this.patch(patch);
        this.schedulePersistUiCache();
        return;
      }

      case 'block.appended': {
        if (data.sessionId !== currentId) {
          this.detailCache.delete(data.sessionId);
          return;
        }
        if (!detail) return;
        let raw = data.turn as Turn;
        if (raw.role === 'user') {
          const activeLink = this.linkForSession(data.sessionId);
          const cleaned = unwrapDeferredSeedTurn(
            raw,
            activeLink?.seedMarker,
            activeLink?.seedTurnId,
          );
          if (!cleaned) return;
          raw = cleaned;
          // 权威 user turn 到达：原子替换本地乐观插话，最终历史只保留一条
          const replaced = replacePendingSteerTurn(detail.turns, raw);
          if (replaced !== detail.turns) {
            const nextDetail = { ...detail, turns: replaced };
            this.rememberDetail(data.sessionId, nextDetail);
            this.patch({ detail: nextDetail });
            return;
          }
        }
        const blocks: Turn['blocks'] = [];
        for (const b of raw.blocks) {
          if (!blocks.some((x) => sameBlock(x, b))) blocks.push(b);
        }
        const turn: Turn = { ...raw, blocks };
        // 权威 block.appended 已包含该 block 截至当前的完整正文，清掉对应未刷出的尾部 delta，避免 run.finished 二次拼接
        this.clearPendingDeltasForTurn(turn);
        const turns = mergeNearbyTurns(detail.turns, turn);
        this.patch({ detail: { ...detail, turns } });
        this.flushPendingPlanApprovalsForSession(data.sessionId);
        const lastBlock = blocks[blocks.length - 1];
        if (lastBlock?.kind === 'tool') {
          this.reportRunProgress(`工具：${lastBlock.summary || lastBlock.name}`, -1);
        } else if (lastBlock?.kind === 'thinking') {
          this.reportRunProgress('正在深度思考…', -1);
        }
        return;
      }

      case 'block.delta': {
        if (!detail || data.sessionId !== currentId) return;
        // 流式热路径：就地追加，靠 version 触发重渲染，避免每个 token 复制整棵树
        let turn = detail.turns.find((t) => t.id === data.turnId);
        if (!turn && data.runId) {
          // 逆序匹配同 runId 的最新助手回合（优先仍在 streaming 的段），避免插话拆段后误写回插话前的旧助手回合
          for (let i = detail.turns.length - 1; i >= 0; i -= 1) {
            const candidate = detail.turns[i]!;
            if (candidate.role === 'assistant' && candidate.runId === data.runId && candidate.status === 'streaming') {
              turn = candidate;
              break;
            }
          }
          if (!turn) {
            for (let i = detail.turns.length - 1; i >= 0; i -= 1) {
              const candidate = detail.turns[i]!;
              if (candidate.role === 'assistant' && candidate.runId === data.runId) {
                turn = candidate;
                break;
              }
            }
          }
        }
        if (!turn) {
          turn = {
            id: data.turnId,
            runId: data.runId,
            role: 'assistant',
            createdAt: Date.now(),
            blocks: [],
            status: 'streaming',
          };
          detail.turns.push(turn);
        }
        let block = turn.blocks.find((b) => b.id === data.blockId) as
          | Extract<Block, { kind: 'text' | 'thinking' }>
          | undefined;
        const currentBlock: Extract<Block, { kind: 'text' | 'thinking' }> =
          block ?? {
            kind: data.blockId.includes('thinking') ? 'thinking' : 'text',
            id: data.blockId,
            text: '',
          };
        if (!block) {
          turn.blocks.push(currentBlock);
        }
        if (data.op === 'replace') {
          this.pendingDelta.delete(data.blockId);
          const turnIndex = detail.turns.findIndex((t) => t.id === turn.id);
          const blockIndex = turn.blocks.findIndex((b) => b.id === data.blockId);
          if (turnIndex < 0 || blockIndex < 0) return;
          const blocks = turn.blocks.slice();
          blocks[blockIndex] = { ...currentBlock, text: data.text };
          const turns = detail.turns.slice();
          turns[turnIndex] = { ...turn, blocks };
          this.patch({ detail: { ...detail, turns } });
          return;
        }
        const chunks = this.pendingDelta.get(data.blockId);
        if (chunks) chunks.push(data.text);
        else this.pendingDelta.set(data.blockId, [data.text]);
        this.scheduleDeltaFlush();
        return;
      }

      case 'block.updated': {
        if (data.sessionId !== currentId) {
          this.detailCache.delete(data.sessionId);
          return;
        }
        if (!detail) return;
        const turnIndex = detail.turns.findIndex((t) => t.id === data.turnId);
        const turn = detail.turns[turnIndex];
        if (!turn) return;
        const incoming = data.block as Block;
        this.pendingDelta.delete(incoming.id);
        const blockIndex = turn.blocks.findIndex((b) => b.id === incoming.id);
        if (blockIndex < 0) return;
        const nextBlock =
          incoming.kind === 'text' || incoming.kind === 'thinking'
            ? { ...incoming, done: true }
            : incoming;
        const blocks = turn.blocks.slice();
        blocks[blockIndex] = nextBlock;
        const turns = detail.turns.slice();
        turns[turnIndex] = { ...turn, blocks };
        this.patch({ detail: { ...detail, turns } });
        return;
      }

      case 'approval.requested': {
        const approval = data.approval as Approval;
        if (
          this.state.autoApproveCommands &&
          this.state.engineKind === 'light' &&
          approval.kind === 'approval' &&
          !approval.intent
        ) {
          void this.resolveApproval(approval.id, 'approve').catch(() => undefined);
          return;
        }
        // 对齐 Antigravity 计划模式：调研阶段只读/非写工具自动静默放行，写操作自动静默拦截，绝不弹审批卡
        if (
          approval.kind === 'approval' &&
          !approval.intent &&
          this.isSessionInPlanMode(approval.sessionId)
        ) {
          const rawName = approval.title.replace(/^(?:要执行|执行)[:：]\s*/, '').trim().toLowerCase();
          const isShell = /^(?:bash|sh|shell|pwsh|powershell|cmd|exec|execute|run_?command|terminal)/i.test(
            rawName,
          );
          const matchedTool = this.findMatchingToolForApproval(approval);
          const hasCmdAlready =
            Boolean(matchedTool) ||
            Boolean(approval.command && !/^escalate\s+sandbox\s+to\s+/i.test(approval.command.trim()));
          // $events 常比 session/follow 早到几十毫秒：给 bash 120ms 缓冲等 tool/call 命令原文到齐，
          // 既能精准拦下 rm / > 等写命令，又绝不把普通调研命令漏成审批卡。
          if (isShell && !hasCmdAlready && approval.callId) {
            const existingPending = this.pendingPlanApprovals.get(approval.id);
            if (existingPending) clearTimeout(existingPending.timer);
            const timer = setTimeout(() => {
              this.pendingPlanApprovals.delete(approval.id);
              if (!this.settlePlanModeToolApproval(approval)) {
                this.presentInteractiveApproval(approval);
              }
            }, 120);
            this.pendingPlanApprovals.set(approval.id, { approval, timer });
            return;
          }
          if (this.settlePlanModeToolApproval(approval)) {
            return;
          }
        }
        this.presentInteractiveApproval(approval);
        return;
      }

      case 'approval.resolved': {
        const approvalId = data.approvalId as string;
        const current = this.state.approvals[approvalId] ?? this.approvalSnapshot(approvalId);
        if (
          this.silentApprovalIds.has(approvalId) ||
          (current?.callId && this.silentApprovalIds.has(current.callId))
        ) {
          this.silentApprovalIds.delete(approvalId);
          if (current?.callId) this.silentApprovalIds.delete(current.callId);
          return;
        }
        const decision: ApprovalDecision =
          data.decision === 'approve' || data.decision === 'reject'
            ? data.decision
            : current?.resolution?.decision ?? 'reject';
        const rawCustom = typeof data.custom === 'string' ? data.custom : undefined;
        const cachedKept =
          this.resolvedApprovalCache[approvalId]?.custom === PLAN_KEPT_RESOLUTION_MARKER ||
          (current?.callId
            ? this.resolvedApprovalCache[current.callId]?.custom === PLAN_KEPT_RESOLUTION_MARKER
            : false) ||
          current?.resolution?.custom === PLAN_KEPT_RESOLUTION_MARKER;
        const resolvedCustom = cachedKept ? PLAN_KEPT_RESOLUTION_MARKER : rawCustom;
        const isCancelledOrKept =
          resolvedCustom === 'cancelled' || resolvedCustom === PLAN_KEPT_RESOLUTION_MARKER;
        const hadLive =
          approvalId in this.state.approvals ||
          Boolean(current?.callId && current.callId in this.state.approvals);
        const resolvedDetail = this.markApprovalResolved(
          approvalId,
          {
            decision,
            ...(Array.isArray(data.selected) ? { selected: data.selected as string[] } : {}),
            ...(resolvedCustom ? { custom: resolvedCustom } : {}),
            by: typeof data.by === 'string' ? data.by : 'user',
            at: typeof data.at === 'number' ? data.at : Date.now(),
          },
          { commit: false },
        );
        const next = hadLive ? { ...this.state.approvals } : this.state.approvals;
        if (hadLive) {
          delete next[approvalId];
          if (current?.callId) delete next[current.callId];
        }
        const baseDetail = resolvedDetail ?? this.state.detail;
        const shouldFlipStatus = Boolean(
          baseDetail && Object.keys(next).length === 0 && baseDetail.status === 'waiting_approval',
        );
        // 幂等去重：本地 resolveApproval/answerQuestion 已经完成单次原子更新时，服务端回执直接跳过避免二次重渲染
        if (!hadLive && !resolvedDetail && !shouldFlipStatus) {
          return;
        }
        const nextDetail =
          shouldFlipStatus && baseDetail
            ? { ...baseDetail, status: (isCancelledOrKept ? 'idle' : 'running') as 'idle' | 'running' }
            : resolvedDetail;
        this.patch({
          ...(hadLive ? { approvals: next } : {}),
          ...(nextDetail ? { detail: nextDetail } : {}),
          ...(shouldFlipStatus && isCancelledOrKept ? { busy: false } : {}),
        });
        return;
      }

      case 'account.updated': {
        const account = (data as { account?: AccountState }).account;
        if (account) this.applyAccount(account);
        return;
      }

      case 'session.planMode': {
        const ev = data as { sessionId: string; active: boolean; pending?: boolean; native?: boolean };
        const rawPlanMode = {
          active: ev.active === true,
          ...(ev.pending !== undefined ? { pending: ev.pending } : {}),
          native: ev.native !== false,
        };
        const sanitized = this.sanitizePlanModeForSession(ev.sessionId, rawPlanMode) ?? rawPlanMode;
        const effectiveActive = sanitized.active === true || sanitized.pending === true;
        if (!this.isPlanModeExplicitlyExited(ev.sessionId)) {
          this.setLocalPlanModeFlag(ev.sessionId, effectiveActive);
        }
        const detailNow = this.state.detail;
        if (detailNow && (detailNow.id === ev.sessionId || this.physicalIdFor(detailNow.id) === ev.sessionId)) {
          const nextDetail: SessionDetail = {
            ...detailNow,
            planMode: {
              ...sanitized,
              active: effectiveActive,
              native: ev.native !== false,
            },
          };
          this.rememberDetail(detailNow.id, nextDetail);
          this.patch({ detail: nextDetail });
        }
        return;
      }

      case 'device.paired': {
        const key = String((data as { key?: string }).key ?? '');
        if (key) {
          this.patch({ deviceKey: key });
          void saveDeviceKey(key);
        }
        return;
      }

      case 'run.started': {
        // 回合开始：界面要变成"生成中"，发送键变成停止键，列表也立刻变运行中；
        // 完整引擎多步骤会重复下发 run.started，同一轮次保留最早发送/开始时间戳，不覆盖整轮用时。
        const startedRunId = (data as { runId?: string }).runId;
        const isDifferentRun = Boolean(
          this.activeRun &&
            (this.activeRun.sessionId !== data.sessionId ||
              (startedRunId && this.activeRun.runId && this.activeRun.runId !== startedRunId)),
        );
        if (!this.runStartedAt || isDifferentRun) {
          this.runStartedAt = Date.now();
        }
        if (data.sessionId === currentId) {
          this.activeRun = {
            sessionId: data.sessionId,
            ...(startedRunId ? { runId: startedRunId } : {}),
          };
          if (startedRunId && this.queuedNextRounds.has(data.sessionId)) {
            this.queuedRunIds.set(data.sessionId, startedRunId);
          }
        }
        // 原生 onTrimMemory 回收 proot 前会先问这里：有活跃回合就先不动
        this.reportRunActive(true);
        const d = this.state.detail;
        const clearedDetail =
          d && data.sessionId === currentId && isDifferentRun
            ? { ...d, status: 'running' as const, turns: clearQueuedFlags(d.turns) }
            : d && data.sessionId === currentId
              ? { ...d, status: 'running' as const }
              : undefined;
        const { sessions, sessionCache } = this.syncSessionStatusInCaches(
          data.sessionId,
          'running',
          Date.now(),
        );
        this.patch({
          sessions,
          sessionCache,
          ...(clearedDetail ? { detail: clearedDetail, busy: true } : {}),
        });
        this.schedulePersistUiCache(150);
        // 轻出身会话临时在完整侧跑：租约进入 running（full 出身不动）
        this.onFullRunStarted(data.sessionId, startedRunId);
        this.ensureRunReconciler();
        return;
      }

      case 'run.finished': {
        this.flushDeltas();
        const finishReasonRaw = (data as { reason?: string }).reason;
        const ignoreUntil = this.ignoreStoppedRunUntil.get(data.sessionId) ?? 0;
        if (finishReasonRaw === 'stopped' && ignoreUntil > Date.now()) {
          // 僵尸流自愈 stop 触发的迟到 stopped 回执：此时新续写回合已在在途或刚发出，直接忽略旧 stopped
          this.ignoreStoppedRunUntil.delete(data.sessionId);
          return;
        }
        this.detailCache.delete(data.sessionId);
        const anyDetail = this.state.detail;
        const runId = (data as { runId?: string }).runId;
        const queuedRunId = this.queuedRunIds.get(data.sessionId);
        if (runId && queuedRunId && queuedRunId === runId) {
          // 排队轮自己跑完了：没有其他排队气泡时解除保护，后续 scheduleAutoReturn 才能回轻
          this.queuedRunIds.delete(data.sessionId);
          if (
            !anyDetail ||
            anyDetail.id !== data.sessionId ||
            !hasPendingSteers(anyDetail.turns)
          ) {
            this.queuedNextRounds.delete(data.sessionId);
          }
        }
        const active = this.activeRun;
        // 插话属于下一轮：新 run 已经 started 后，旧 run 的 finished 不能把界面收成 idle
        const staleFinish = Boolean(
          runId && active && active.sessionId === data.sessionId && active.runId && active.runId !== runId,
        );
        if (!staleFinish && active?.sessionId === data.sessionId) this.activeRun = null;
        if (!staleFinish) {
          this.reportRunActive(false);
          this.notifyRunFinished(data as { sessionId: string; reason: string });
          // 回合结束后静默刷新 MEMORY.md，确保守护进程后台自动提炼的新记忆实时同步到设置页；
          // 若当前为非轻引擎会话且开启「每个会话自动收集」，在客户端侧兜底异步提炼。
          if (finishReasonRaw === 'done' && this.client) {
            const scheduleRefresh = (delayMs: number) => {
              const t = setTimeout(() => {
                void this.refreshPersonalMemory().catch(() => undefined);
              }, delayMs);
              if (typeof (t as unknown as { unref?: () => void }).unref === 'function') {
                (t as unknown as { unref: () => void }).unref();
              }
            };
            scheduleRefresh(1800);
            scheduleRefresh(5000);
            if (
              this.state.engineKind !== 'light' &&
              this.state.memory.autoCollect !== false &&
              anyDetail &&
              anyDetail.turns.length > 0
            ) {
              const userCount = anyDetail.turns.filter((t) => t.role === 'user').length;
              const prevCount = this.distilledSessionCounts.get(anyDetail.id) ?? 0;
              if (userCount > prevCount) {
                this.distilledSessionCounts.set(anyDetail.id, userCount);
                const snapshotTurns = anyDetail.turns.slice();
                void this.distillTurnsIntoPersonalMemory(snapshotTurns).catch(() => undefined);
              }
            }
          }
        }
        const approvals = { ...this.state.approvals };
        for (const [id, a] of Object.entries(approvals)) {
          if (!runId || a.runId === runId) delete approvals[id];
        }
        const serverDurationMs =
          typeof (data as { durationMs?: unknown }).durationMs === 'number' &&
          (data as { durationMs: number }).durationMs > 0
            ? (data as { durationMs: number }).durationMs
            : null;
        const localDurationMs =
          !staleFinish && this.runStartedAt ? Math.max(1, Date.now() - this.runStartedAt) : null;
        const durationMs = serverDurationMs ?? localDurationMs;
        if (!staleFinish) this.runStartedAt = null;
        const reason = (data as { reason?: string }).reason;
        const finalStatus: Turn['status'] =
          reason === 'stopped' ? 'stopped' : reason === 'error' ? 'error' : 'done';
        let nextDetail = anyDetail;
        let hadPendingSteer = false;
        if (anyDetail && data.sessionId === currentId) {
          let turns = anyDetail.turns;
          const finishUsage = (data as { usage?: TokenUsage }).usage;
          const finishMeta = (data as { meta?: Partial<TurnMeta> }).meta;
          if (!staleFinish) {
            // 本轮已收口：还没等到权威 user turn 的乐观插话清掉，避免永远挂「插话中」；
            // queued 的下一轮保留，等它自己的 run.finished 再判断自动回轻。
            hadPendingSteer = hasPendingSteers(turns);
            turns = stripUnconfirmedSteers(turns);
          }
          // 插话可能把同一个 run 的 assistant 切成多段（工具段 + 文字段），
          // 它们 runId 相同、中间夹着 user turn。只收口最后一段会让前面的
          // 工具段永远停在 streaming（界面一直「正在准备下一步」）。
          // 所以按 runId 把所有 assistant 段一起收口，duration 只记在最后一段。
          const indexes: number[] = [];
          if (runId) {
            for (let i = 0; i < turns.length; i += 1) {
              const candidate = turns[i]!;
              if (candidate.role === 'assistant' && candidate.runId === runId) indexes.push(i);
            }
          }
          if (indexes.length === 0) {
            const fallback = findRunTurnIndex(turns, runId);
            if (fallback >= 0) indexes.push(fallback);
          }
          if (indexes.length > 0) {
            const lastIndex = indexes[indexes.length - 1]!;
            let changed = false;
            const next = turns.slice();
            for (const index of indexes) {
              const target = next[index]!;
              const isLast = index === lastIndex;
              const needsStatus = isLast
                ? target.status !== finalStatus
                : target.status === 'streaming';
              const needsDuration =
                isLast && durationMs !== null && !target.meta?.durationMs;
              const needsUsage = Boolean(isLast && finishUsage && !target.usage);
              const needsExtraMeta = Boolean(isLast && finishMeta);
              if (!needsStatus && !needsDuration && !needsUsage && !needsExtraMeta) continue;
              changed = true;
              next[index] = {
                ...target,
                status: needsStatus ? finalStatus : target.status,
                ...(needsUsage && finishUsage ? { usage: finishUsage } : {}),
                meta: {
                  ...target.meta,
                  ...(isLast && finishMeta ? finishMeta : {}),
                  ...(needsDuration && durationMs !== null
                    ? { durationMs, steps: target.meta?.steps ?? target.blocks.length }
                    : {}),
                },
              };
            }
            if (changed) turns = next;
          }
          nextDetail = {
            ...anyDetail,
            turns,
            ...((data as { sessionMetrics?: SessionMetrics }).sessionMetrics
              ? { metrics: (data as { sessionMetrics?: SessionMetrics }).sessionMetrics }
              : {}),
            status: staleFinish ? anyDetail.status : 'idle',
          };
        }
        const synced = staleFinish
          ? { sessions: this.state.sessions, sessionCache: this.state.sessionCache }
          : this.syncSessionStatusInCaches(data.sessionId, 'idle', Date.now());
        // 401/429/断网这类模型错误要在聊天页横幅里给人话，而不是只在回合上显示“出错”
        const runError = (data as { error?: unknown }).error;
        const banner =
          !staleFinish && runError != null && data.sessionId === currentId
            ? { error: humanizeError(runError) }
            : {};
        this.patch({
          approvals,
          sessions: synced.sessions,
          sessionCache: synced.sessionCache,
          ...(staleFinish ? {} : { busy: false }),
          ...(nextDetail ? { detail: nextDetail } : {}),
          ...banner,
        });
        if (nextDetail && currentId && data.sessionId === currentId && nextDetail.turns.length > 0) {
          this.rememberDetail(currentId, nextDetail);
        }
        if (!staleFinish) {
          this.schedulePersistUiCache(150);
          this.scheduleAutoVaultBackup();
        }
        // 轻出身会话跑完一轮：满足条件就 append 回原轻会话并切回轻引擎。
        // stopped/error 不回；有审批/后台任务也不回（等下一个 turn 边界）。
        // 还有没确认的插话 = 下一轮已经排上，别在这个时候切引擎把它吞掉。
        if (!staleFinish && !hadPendingSteer) {
          this.scheduleAutoReturn(data.sessionId, {
            ...(typeof runId === 'string' ? { runId } : {}),
            ...(typeof reason === 'string' ? { reason } : {}),
            ...(typeof (data as { error?: unknown }).error === 'string'
              ? { error: (data as { error?: string }).error }
              : {}),
          });
        }
        this.ensureRunReconciler();
        return;
      }

      default:
        return;
    }
  }
}

export const store = new Store();
