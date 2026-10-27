/**
 * 输入类型、编码、体积与截断边界校验。
 * 所有致命输入问题均以 ParseValidationError 抛出，不泄漏底层异常。
 */

import { ErrorCode, WarningCode, createIssue, issueToError } from './errors.js';

export const DEFAULT_LIMITS = Object.freeze({
  maxBytes: 2 * 1024 * 1024, // 2 MiB
  maxLines: 20000,
  maxLineLength: 20000,
  maxFileLength: 2 * 1024 * 1024,
});

/** 文本中允许出现的控制字符（不含 NUL 与非法代理项）。 */
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
/** 常见截断标记（例如抓取日志中的 "... [truncated, N chars total]"）。 */
const TRUNCATION_MARKER_RE = /\.\.\.\s*\[truncated|\.{3}\s*\(truncated|（?内容已截断）?|\[内容截断\]/i;

/**
 * 将字节偏移量映射为 1-based 行列号。
 * @param {string} text
 * @param {number} offset
 * @returns {{ line: number, column: number }}
 */
export function locate(text, offset) {
  const safeOffset = Math.max(0, Math.min(offset, text.length));
  let line = 1;
  let lastBreak = -1;
  for (let i = 0; i < safeOffset; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      lastBreak = i;
    }
  }
  return { line, column: safeOffset - lastBreak };
}

/**
 * 将原始输入规范化为 UTF-8 文本，并执行硬性边界校验。
 * @param {string | Uint8Array | ArrayBuffer} input
 * @param {{ limits?: Partial<typeof DEFAULT_LIMITS>, strictEncoding?: boolean }} [options]
 * @returns {{ text: string, lines: string[], warnings: import('./errors.js').Issue[], byteLength: number }}
 */
