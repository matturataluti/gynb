/**
 * 统一的错误码与自定义错误对象。
 * 所有对外抛出的异常均为 ParseValidationError，禁止裸露 TypeError / URIError / RangeError。
 */

/** @type {Readonly<Record<string, string>>} */
export const ErrorCode = Object.freeze({
  // 输入与编码
  INPUT_TYPE: 'ERR_INPUT_TYPE',
  EMPTY_INPUT: 'ERR_EMPTY_INPUT',
  INPUT_TOO_LARGE: 'ERR_INPUT_TOO_LARGE',
  INVALID_ENCODING: 'ERR_INVALID_ENCODING',
  TRUNCATED_INPUT: 'ERR_TRUNCATED_INPUT',
  // Markdown 结构与标题
  UNCLOSED_HTML_BLOCK: 'ERR_UNCLOSED_HTML_BLOCK',
  UNCLOSED_FENCE: 'ERR_UNCLOSED_FENCE',
  HEADING_EMPTY: 'ERR_HEADING_EMPTY',
  HEADING_INVALID_LEVEL: 'ERR_HEADING_INVALID_LEVEL',
  HEADING_UNCLOSED: 'ERR_HEADING_UNCLOSED',
  // 字段与链接
  FIELD_EMPTY: 'ERR_FIELD_EMPTY',
  LINK_EMPTY_URL: 'ERR_LINK_EMPTY_URL',
  LINK_INVALID_URL: 'ERR_LINK_INVALID_URL',
  LINK_INVALID_SCHEME: 'ERR_LINK_INVALID_SCHEME',
  LINK_INVALID_HOST: 'ERR_LINK_INVALID_HOST',
  LINK_CREDENTIALS: 'ERR_LINK_CREDENTIALS',
  LINK_TOO_LONG: 'ERR_LINK_TOO_LONG',
  LINK_UNCLOSED: 'ERR_LINK_UNCLOSED',
  IMAGE_ALT_EMPTY: 'ERR_IMAGE_ALT_EMPTY',
  DOMAIN_EMPTY: 'ERR_DOMAIN_EMPTY',
  DOMAIN_INVALID: 'ERR_DOMAIN_INVALID',
  // 日期与行情/数值字段
  DATE_INVALID: 'ERR_DATE_INVALID',
  DATE_OUT_OF_RANGE: 'ERR_DATE_OUT_OF_RANGE',
  TIME_INVALID: 'ERR_TIME_INVALID',
  PERCENT_OUT_OF_RANGE: 'ERR_PERCENT_OUT_OF_RANGE',
  AMOUNT_OUT_OF_RANGE: 'ERR_AMOUNT_OUT_OF_RANGE',
  CODE_INVALID: 'ERR_CODE_INVALID',
  PRICE_OUT_OF_RANGE: 'ERR_PRICE_OUT_OF_RANGE',
  VOLUME_OUT_OF_RANGE: 'ERR_VOLUME_OUT_OF_RANGE',
  // 重复区块与聚合
  DUPLICATE_BLOCK: 'ERR_DUPLICATE_BLOCK',
  VALIDATION_FAILED: 'ERR_VALIDATION_FAILED',
  INTERNAL_ERROR: 'ERR_INTERNAL_ERROR',
});

/** @type {Readonly<Record<string, string>>} */
export const WarningCode = Object.freeze({
  OBFUSCATED_DOMAIN: 'WARN_OBFUSCATED_DOMAIN',
  HEADING_NESTING: 'WARN_HEADING_NESTING',
  IMAGE_ALT_PLACEHOLDER: 'WARN_IMAGE_ALT_PLACEHOLDER',
  DATE_RECOVERED: 'WARN_DATE_RECOVERED',
  DUPLICATE_LINE: 'WARN_DUPLICATE_LINE',
  ENCODING_NORMALIZED: 'WARN_ENCODING_NORMALIZED',
});

/**
 * 结构化校验问题（错误或警告）。
 * @typedef {object} Issue
 * @property {string} code
 * @property {'error' | 'warning'} severity
 * @property {string} field   字段路径，如 digest[0].sourceUrl
 * @property {number} line    1-based 行号
 * @property {number} column  1-based 列号
 * @property {string} message
 * @property {*} [value]      触发问题的原始片段（截断至 120 字符）
 */

/**
 * 创建结构化问题描述符。
 * @param {object} input
 * @returns {Issue}
 */
export function createIssue({ code, field = 'document', line = 1, column = 1, message = '', severity = 'error', value }) {
  const safeValue = typeof value === 'string' && value.length > 120 ? `${value.slice(0, 120)}…` : value;
  return {
    code,
    severity,
    field,
    line: Number.isInteger(line) && line > 0 ? line : 1,
    column: Number.isInteger(column) && column > 0 ? column : 1,
    message: message || code,
    ...(safeValue === undefined ? {} : { value: safeValue }),
  };
}

/** 将问题转换为可抛出的自定义错误对象。 */
export function issueToError(issue) {
  return new ParseValidationError({
    code: issue.code,
    field: issue.field,
    line: issue.line,
    column: issue.column,
    message: issue.message,
    details: issue.value,
  });
}

/**
 * 带字段位置与错误码的自定义错误。
 */
export class ParseValidationError extends Error {
  /**
   * @param {object} options
   * @param {string} options.code
   * @param {string} [options.field]
   * @param {number} [options.line]
   * @param {number} [options.column]
   * @param {string} [options.message]
   * @param {*} [options.details]
   * @param {Issue[]} [options.errors]
   * @param {unknown} [options.cause]
   */
  constructor({ code, field = 'document', line = 1, column = 1, message = '', details, errors, cause } = {}) {
    const location = `${line}:${column}`;
    const headline = `[${code}] ${field} (${location}): ${message || code}`;
    super(errors && errors.length > 0 ? `${headline} — 共 ${errors.length} 处校验失败` : headline, cause === undefined ? undefined : { cause });
    this.name = 'ParseValidationError';
    this.code = code;
    this.field = field;
    this.line = line;
    this.column = column;
    this.details = details;
    this.errors = errors ? Object.freeze([...errors]) : Object.freeze([]);
  }

  /** 便于日志/API 序列化。 */
  toJSON() {
    return {
      name: this.name,
      code: this.code,
      field: this.field,
      line: this.line,
      column: this.column,
      message: this.message,
      ...(this.details === undefined ? {} : { details: this.details }),
      ...(this.errors.length > 0 ? { errors: this.errors } : {}),
    };
  }
}

/** 聚合多个校验问题为单个自定义异常。 */
export function aggregateErrors(issues, { code = ErrorCode.VALIDATION_FAILED } = {}) {
  return new ParseValidationError({
    code,
    field: issues[0]?.field ?? 'document',
    line: issues[0]?.line ?? 1,
    column: issues[0]?.column ?? 1,
    message: issues[0]?.message ?? '文档未通过校验',
    errors: issues,
  });
}

/**
 * 将任意底层异常包装为 ParseValidationError，杜绝原始异常外泄。
 * @param {unknown} error
 * @param {object} context
 * @returns {ParseValidationError}
 */
export function toParseValidationError(error, context = {}) {
  if (error instanceof ParseValidationError) return error;
  return new ParseValidationError({
    code: ErrorCode.INTERNAL_ERROR,
    field: context.field ?? 'document',
    line: context.line ?? 1,
    column: context.column ?? 1,
    message: error instanceof Error ? error.message : String(error),
    cause: error,
  });
}
