/**
 * 结构化字段校验：URL、域名、日期/时间、行情数值与百分比。
 * 校验函数返回 Issue[]，由调用方决定收集或快速失败。
 */

import { ErrorCode, WarningCode, createIssue } from './errors.js';
import { describeValue } from './input.js';

export const ALLOWED_SCHEMES = Object.freeze(['http:', 'https:']);
/** 行情/日期允许的时间区间（闭区间）。 */
export const DATE_BOUNDS = Object.freeze({
  min: '2000-01-01T00:00:00Z',
  max: '2100-12-31T23:59:59Z',
});
export const NUMERIC_BOUNDS = Object.freeze({
  percent: { min: 0, max: 100 },
  price: { min: 0, max: 1e9 },
  amount: { min: 0, max: 1e12 },
  volume: { min: 0, max: 1e15 },
  winRate: { min: 0, max: 100 },
  codeLength: { min: 1, max: 32 },
});

export const MAX_URL_LENGTH = 2048;

/** 全角字母数字与句号转为半角，用于识别伪装域名。 */
export function toHalfWidth(value) {
  return String(value).replace(/[\uFF01-\uFF5E]/g, (ch) => {
    const code = ch.charCodeAt(0) - 0xFEE0;
    return code >= 0x20 && code <= 0x7E ? String.fromCharCode(code) : ch;
  });
}

/** 去除 Unicode 组合下划线（如 J̅X̅.̅C̅C̅）与零宽字符。 */
export function stripObfuscation(value) {
  return String(value)
    .replace(/[\u0300-\u036F\uFE0F\u200B-\u200D\u2060]/g, '')
    .replace(/[ _]+/g, '');
}

/**
 * 校验 URL 字段。
 * @param {string | null | undefined} raw
 * @param {{ field: string, line: number, column: number, allowRelative?: boolean }} loc
 * @returns {import('./errors.js').Issue[]}
 */
export function validateUrl(raw, loc) {
  const issues = [];
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) {
    return [createIssue({
      code: ErrorCode.LINK_EMPTY_URL,
      field: loc.field,
      line: loc.line,
      column: loc.column,
      message: '链接地址为空（截断或缺失）',
    })];
  }
  if (value.length > MAX_URL_LENGTH) {
    return [createIssue({
      code: ErrorCode.LINK_TOO_LONG,
      field: loc.field,
      line: loc.line,
      column: loc.column,
      message: `链接长度 ${value.length} 超过上限 ${MAX_URL_LENGTH}`,
      value: describeValue(value),
    })];
  }
  if (/\s/.test(value)) {
    return [createIssue({
      code: ErrorCode.LINK_INVALID_URL,
      field: loc.field,
      line: loc.line,
      column: loc.column,
      message: '链接中包含空白字符',
      value: describeValue(value),
    })];
  }

  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return [createIssue({
      code: ErrorCode.LINK_INVALID_URL,
      field: loc.field,
      line: loc.line,
      column: loc.column,
      message: '链接不是合法 URI',
      value: describeValue(value),
    })];
  }

  if (!ALLOWED_SCHEMES.includes(parsed.protocol)) {
    return [createIssue({
      code: ErrorCode.LINK_INVALID_SCHEME,
      field: loc.field,
      line: loc.line,
      column: loc.column,
      message: `不支持的协议 ${parsed.protocol}，仅允许 ${ALLOWED_SCHEMES.join(' / ')}`,
      value: describeValue(value),
    })];
  }
  if (parsed.username || parsed.password) {
    return [createIssue({
      code: ErrorCode.LINK_CREDENTIALS,
      field: loc.field,
      line: loc.line,
      column: loc.column,
      message: '链接不允许包含用户名或密码',
      value: describeValue(value),
    })];
  }
  const hostIssue = validateDomain(parsed.hostname, { ...loc, field: `${loc.field}.host` });
  if (hostIssue.length > 0) return hostIssue;
  return issues;
}

/**
 * 校验域名（自动识别全角/组合线混淆并给出警告）。
 * @returns {import('./errors.js').Issue[]}
 */
export function validateDomain(raw, loc) {
  const half = toHalfWidth(stripObfuscation(String(raw ?? '').trim().toLowerCase()));
  if (!half) {
    return [createIssue({
      code: ErrorCode.DOMAIN_EMPTY,
      field: loc.field,
      line: loc.line,
      column: loc.column,
      message: '域名为空',
    })];
  }
  const issues = [];
  if (half !== String(raw ?? '').trim().toLowerCase()) {
    issues.push(createIssue({
      code: WarningCode.OBFUSCATED_DOMAIN,
      severity: 'warning',
      field: loc.field,
      line: loc.line,
      column: loc.column,
      message: `域名经过全角或组合字符混淆，规范化后为 ${half}`,
      value: describeValue(raw),
    }));
  }
  const hostRe = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
  const ipv4Re = /^(?:\d{1,3}\.){3}\d{1,3}$/;
  if (!hostRe.test(half) && !ipv4Re.test(half)) {
    issues.push(createIssue({
      code: ErrorCode.DOMAIN_INVALID,
      field: loc.field,
      line: loc.line,
      column: loc.column,
      message: '域名格式非法（须为合法主机名或 IPv4 地址）',
      value: describeValue(raw),
    }));
  } else if (ipv4Re.test(half) && half.split('.').some((part) => Number(part) > 255)) {
    issues.push(createIssue({
      code: ErrorCode.DOMAIN_INVALID,
      field: loc.field,
      line: loc.line,
      column: loc.column,
      message: 'IPv4 地址段超出 0-255 范围',
      value: describeValue(raw),
    }));
  }
  return issues;
}

/**
 * 校验日期与可选时间。格式：YYYY-MM-DD 或 YYYY-MM-DD HH:mm:ss。
 * @returns {import('./errors.js').Issue[]}
 */
export function validateDateTime(raw, loc) {
  const text = String(raw ?? '').trim();
  if (!text) {
    return [createIssue({
      code: ErrorCode.FIELD_EMPTY,
      field: loc.field,
      line: loc.line,
      column: loc.column,
      message: '日期字段为空',
    })];
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(text);
  if (!match) {
    return [createIssue({
      code: ErrorCode.DATE_INVALID,
      field: loc.field,
      line: loc.line,
      column: loc.column,
      message: '日期格式非法，应为 YYYY-MM-DD 或 YYYY-MM-DD HH:mm:ss',
      value: describeValue(raw),
    })];
  }
  const [, y, mo, d, h, mi, s] = match;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = h === undefined ? 0 : Number(h);
  const minute = mi === undefined ? 0 : Number(mi);
  const second = s === undefined ? 0 : Number(s);

  const dt = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  const validCalendar = dt.getUTCFullYear() === year
    && dt.getUTCMonth() === month - 1
    && dt.getUTCDate() === day
    && dt.getUTCHours() === hour
    && dt.getUTCMinutes() === minute
    && dt.getUTCSeconds() === second;
  if (!validCalendar) {
    return [createIssue({
      code: h === undefined ? ErrorCode.DATE_INVALID : ErrorCode.TIME_INVALID,
      field: loc.field,
      line: loc.line,
      column: loc.column,
      message: '日期或时间不存在（日历越界）',
      value: describeValue(raw),
    })];
  }
  const iso = dt.toISOString();
  if (iso < DATE_BOUNDS.min || iso.slice(0, 19) > DATE_BOUNDS.max.slice(0, 19)) {
    return [createIssue({
      code: ErrorCode.DATE_OUT_OF_RANGE,
      field: loc.field,
      line: loc.line,
      column: loc.column,
      message: `日期超出允许区间 ${DATE_BOUNDS.min} ~ ${DATE_BOUNDS.max}`,
      value: describeValue(raw),
    })];
  }
  return [];
}

/**
 * 校验数值字段（百分比、胜率、价格、金额、成交量、证券代码）。
 * @param {'percent' | 'winRate' | 'price' | 'amount' | 'volume' | 'codeLength'} kind
 * @returns {import('./errors.js').Issue[]}
 */
export function validateNumeric(raw, kind, loc) {
  const text = String(raw ?? '').trim();
  if (!text) {
    return [createIssue({
      code: ErrorCode.FIELD_EMPTY,
      field: loc.field,
      line: loc.line,
      column: loc.column,
      message: `${kind} 数值为空`,
    })];
  }
  const bounds = NUMERIC_BOUNDS[kind];
  if (!bounds) {
    throw new RangeError(`未知的校验类型: ${kind}`);
  }
  if (kind === 'codeLength') {
    if (!/^[A-Za-z0-9]{1,32}$/.test(text)) {
      return [createIssue({
        code: ErrorCode.CODE_INVALID,
        field: loc.field,
        line: loc.line,
        column: loc.column,
        message: '证券代码须为 1-32 位字母或数字',
        value: describeValue(raw),
      })];
    }
    return [];
  }
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text)) {
    return [createIssue({
      code: kind === 'percent' || kind === 'winRate'
        ? ErrorCode.PERCENT_OUT_OF_RANGE
        : kind === 'price' ? ErrorCode.PRICE_OUT_OF_RANGE
          : kind === 'volume' ? ErrorCode.VOLUME_OUT_OF_RANGE
            : ErrorCode.AMOUNT_OUT_OF_RANGE,
      field: loc.field,
      line: loc.line,
      column: loc.column,
      message: `${kind} 不是合法数值`,
      value: describeValue(raw),
    })];
  }
  const num = Number(text);
  if (!Number.isFinite(num) || num < bounds.min || num > bounds.max) {
    const code = kind === 'percent' || kind === 'winRate'
      ? ErrorCode.PERCENT_OUT_OF_RANGE
      : kind === 'price' ? ErrorCode.PRICE_OUT_OF_RANGE
        : kind === 'volume' ? ErrorCode.VOLUME_OUT_OF_RANGE
          : ErrorCode.AMOUNT_OUT_OF_RANGE;
    return [createIssue({
      code,
      field: loc.field,
      line: loc.line,
      column: loc.column,
      message: `${kind} 数值 ${text} 超出允许范围 [${bounds.min}, ${bounds.max}]`,
      value: describeValue(raw),
    })];
  }
  return [];
}
