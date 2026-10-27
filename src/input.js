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
export function normalizeInput(input, options = {}) {
  const limits = { ...DEFAULT_LIMITS, ...(options.limits ?? {}) };
  const strictEncoding = options.strictEncoding !== false;
  const warnings = [];

  let raw;
  if (typeof input === 'string') {
    raw = input;
  } else if (input instanceof ArrayBuffer) {
    raw = new Uint8Array(input);
  } else if (ArrayBuffer.isView(input)) {
    raw = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  } else {
    throw issueToError(createIssue({
      code: ErrorCode.INPUT_TYPE,
      field: 'input',
      message: `仅接受 string / Uint8Array / ArrayBuffer，实际为 ${input === null ? 'null' : typeof input}`,
    }));
  }

  let text;
  if (typeof raw === 'string') {
    text = raw;
  } else {
    if (raw.byteLength > limits.maxBytes) {
      throw issueToError(createIssue({
        code: ErrorCode.INPUT_TOO_LARGE,
        field: 'input',
        message: `输入体积 ${raw.byteLength} 字节超过上限 ${limits.maxBytes} 字节`,
        value: `${raw.byteLength} bytes`,
      }));
    }
    try {
      const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
      text = decoder.decode(raw);
    } catch (cause) {
      throw issueToError({
        ...createIssue({
          code: ErrorCode.INVALID_ENCODING,
          field: 'input',
          message: '输入不是合法的 UTF-8 编码，无法无损解码',
        }),
        cause,
      });
    }
  }

  if (text.length > limits.maxFileLength) {
    throw issueToError(createIssue({
      code: ErrorCode.INPUT_TOO_LARGE,
      field: 'input',
      message: `输入长度 ${text.length} 字符超过上限 ${limits.maxFileLength} 字符`,
    }));
  }

  // BOM / 行尾规范化：先检查问题位置，再统一为 \n，保证后续行列号准确。
  const hadBom = text.charCodeAt(0) === 0xFEFF;
  if (hadBom) text = text.slice(1);
  if (text.includes('\r')) {
    warnings.push(createIssue({
      code: WarningCode.ENCODING_NORMALIZED,
      field: 'input',
      message: '已规范化非 LF 行尾（CRLF / CR → LF）',
    }));
    text = text.replace(/\r\n?/g, '\n');
  }
  if (hadBom) {
    warnings.push(createIssue({
      code: WarningCode.ENCODING_NORMALIZED,
      field: 'input',
      line: 1,
      column: 1,
      message: '已移除 UTF-8 BOM',
    }));
  }

  const controlMatch = CONTROL_RE.exec(text);
  if (controlMatch) {
    const pos = locate(text, controlMatch.index);
    throw issueToError(createIssue({
      code: ErrorCode.INVALID_ENCODING,
      field: 'input',
      line: pos.line,
      column: pos.column,
      message: `含非法控制字符 U+${controlMatch[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`,
    }));
  }

  if (strictEncoding && text.includes('\uFFFD')) {
    const pos = locate(text, text.indexOf('\uFFFD'));
    throw issueToError(createIssue({
      code: ErrorCode.INVALID_ENCODING,
      field: 'input',
      line: pos.line,
      column: pos.column,
      message: '检测到 Unicode 替换字符 U+FFFD，源文件可能已损坏或使用了非法编码',
    }));
  }

  // 孤立代理项无法合法编码为 UTF-8，属于非法编码。
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xDC00 && next <= 0xDFFF)) {
        const pos = locate(text, i);
        throw issueToError(createIssue({
          code: ErrorCode.INVALID_ENCODING,
          field: 'input',
          line: pos.line,
          column: pos.column,
          message: '检测到孤立的高位代理项，输入不是合法 Unicode 文本',
        }));
      }
      i++;
    } else if (code >= 0xDC00 && code <= 0xDFFF) {
      const pos = locate(text, i);
      throw issueToError(createIssue({
        code: ErrorCode.INVALID_ENCODING,
        field: 'input',
        line: pos.line,
        column: pos.column,
        message: '检测到孤立的低位代理项，输入不是合法 Unicode 文本',
      }));
    }
  }

  const truncatedAt = TRUNCATION_MARKER_RE.exec(text);
  if (truncatedAt) {
    const pos = locate(text, truncatedAt.index);
    throw issueToError(createIssue({
      code: ErrorCode.TRUNCATED_INPUT,
      field: 'input',
      line: pos.line,
      column: pos.column,
      message: '检测到截断标记，拒绝解析不完整文档',
      value: truncatedAt[0],
    }));
  }

  if (text.trim().length === 0) {
    throw issueToError(createIssue({
      code: ErrorCode.EMPTY_INPUT,
      field: 'input',
      line: 1,
      column: 1,
      message: '输入为空或仅含空白字符',
    }));
  }

  const lines = text.split('\n');
  if (lines.length > limits.maxLines) {
    throw issueToError(createIssue({
      code: ErrorCode.INPUT_TOO_LARGE,
      field: 'input',
      line: limits.maxLines + 1,
      column: 1,
      message: `行数 ${lines.length} 超过上限 ${limits.maxLines}`,
    }));
  }
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].length > limits.maxLineLength) {
      throw issueToError(createIssue({
        code: ErrorCode.INPUT_TOO_LARGE,
        field: 'input',
        line: i + 1,
        column: limits.maxLineLength + 1,
        message: `第 ${i + 1} 行长度 ${lines[i].length} 超过上限 ${limits.maxLineLength}`,
      }));
    }
  }

  return {
    text,
    lines,
    warnings,
    byteLength: typeof raw === 'string' ? Buffer.byteLength(text, 'utf8') : raw.byteLength,
  };
}

/**
 * 截断提示片段用于错误信息。
 * @param {unknown} value
 * @returns {string | undefined}
 */
export function describeValue(value) {
  if (value === undefined || value === null) return undefined;
  const str = String(value);
  return str.length > 120 ? `${str.slice(0, 120)}…` : str;
}
