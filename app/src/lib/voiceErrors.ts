/**
 * 语音模块（TTS 朗读 / ASR 语音输入 / 本地离线模型下载）错误语义分类器。
 *
 * 将底层 Java Socket / OkHttp / HTTP 状态码与业务异常归类为：
 *  - 清晰的人话标题与可执行建议
 *  - 匹配的语义级别（info / warn / error）与一键恢复动作
 *  - 可折叠的技术详情（避免把英文异常或 IP/端口直接甩到红字栏）
 */

export type VoiceFeedbackScene = 'tts' | 'asr' | 'offline-download';

export type VoiceFeedbackTone = 'info' | 'warn' | 'error';

export type VoiceFeedbackActionKind =
  | 'open-tts-key'
  | 'open-voice-settings'
  | 'retry-offline-download'
  | 'open-app-settings'
  | 'dismiss';

export interface VoiceFeedback {
  scene: VoiceFeedbackScene;
  tone: VoiceFeedbackTone;
  title: string;
  description: string;
  actionLabel?: string;
  actionKind?: VoiceFeedbackActionKind;
  /** 仅当原始报错含技术栈 / 英文错误时填充，供界面「查看技术详情」折叠展开 */
  technicalDetail?: string;
}

function extractRawMessage(raw: unknown): string {
  if (raw instanceof Error) return raw.message || String(raw);
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object' && 'message' in raw) {
    const msg = (raw as { message?: unknown }).message;
    if (typeof msg === 'string') return msg;
  }
  return String(raw ?? '');
}

function looksTechnical(message: string): boolean {
  const trimmed = message.trim();
  if (!trimmed) return false;
  return (
    /https?:\/\/|failed to connect|socket|timeout|econn|enotfound|etimedout|eof|ssl|tls|http \d{3}|status=\d|sha-?256|onnx|sherpa|exception|error:|java\.|okhttp|port \d+/i.test(
      trimmed,
    ) || trimmed.length > 96
  );
}

function withDetail(
  base: Omit<VoiceFeedback, 'technicalDetail'>,
  raw: string,
): VoiceFeedback {
  const trimmed = raw.trim();
  if (trimmed && looksTechnical(trimmed)) {
    return { ...base, technicalDetail: trimmed.slice(0, 600) };
  }
  return base;
}

export function classifyVoiceError(
  raw: unknown,
  scene: VoiceFeedbackScene,
): VoiceFeedback {
  const msg = extractRawMessage(raw).trim();
  const lower = msg.toLowerCase();

  // 1. 离线模型下载场景
  if (scene === 'offline-download') {
    if (/取消|cancel/i.test(msg)) {
      return {
        scene,
        tone: 'info',
        title: '已取消离线模型下载',
        description: '已保留断点进度，随时可重新开始下载。',
      };
    }
    if (/空间不足|no space|enospc|storage/i.test(msg)) {
      return withDetail(
        {
          scene,
          tone: 'warn',
          title: '手机存储空间不足',
          description: '下载与校验 SenseVoice 离线模型至少需要约 300 MB 可用空间，请清理存储后重试。',
          actionLabel: '重新下载',
          actionKind: 'retry-offline-download',
        },
        msg,
      );
    }
    if (/sha-?256|校验|完整性|corrupt|mismatch|size/i.test(msg)) {
      return withDetail(
        {
          scene,
          tone: 'warn',
          title: '模型文件完整性校验未通过',
          description: '下载过程中可能发生了网络中断或缓存损坏，已自动清理损坏文件，请重新从国内镜像下载。',
          actionLabel: '重新下载',
          actionKind: 'retry-offline-download',
        },
        msg,
      );
    }
    if (
      /failed to connect|timed out|timeout|unknownhost|econn|network|unable to resolve|huggingface|modelscope|ssl|handshake|http 5\d\d|http 404/i.test(
        lower,
      )
    ) {
      return withDetail(
        {
          scene,
          tone: 'warn',
          title: '离线语音包下载连接失败',
          description: '已自动尝试魔搭国内镜像与备用源但仍无法连接。请检查网络后重试，或改用「自用云端语音 Key / 系统语音」。',
          actionLabel: '重试下载',
          actionKind: 'retry-offline-download',
        },
        msg,
      );
    }
    return withDetail(
      {
        scene,
        tone: 'error',
        title: '离线语音模型下载失败',
        description: '下载未完成，支持断点续传，可稍后点击重试。',
        actionLabel: '重试下载',
        actionKind: 'retry-offline-download',
      },
      msg,
    );
  }

  // 2. 会话朗读（DeepSeek TTS）场景
  if (scene === 'tts') {
    if (/abort|cancel|已取消/i.test(msg)) {
      return {
        scene,
        tone: 'info',
        title: '已停止朗读',
        description: '本次语音合成已取消。',
      };
    }
    if (/401|unauthorized|invalid.?api.?key|authentication|鉴权|密钥无效/i.test(msg)) {
      return withDetail(
        {
          scene,
          tone: 'warn',
          title: 'DeepSeek API Key 无效或已失效',
          description: '请检查「设置 → 模型与 API Key」中保存的 sk-... 密钥是否正确且未过期。',
          actionLabel: '去检查 Key',
          actionKind: 'open-tts-key',
        },
        msg,
      );
    }
    if (/402|insufficient|balance|余额不足|欠费|quota/i.test(msg)) {
      return withDetail(
        {
          scene,
          tone: 'warn',
          title: 'DeepSeek 账户余额不足',
          description: '当前 DeepSeek API Key 余额不足以调用官方朗读接口，请充值或更换可用 Key。',
          actionLabel: '更换 API Key',
          actionKind: 'open-tts-key',
        },
        msg,
      );
    }
    if (/429|rate.?limit|too many|频率|限流/i.test(msg)) {
      return withDetail(
        {
          scene,
          tone: 'info',
          title: '朗读请求过于频繁',
          description: 'DeepSeek 语音接口触发了频率限制，请稍等几秒再试。',
        },
        msg,
      );
    }
    if (/503|service unavailable|busy|overloaded|繁忙/i.test(msg)) {
      return withDetail(
        {
          scene,
          tone: 'info',
          title: 'DeepSeek 语音服务暂时繁忙',
          description: '云端语音合成高峰期，请稍后重试。',
        },
        msg,
      );
    }
    if (/content exists risk|400|没有可朗读|内容安全|审核/i.test(msg)) {
      return withDetail(
        {
          scene,
          tone: 'info',
          title: '这段内容暂时无法朗读',
          description: '纯代码、空文本或触发平台内容策略的片段不支持语音合成。',
        },
        msg,
      );
    }
    if (/未配置|请先.*api key|账号登录模式暂不支持/i.test(msg)) {
      return {
        scene,
        tone: 'warn',
        title: '朗读需要 DeepSeek API Key',
        description: '朗读与对话共用同一把 DeepSeek sk-... Key，配置一次即可在快速与完整模式通用。',
        actionLabel: '去配置 Key',
        actionKind: 'open-tts-key',
      };
    }
    if (
      /failed to connect|timed out|timeout|unknownhost|econn|network|unable to resolve|ssl|socket|eof/i.test(
        lower,
      )
    ) {
      return withDetail(
        {
          scene,
          tone: 'warn',
          title: '朗读连接超时或网络中断',
          description: '无法连接 DeepSeek 语音服务，请检查当前网络后重试。',
        },
        msg,
      );
    }
    return withDetail(
      {
        scene,
        tone: 'error',
        title: '语音朗读暂时不可用',
        description: '语音合成未成功返回音频，请稍后重试或检查 DeepSeek API Key 状态。',
        actionLabel: '去检查配置',
        actionKind: 'open-tts-key',
      },
      msg,
    );
  }

  // 3. 语音输入（ASR）场景
  if (/麦克风权限|record_audio|permission/i.test(msg)) {
    return {
      scene,
      tone: 'warn',
      title: '需要开启麦克风权限',
      description: '请在系统应用权限中允许「锦囊」使用麦克风，以便进行语音输入。',
      actionLabel: '去开启权限',
      actionKind: 'open-app-settings',
    };
  }
  if (/太短|没听清|未识别出|没有识别到/i.test(msg)) {
    return {
      scene,
      tone: 'info',
      title: '没有识别到有效语音',
      description: '说话时间偏短或环境较安静，请靠近麦克风按住再说一次。',
    };
  }
  if (/超过 8 mib|file too large/i.test(msg)) {
    return {
      scene,
      tone: 'info',
      title: '单段录音过长',
      description: '单次云端转写音频上限为 8 MB，建议分段录音发送。',
    };
  }
  if (/401|unauthorized|invalid.?api.?key|402|insufficient|balance|余额/i.test(msg)) {
    return withDetail(
      {
        scene,
        tone: 'warn',
        title: '语音识别 API Key 鉴权失败',
        description: '请检查已配置的云端语音 Key 是否有效且有余额，或改用离线 SenseVoice 模型。',
        actionLabel: '去语音设置',
        actionKind: 'open-voice-settings',
      },
      msg,
    );
  }
  if (/未配置可用|填写自用语音/i.test(msg)) {
    return {
      scene,
      tone: 'warn',
      title: '尚未配置免弹窗语音通道',
      description: '可填写免费云端语音 Key（如硅基流动 SenseVoice）或下载本地离线语音模型。',
      actionLabel: '去语音设置',
      actionKind: 'open-voice-settings',
    };
  }
  if (
    /failed to connect|timed out|timeout|unknownhost|econn|network|unable to resolve|ssl|socket|eof/i.test(
      lower,
    )
  ) {
    return withDetail(
      {
        scene,
        tone: 'warn',
        title: '云端语音转写网络异常',
        description: '暂时无法连接语音转写服务，请检查网络或切换至本地离线 SenseVoice 模型。',
        actionLabel: '去语音设置',
        actionKind: 'open-voice-settings',
      },
      msg,
    );
  }
  return withDetail(
    {
      scene,
      tone: 'error',
      title: '语音识别失败',
      description: '请稍后重试，或在语音设置中切换离线 SenseVoice / 其他云端语音渠道。',
      actionLabel: '去语音设置',
      actionKind: 'open-voice-settings',
    },
    msg,
  );
}
