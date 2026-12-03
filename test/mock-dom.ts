import type { DomField, DomQueries, DomQuery, DomRow } from "@plugscape/sdk";
import { type HTMLElement, parse, type TextNode } from "node-html-parser";

/** 与 `@plugscape/testing` 的 `MockNativeHandlers` 形状一致。 */
export type MockNativeHandlers = Record<
  string,
  (args: readonly unknown[]) => unknown
>;

/** jsoup `Element.text()` 语义：递归取文本，跳过 `<script>`/`<style>`，`<br>` 变成空格。 */
function textOf(element: HTMLElement): string {
  let out = "";
  for (const child of element.childNodes) {
    if (child.nodeType === 3) {
      out += (child as TextNode).rawText;
      continue;
    }
    if (child.nodeType !== 1) continue;
    const childElement = child as HTMLElement;
    const tag = (childElement.tagName ?? "").toLowerCase();
    if (tag === "script" || tag === "style") continue;
    if (tag === "br") {
      out += " ";
      continue;
    }
    out += textOf(childElement);
  }
  return out;
}

/** jsoup `Element.ownText()` 语义：只取直属文本节点。 */
function ownTextOf(element: HTMLElement): string {
  let out = "";
  for (const child of element.childNodes) {
    if (child.nodeType === 3) out += (child as TextNode).rawText;
  }
  return out;
}

function attrNames(field: DomField): string[] {
  if (field.read !== "attr" && field.read !== "absUrl") return [];
  return typeof field.attr === "string" ? [field.attr] : [...field.attr];
}

/** 按 `DomField` 的读取模式取值，属性支持多个候选名（取第一个非空值）。 */
function readField(
  scope: HTMLElement,
  field: DomField,
  baseUrl: string,
): string | null {
  const target = field.select ? scope.querySelector(field.select) : scope;
  if (!target) return null;
  switch (field.read) {
    case "text":
      return textOf(target);
    case "ownText":
      return ownTextOf(target);
    case "innerHtml":
      return target.innerHTML;
    case "outerHtml":
      return target.outerHTML;
    case "data":
      // 与 jsoup `Element.data()` 一致：script/style 的原始内容。
      return target.rawText;
    case "attr":
      for (const name of attrNames(field)) {
        const value = target.getAttribute(name);
        if (value) return value;
      }
      return null;
    case "absUrl":
      for (const name of attrNames(field)) {
        const value = target.getAttribute(name);
        if (value) return new URL(value, baseUrl).href;
      }
      return null;
  }
}

function runQuery(
  scope: HTMLElement,
  query: DomQuery,
  baseUrl: string,
): DomRow[] {
  const nodes = query.select ? scope.querySelectorAll(query.select) : [scope];
  const selected =
    query.limit === undefined ? nodes : nodes.slice(0, query.limit);
  return selected.map((node) => {
    const row: DomRow = {};
    for (const [key, field] of Object.entries(query.fields ?? {})) {
      row[key] = readField(node, field, baseUrl);
    }
    for (const [key, list] of Object.entries(query.lists ?? {})) {
      row[key] = runQuery(node, list, baseUrl);
    }
    return row;
  });
}

function decodeSource(source: unknown): string {
  if (typeof source === "string") return source;
  return new TextDecoder("utf-8").decode(source as Uint8Array);
}

/**
 * 测试用的宿主 DOM 桥。
 *
 * 真实宿主在 App 内解析 HTML；Node 没有等价能力，`@plugscape/testing`
 * 要求测试注入 `dom.*` 的实现，这里用 node-html-parser 模拟 jsoup 语义。
 */
export function createDomNative(): MockNativeHandlers {
  return {
    "dom.extract": (args) => {
      const source = decodeSource(args[0]);
      const queries = args[1] as DomQueries;
      const options = (args[2] ?? {}) as { baseUrl?: string };
      const root = parse(source);
      const result: Record<string, DomRow[]> = {};
      for (const [key, query] of Object.entries(queries)) {
        result[key] = runQuery(root, query, options.baseUrl ?? "");
      }
      return result;
    },
  };
}
