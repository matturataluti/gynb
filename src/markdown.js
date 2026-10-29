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
