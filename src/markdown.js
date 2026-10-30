/**
 * Markdown 结构与字段校验。
 * 逐行扫描，产出带行/列/字段路径与错误码的结构化 Issue；不依赖第三方解析器。
 */

import { ErrorCode, WarningCode, createIssue } from './errors.js';
import { locate } from './input.js';
import { validateDateTime, validateDomain, validateNumeric, validateUrl, describeValue } from './fields.js';

const VOID_HTML_TAGS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'source', 'area', 'base', 'col', 'embed', 'param', 'track', 'wbr']);
const HTML_TAG_RE = /<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g;
const HEADING_RE = /^(#{1,6})\s*(.*)$/;
const HTML_HEADING_RE = /<h([1-9])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi;
const FENCE_RE = /^\s*(`{3,}|~{3,})(.*)$/;
const FIELD_RE = /^(?:\|\s*)?(原标题|简介|原文链接|更新时间|来源|标题|代码|价格|涨跌幅|成交量|成交额)\s*[:：]\s*(.*)$/;
const DOMAIN_FIELD_RE = /(?:✅网|官网|网址|域名|信誉平台)\s*[:：]\s*([^\s✅]+)/g;
const PERCENT_RE = /(\d+(?:\.\d+)?)\s*%/g;
const QUOTE_FIELD_RE = /(?:价格|现价|收盘价|开盘价|涨跌幅|成交量|成交额|代码|胜率)\s*[:：]\s*([+-]?\d+(?:\.\d+)?)/g;

/** 默认结构校验选项。 */
export const DEFAULT_VALIDATION_OPTIONS = Object.freeze({
  allowDuplicates: false,
  minDuplicateLength: 24,
  maxDuplicateBlocks: 0,
  requireDigestSourceUrl: true,
  strictEncoding: true,
  limits: undefined,
});

/**
 * 检测并校验 HTML 标签闭合（跨行栈）。
 * @param {string[]} lines
 * @param {import('./errors.js').Issue[]} issues
 * @param {boolean} inFence
 */
function checkHtmlTags(lines, issues, inFence) {
  const stack = [];
  for (let i = 0; i < lines.length; i++) {
    if (inFence[i]) continue;
    const line = lines[i];
    HTML_TAG_RE.lastIndex = 0;
    let match;
    while ((match = HTML_TAG_RE.exec(line)) !== null) {
      const tagText = match[0];
      const name = match[1].toLowerCase();
      const column = match.index + 1;
      if (VOID_HTML_TAGS.has(name) || tagText.endsWith('/>')) continue;
      if (tagText.startsWith('</')) {
        if (stack.length === 0) {
          issues.push(createIssue({
            code: ErrorCode.UNCLOSED_HTML_BLOCK,
            field: 'document.html',
            line: i + 1,
            column,
            message: `多余的闭合标签 </${name}>`,
            value: tagText,
          }));
        } else {
          const top = stack.pop();
          if (top.name !== name) {
            issues.push(createIssue({
              code: ErrorCode.UNCLOSED_HTML_BLOCK,
              field: 'document.html',
              line: i + 1,
              column,
              message: `HTML 标签嵌套不匹配：期望 </${top.name}>，实际 </${name}>`,
              value: tagText,
            }));
          }
        }
      } else if (name === 'h1' || /^h[1-6]$/.test(name)) {
        stack.push({ name, line: i + 1, column });
      } else {
        // 非标题 HTML 标签同样入栈，确保 <strong> 等成对闭合。
        stack.push({ name, line: i + 1, column });
      }
    }
  }
  for (const open of stack) {
    issues.push(createIssue({
      code: ErrorCode.UNCLOSED_HTML_BLOCK,
      field: 'document.html',
      line: open.line,
      column: open.column,
      message: `HTML 标签 <${open.name}> 未闭合（文档可能被截断）`,
    }));
  }
}

/**
 * 校验行内 Markdown 链接与图片。
 * @param {string} line
 * @param {number} lineNo
 * @param {string[]} collectedUrls
 * @param {import('./errors.js').Issue[]} issues
 */
function checkInlineLinks(line, lineNo, collectedUrls, issues) {
  let i = 0;
  while (i < line.length) {
    if (line[i] === '\\') {
      i += 2;
      continue;
    }
    if (line[i] === '`') {
      const end = line.indexOf('`', i + 1);
      i = end === -1 ? line.length : end + 1;
      continue;
    }
    if (line[i] !== '[') {
      i++;
      continue;
    }
    const isImage = i > 0 && line[i - 1] === '!';
    const openBracket = i;
    let depth = 1;
    let j = i + 1;
    while (j < line.length && depth > 0) {
      if (line[j] === '\\') { j += 2; continue; }
      if (line[j] === '[') depth++;
      else if (line[j] === ']') depth--;
      if (depth > 0) j++;
    }
    if (depth > 0) {
      issues.push(createIssue({
        code: ErrorCode.LINK_UNCLOSED,
        field: isImage ? 'document.images' : 'document.links',
        line: lineNo,
        column: openBracket + 1,
        message: '未闭合的方括号，链接或图片可能被截断',
        value: describeValue(line.slice(openBracket)),
      }));
      return;
    }
    const label = line.slice(openBracket + 1, j);
    const afterBracket = j + 1;
    if (line[afterBracket] !== '(') {
      i = afterBracket;
      continue;
    }
    let parenDepth = 1;
    let k = afterBracket + 1;
    while (k < line.length && parenDepth > 0) {
      if (line[k] === '\\') { k += 2; continue; }
      if (line[k] === '(') parenDepth++;
      else if (line[k] === ')') parenDepth--;
      if (parenDepth > 0) k++;
    }
    if (parenDepth > 0) {
      issues.push(createIssue({
        code: ErrorCode.LINK_UNCLOSED,
        field: isImage ? 'document.images' : 'document.links',
        line: lineNo,
        column: afterBracket + 1,
        message: '未闭合的圆括号，链接目标缺失或被截断',
        value: describeValue(line.slice(openBracket)),
      }));
      return;
    }
    const target = line.slice(afterBracket + 1, k).trim();
    const field = isImage ? `document.images[${collectedUrls.length}]` : `document.links[${collectedUrls.length}]`;
    const column = afterBracket + 2;
    collectedUrls.push(target);

    if (isImage && (!label.trim() || label.trim() === '{}')) {
      issues.push(createIssue({
        code: WarningCode.IMAGE_ALT_PLACEHOLDER,
        severity: 'warning',
        field: `${field}.alt`,
        line: lineNo,
        column: openBracket + 2,
        message: '图片替代文本为空或占位符 {}',
        value: label,
      }));
    }
    if (!isImage && !label.trim()) {
      issues.push(createIssue({
        code: ErrorCode.FIELD_EMPTY,
        field: `${field}.label`,
        line: lineNo,
        column: openBracket + 2,
        message: '链接文本为空',
      }));
    }
    issues.push(...validateUrl(target, { field: `${field}.url`, line: lineNo, column }));
    i = k + 1;
  }
}

/**
 * 校验单个结构化字段行。
 * @returns {{ field: string, value: string, line: number, column: number } | null}
 */
function checkFieldLine(line, lineNo, issues, options) {
  const match = FIELD_RE.exec(line);
  if (!match) return null;
  const key = match[1];
  const value = match[2].trim();
  const column = match.index + 1;
  const fieldPath = `document.fields.${key}`;

  if (!value) {
    const emptyCode = key === '原文链接' && options.requireDigestSourceUrl
      ? ErrorCode.LINK_EMPTY_URL
      : ErrorCode.FIELD_EMPTY;
    issues.push(createIssue({
      code: emptyCode,
      field: fieldPath,
      line: lineNo,
      column,
      message: `字段「${key}」为空（截断或缺失）`,
    }));
    return { field: key, value, line: lineNo, column };
  }

  if (key === '更新时间' || key === '日期') {
    issues.push(...validateDateTime(value, { field: fieldPath, line: lineNo, column }));
  } else if (key === '原文链接') {
    issues.push(...validateUrl(value, { field: `${fieldPath}.url`, line: lineNo, column }));
  } else if (key === '代码') {
    issues.push(...validateNumeric(value, 'codeLength', { field: fieldPath, line: lineNo, column }));
  } else if (key === '价格' || key === '现价' || key === '收盘价' || key === '开盘价') {
    issues.push(...validateNumeric(value, 'price', { field: fieldPath, line: lineNo, column }));
  } else if (key === '涨跌幅') {
    issues.push(...validateNumeric(value.replace('%', ''), 'percent', { field: fieldPath, line: lineNo, column }));
  } else if (key === '成交量') {
    issues.push(...validateNumeric(value, 'volume', { field: fieldPath, line: lineNo, column }));
  } else if (key === '成交额') {
    issues.push(...validateNumeric(value, 'amount', { field: fieldPath, line: lineNo, column }));
  }
  return { field: key, value, line: lineNo, column };
}

/**
 * 校验行内百分比、行情字段与伪装域名。
 */
function checkInlineFields(line, lineNo, issues) {
  DOMAIN_FIELD_RE.lastIndex = 0;
  let match;
  while ((match = DOMAIN_FIELD_RE.exec(line)) !== null) {
    issues.push(...validateDomain(match[1], {
      field: `document.domains[${lineNo}]`,
      line: lineNo,
      column: match.index + 1,
    }));
  }
  PERCENT_RE.lastIndex = 0;
  while ((match = PERCENT_RE.exec(line)) !== null) {
    issues.push(...validateNumeric(match[1], 'percent', {
      field: `document.percent[${lineNo}]`,
      line: lineNo,
      column: match.index + 1,
    }));
  }
  QUOTE_FIELD_RE.lastIndex = 0;
  while ((match = QUOTE_FIELD_RE.exec(line)) !== null) {
    const kind = /代码/.test(match[0]) ? 'codeLength' : /成交量/.test(match[0]) ? 'volume'
      : /胜率/.test(match[0]) ? 'winRate' : 'price';
    issues.push(...validateNumeric(match[1], kind, {
      field: `document.quotes[${lineNo}]`,
      line: lineNo,
      column: match.index + 1,
    }));
  }
}

/**
 * 规范化文本用于重复区块检测：折叠空白、忽略首尾标点差异。
 */
function normalizeBlock(text) {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * 全量校验 Markdown 文档。
 * @param {string[]} lines
 * @param {Partial<typeof DEFAULT_VALIDATION_OPTIONS>} [options]
 * @returns {{ issues: import('./errors.js').Issue[], urls: string[], headings: object[], fields: object[] }}
 */
export function validateMarkdown(lines, options = {}) {
  const opts = { ...DEFAULT_VALIDATION_OPTIONS, ...options };
  /** @type {import('./errors.js').Issue[]} */
  const issues = [];
  const urls = [];
  const headings = [];
  const fields = [];
  const inFence = new Array(lines.length).fill(false);
  const seenBlocks = new Map();
  let duplicateCount = 0;
  let fenceChar = '';
  let fenceLen = 0;
  let fenceStart = -1;
  let lastHeadingLevel = 0;

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const line = lines[i];
    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (fenceStart === -1) {
        fenceChar = marker[0];
        fenceLen = marker.length;
        fenceStart = lineNo;
        inFence[i] = true;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        fenceStart = -1;
        inFence[i] = true;
      } else {
        inFence[i] = true;
      }
      continue;
    }
    if (fenceStart !== -1) {
      inFence[i] = true;
      continue;
    }

    // 标题校验：Markdown ATX 与 HTML <hN>
    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch && headingMatch[2].trim()) {
      const level = headingMatch[1].length;
      headings.push({ level, text: headingMatch[2].trim(), line: lineNo, column: 1 });
      if (level > lastHeadingLevel + 1 && lastHeadingLevel > 0) {
        issues.push(createIssue({
          code: WarningCode.HEADING_NESTING,
          severity: 'warning',
          field: `document.headings[${headings.length - 1}]`,
          line: lineNo,
          column: 1,
          message: `标题层级从 h${lastHeadingLevel} 跳至 h${level}`,
        }));
      }
      lastHeadingLevel = level;
    } else if (headingMatch) {
      issues.push(createIssue({
        code: ErrorCode.HEADING_EMPTY,
        field: `document.headings[${headings.length}]`,
        line: lineNo,
        column: 1,
        message: '标题内容为空',
      }));
    }

    HTML_HEADING_RE.lastIndex = 0;
    let htmlHeading;
    while ((htmlHeading = HTML_HEADING_RE.exec(line)) !== null) {
      const level = Number(htmlHeading[1]);
      const content = htmlHeading[2].trim();
      if (!content) {
        issues.push(createIssue({
          code: ErrorCode.HEADING_EMPTY,
          field: 'document.html.heading',
          line: lineNo,
          column: htmlHeading.index + 1,
          message: 'HTML 标题内容为空',
        }));
        continue;
      }
      if (level > 6) {
        issues.push(createIssue({
          code: ErrorCode.HEADING_INVALID_LEVEL,
          field: 'document.html.heading',
          line: lineNo,
          column: htmlHeading.index + 1,
          message: `HTML 标题层级 h${level} 超出 h1-h6 范围`,
        }));
      }
      headings.push({ level, text: content, line: lineNo, column: htmlHeading.index + 1 });
    }

    checkInlineLinks(line, lineNo, urls, issues);
    const field = checkFieldLine(line, lineNo, issues, opts);
    if (field) fields.push(field);
    checkInlineFields(line, lineNo, issues);

    // 重复区块检测：仅对足够长的非空行进行规范化比对，忽略短行和纯符号。
    const key = normalizeBlock(line);
    if (key.length >= opts.minDuplicateLength) {
      const first = seenBlocks.get(key);
      if (first !== undefined) {
        duplicateCount++;
        issues.push(createIssue({
          code: opts.allowDuplicates ? WarningCode.DUPLICATE_LINE : ErrorCode.DUPLICATE_BLOCK,
          severity: opts.allowDuplicates ? 'warning' : 'error',
          field: `document.blocks[${i}]`,
          line: lineNo,
          column: 1,
          message: `重复区块，与第 ${first} 行内容相同`,
          value: describeValue(line),
        }));
      } else {
        seenBlocks.set(key, lineNo);
      }
    }
  }

  if (fenceStart !== -1) {
    issues.push(createIssue({
      code: ErrorCode.UNCLOSED_FENCE,
      field: 'document.fence',
      line: fenceStart,
      column: 1,
      message: '代码围栏未闭合（文档可能被截断）',
    }));
  }
  checkHtmlTags(lines, issues, inFence);

  if (opts.maxDuplicateBlocks > 0 && duplicateCount > opts.maxDuplicateBlocks) {
    issues.push(createIssue({
      code: ErrorCode.DUPLICATE_BLOCK,
      field: 'document',
      line: lines.length,
      column: 1,
      message: `重复区块总数 ${duplicateCount} 超过上限 ${opts.maxDuplicateBlocks}`,
    }));
  }

  return { issues, urls, headings, fields };
}

/**
 * 按行号定位周围文本，便于构造上下文相关的错误位置。
 * @param {string[]} lines
 * @param {number} line 1-based
 */
export function lineContext(lines, line) {
  return lines[Math.max(0, Math.min(line - 1, lines.length - 1))] ?? '';
}

export { locate };
