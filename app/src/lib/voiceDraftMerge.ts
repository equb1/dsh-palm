/**
 * 将输入框已有的键盘草稿与语音识别结果无损拼接：
 * - 保留已有换行与尾部空格；
 * - 中英文/标点边界自然衔接（仅当两侧均为 ASCII 字母/数字时自动补单空格）；
 * - 任一方为空时安全返回另一方。
 */
export function mergeTypedAndVoiceDraft(existingDraft: string, recognized: string): string {
  const spoken = recognized.trim();
  if (!spoken) return existingDraft;
  if (!existingDraft || existingDraft.trim().length === 0) return spoken;

  if (/\s$/.test(existingDraft)) {
    return `${existingDraft}${spoken}`;
  }
  const endsAsciiWord = /[A-Za-z0-9]$/.test(existingDraft);
  const startsAsciiWord = /^[A-Za-z0-9]/.test(spoken);
  return endsAsciiWord && startsAsciiWord ? `${existingDraft} ${spoken}` : `${existingDraft}${spoken}`;
}
