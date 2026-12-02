import {
  type HTMLElement as ParsedElement,
  type Node as ParsedNode,
  parse,
  type TextNode,
} from "node-html-parser";

const WHITESPACE = /[\s\u00a0]+/g;

/** 页面文本统一压缩空白，卡片标题和简介都使用这份结果。 */
export function normalizeText(value: string): string {
  return value.replace(WHITESPACE, " ").trim();
}

/**
 * 逐节点收集文本，跳过 `<script>` 与 `<style>`。
 * 与 jsoup 的 `Element.text()` 语义一致；站点会把 `<style>`/`<script>` 内联进简介段落。
 */
function collectText(node: ParsedNode | ParsedElement): string {
  let out = "";
  for (const child of node.childNodes) {
    if (child.nodeType === 3) {
      out += (child as TextNode).rawText;
      continue;
    }
    if (child.nodeType !== 1) continue;
    const element = child as ParsedElement;
    const tag = (element.tagName ?? "").toLowerCase();
    if (tag === "script" || tag === "style") continue;
    if (tag === "br") {
      out += " ";
      continue;
    }
    out += collectText(element);
  }
  return out;
}

/** 对 node-html-parser 的轻量包装，保持插件内部使用的小型 DOM 接口。 */
export class HtmlElement {
  readonly node: ParsedElement;

  constructor(node: ParsedElement) {
    this.node = node;
  }

  get tag(): string {
    return (this.node.tagName ?? "").toLowerCase();
  }

  /** 全部后代文本，HTML 实体已解码，空白已压缩。 */
  get text(): string {
    return normalizeText(this.node.text ?? "");
  }

  /** 同 `text`，但忽略 `<script>`/`<style>` 内容，用于简介等正文段落。 */
  get cleanText(): string {
    return normalizeText(collectText(this.node));
  }

  get children(): HtmlElement[] {
    return this.node.children.map((child) => new HtmlElement(child));
  }

  get parent(): HtmlElement | null {
    const parent = this.node.parentNode;
    return parent && parent.nodeType === 1
      ? new HtmlElement(parent as ParsedElement)
      : null;
  }

  get nextElementSibling(): HtmlElement | null {
    const sibling = this.node.nextElementSibling;
    return sibling ? new HtmlElement(sibling) : null;
  }

  get previousElementSibling(): HtmlElement | null {
    const sibling = this.node.previousElementSibling;
    return sibling ? new HtmlElement(sibling) : null;
  }

  attr(name: string): string | undefined {
    return this.node.getAttribute(name);
  }

  hasClass(name: string): boolean {
    return this.node.classList.contains(name);
  }

  select(selector: string): HtmlElement[] {
    return this.node
      .querySelectorAll(selector)
      .map((element) => new HtmlElement(element));
  }

  selectFirst(selector: string): HtmlElement | null {
    const element = this.node.querySelector(selector);
    return element ? new HtmlElement(element) : null;
  }
}

export class HtmlDocument {
  /** 原始 HTML。详情页从整页源码里提取 `window.playInfo`。 */
  readonly source: string;
  readonly root: HtmlElement;

  constructor(source: string) {
    this.source = source;
    // 站点模板偶尔缺少闭合标签，交给解析器自动补齐。
    this.root = new HtmlElement(
      parse(source, {
        comment: false,
        parseNoneClosedTags: true,
      }),
    );
  }

  get body(): HtmlElement {
    return this.selectFirst("body") ?? this.root;
  }

  title(): string {
    return this.selectFirst("title")?.text ?? "";
  }

  select(selector: string): HtmlElement[] {
    return this.root.select(selector);
  }

  selectFirst(selector: string): HtmlElement | null {
    return this.root.selectFirst(selector);
  }
}

export function parseHtml(html: string): HtmlDocument {
  return new HtmlDocument(html);
}
