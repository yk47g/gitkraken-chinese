/** @file JSON 编辑器：语法高亮、行号、定位及与页面原文的双向同步。 */
import {EditorState, Transaction} from '@codemirror/state';
import {EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, placeholder, Decoration, ViewPlugin} from '@codemirror/view';
import {HighlightStyle, syntaxHighlighting, bracketMatching, indentOnInput, syntaxTree, getIndentUnit} from '@codemirror/language';
import {defaultKeymap, history, historyKeymap, indentWithTab} from '@codemirror/commands';
import {searchKeymap, highlightSelectionMatches, closeSearchPanel} from '@codemirror/search';
import {json} from '@codemirror/lang-json';
import {tags} from '@lezer/highlight';
import {ideSearch, openSearch} from './search-panel.js';

/** Catppuccin Latte 词法颜色，使用蓝色键名、绿色字符串、桃色数字与紫色常量。 */
const colors = HighlightStyle.define([
  {tag: tags.propertyName, color: '#1e66f5'},
  {tag: tags.string, color: '#40a02b'},
  {tag: tags.number, color: '#fe640b'},
  {tag: [tags.bool, tags.null], color: '#8839ef'},
  {tag: [tags.punctuation, tags.bracket], color: '#7c7f93'}
]);

/**
 * 为可见 JSON 结构添加彩虹括号和缩进线，字符串内的括号不参与层级计算。
 * @param {EditorView} view 当前编辑视图。
 * @return {DecorationSet} 可见结构装饰。
 */
function structuralDecorations(view) {
  const ranges = [];
  const bracketPositions = new Set();
  const linePositions = new Set();
  const tree = syntaxTree(view.state);
  for (const visible of view.visibleRanges) {
    tree.iterate({from: visible.from, to: visible.to, enter(node) {
      if (!['{', '}', '[', ']'].includes(node.name) || bracketPositions.has(node.from)) return;
      bracketPositions.add(node.from);
      let depth = -1;
      for (let parent = node.node.parent; parent; parent = parent.parent) {
        if (parent.name === 'Object' || parent.name === 'Array') depth++;
      }
      ranges.push(Decoration.mark({class: 'cm-rainbow-bracket rainbow-depth-' + Math.max(0, depth) % 6}).range(node.from, node.to));
    }});
    let line = view.state.doc.lineAt(visible.from);
    while (line.from <= visible.to) {
      if (!linePositions.has(line.from)) {
        linePositions.add(line.from);
        let columns = 0;
        for (const character of line.text.match(/^[\t ]*/)[0]) {
          columns += character === '\t' ? view.state.tabSize - columns % view.state.tabSize : 1;
        }
        if (!line.text.trim()) {
          let depth = 0;
          for (let node = tree.resolveInner(line.from, 1); node; node = node.parent) {
            if (node.name === 'Object' || node.name === 'Array') depth++;
          }
          columns = Math.max(columns, depth * getIndentUnit(view.state));
        }
        if (columns) ranges.push(Decoration.line({class: 'cm-indent-guides', attributes: {
          style: `--indent-guide-width: ${columns}ch; --indent-step: ${getIndentUnit(view.state)}ch`
        }}).range(line.from));
      }
      if (line.number === view.state.doc.lines) break;
      line = view.state.doc.line(line.number + 1);
    }
  }
  return Decoration.set(ranges, true);
}

/** 可见范围及后台语法树更新后重新计算结构装饰，避免扫描或渲染整份文件。 */
const structureGuides = ViewPlugin.fromClass(class {
  /**
   * 初始化当前可见结构。
   * @param {EditorView} view 编辑视图。
   */
  constructor(view) { this.decorations = structuralDecorations(view); }
  /**
   * 文档、视口或语法解析结果变化时刷新结构。
   * @param {ViewUpdate} update 编辑器更新信息。
   */
  update(update) {
    if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
      this.decorations = structuralDecorations(update.view);
    }
  }
}, {decorations: value => value.decorations});

/**
 * 创建编辑器，不解析后重写 JSON，不改变未编辑的格式或转义。
 * @param {HTMLElement} parent 编辑器挂载节点。
 * @param {Function} onChange 输出 JSON 被用户编辑时的回调。
 * @return {Object} 同步文档、跳转行和销毁接口。
 */
export function create(parent, onChange) {
  let synchronizing = false;
  let readOnly = false;
  const states = new Map();
  let navigationFrame = 0;
  let navigationVersion = 0;

  /** 取消尚未完成的定位，避免连续点击或手动滚动时抢回视口。 */
  function cancelNavigation() {
    navigationVersion++;
    cancelAnimationFrame(navigationFrame);
    navigationFrame = 0;
    view.dom.classList.remove('cm-navigation-arrived');
  }

  /**
   * 为输出或只读原文创建独立状态与撤销历史，长行保留单行并横向滚动。
   * @param {string} value 文档原文。
   * @param {boolean} locked 是否只读。
   * @return {EditorState} 编辑器状态。
   */
  function makeState(value, locked) {
    return EditorState.create({doc: value, extensions: [
      json(), lineNumbers(), history(), drawSelection(), highlightActiveLine(), highlightActiveLineGutter(),
      bracketMatching(), indentOnInput(), highlightSelectionMatches({minSelectionLength: 2}),
      syntaxHighlighting(colors), structureGuides,
      EditorState.tabSize.of(2), ideSearch,
      EditorState.readOnly.of(locked), EditorView.editable.of(!locked),
      EditorView.editorAttributes.of(view => ({class: view.state.selection.ranges.some(range => !range.empty) ? 'cm-has-selection' : ''})),
      EditorView.contentAttributes.of({'aria-label': locked ? '旧版英文 JSON（只读）' : 'JSON 输出', spellcheck: 'false', tabindex: '0'}),
      placeholder('对比或翻译后的 JSON'),
      keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
      EditorView.updateListener.of(update => {
        if (update.docChanged) cancelNavigation();
        if (update.docChanged && !synchronizing && !readOnly) onChange(update.state.doc.toString());
      })
    ]});
  }

  const view = new EditorView({parent, state: makeState('', false)});
  for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown']) view.scrollDOM.addEventListener(event, cancelNavigation, {passive: true});
  return {
    /**
     * 同步外部内容，切换原文时保留输出侧的编辑历史。
     * @param {string} value 待显示原文。
     * @param {boolean} locked 是否只读。
     */
    show(value, locked) {
      synchronizing = true;
      try {
        if (locked !== readOnly) {
          cancelNavigation();
          states.set(readOnly, view.state);
          readOnly = locked;
          view.setState(states.get(locked) || makeState(value, locked));
        }
        const normalized = value.replace(/\r\n?/g, '\n');
        if (view.state.doc.toString() !== normalized) {
          view.dispatch({changes: {from: 0, to: view.state.doc.length, insert: normalized},
            annotations: Transaction.addToHistory.of(false)});
        }
      } finally {
        synchronizing = false;
      }
    },
    /**
     * 定位到行首；差异导航使用短时滚动动画和到达高亮，尊重减少动态效果设置。
     * @param {number} number 一基行号。
     * @param {boolean} animated 是否平滑滚动。
     */
    goToLine(number, animated = false) {
      cancelNavigation();
      const line = view.state.doc.line(Math.max(1, Math.min(number, view.state.doc.lines)));
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (!animated || reduced) {
        view.dispatch({selection: {anchor: line.from}, effects: EditorView.scrollIntoView(line.from, {y: 'center', x: 'start'})});
        view.focus();
        return;
      }
      const version = navigationVersion;
      view.dispatch({selection: {anchor: line.from}});
      view.focus();
      view.requestMeasure({
        /** @return {number} 将目标行居中所需的滚动位置。 */
        read() {
          if (version !== navigationVersion) return 0;
          const block = view.lineBlockAt(line.from), scroller = view.scrollDOM;
          return Math.max(0, Math.min(scroller.scrollHeight - scroller.clientHeight,
            scroller.scrollTop + view.documentTop + block.top - scroller.getBoundingClientRect().top - (scroller.clientHeight - block.height) / 2));
        },
        /**
         * 在测量完成后开始滚动，不在布局读取阶段写入样式。
         * @param {number} target 目标滚动位置。
         */
        write(target) {
          if (version !== navigationVersion) return;
          const scroller = view.scrollDOM, from = scroller.scrollTop, left = scroller.scrollLeft, started = performance.now();
          /**
           * 逐帧平滑移动，快速连续定位时由版本标记取消旧动画。
           * @param {number} now 当前帧时间。
           */
          function frame(now) {
            if (version !== navigationVersion) return;
            const progress = Math.min(1, (now - started) / 280), eased = 1 - (1 - progress) ** 3;
            scroller.scrollTop = from + (target - from) * eased;
            scroller.scrollLeft = left * (1 - eased);
            if (progress < 1) navigationFrame = requestAnimationFrame(frame);
            else { navigationFrame = 0; view.dom.classList.add('cm-navigation-arrived'); }
          }
          navigationFrame = requestAnimationFrame(frame);
        }
      });
    },
    /** 在全屏切换等容器尺寸变化后重新测量可见行与选区。 */
    measure() { view.requestMeasure(); },
    /**
     * 从编辑区标题或工具按钮打开查找替换。
     * @param {boolean} replace 是否展开替换行。
     */
    search(replace = false) { openSearch(view, replace); },
    /** 关闭查找栏，供编辑区标题和全屏容器统一响应 Esc。 */
    closeSearch() { closeSearchPanel(view); },
    /** 释放定位动画、编辑器 DOM、事件与观察器。 */
    destroy() {
      cancelNavigation();
      for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown']) view.scrollDOM.removeEventListener(event, cancelNavigation);
      view.destroy();
    }
  };
}
