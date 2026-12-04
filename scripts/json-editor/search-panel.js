/** @file 编辑器顶部的查找与替换面板，保留原文、撤销历史和只读约束。 */
import {StateEffect, StateField, EditorState, Prec} from '@codemirror/state';
import {EditorView, keymap, runScopeHandlers} from '@codemirror/view';
import {search, SearchQuery, getSearchQuery, setSearchQuery, openSearchPanel, closeSearchPanel,
  findNext, findPrevious, replaceNext, replaceAll, selectMatches} from '@codemirror/search';

/** 面板模式、搜索范围与排除条目保存在各自文档状态中。 */
const configure = StateEffect.define();
const options = StateField.define({
  /** @return {Object} 默认查找配置。 */
  create() { return {replace: false, scope: null, excluded: []}; },
  /**
   * 文档编辑时映射搜索边界，应用面板选项。
   * @param {Object} value 当前配置。
   * @param {Transaction} tr 编辑事务。
   * @return {Object} 更新后的配置。
   */
  update(value, tr) {
    if (tr.docChanged) {
      value = {...value, scope: value.scope && {from: tr.changes.mapPos(value.scope.from, -1), to: tr.changes.mapPos(value.scope.to, 1)},
        excluded: value.excluded.filter(range => !tr.changes.touchesRange(range.from, range.to))
          .map(range => ({from: tr.changes.mapPos(range.from, 1), to: tr.changes.mapPos(range.to, -1)}))};
    }
    for (const effect of tr.effects) if (effect.is(configure)) value = {...value, ...effect.value};
    return value;
  }
});

/** 搜索栏内使用的单色线形图标。 */
const paths = {
  chevron: 'm7 4 6 6-6 6', search: 'M8.5 3a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11m4 10 4 4',
  up: 'm5 9 5-5 5 5M10 4v12', down: 'm5 11 5 5 5-5M10 4v12',
  close: 'm5 5 10 10M15 5 5 15', multiline: 'M3 5h14M3 9h11a3 3 0 0 1 0 6H5m3-3-3 3 3 3',
  filter: 'M3 4h14l-5 6v6l-4-2v-4Z'
};

/**
 * 创建无 HTML 插值的按钮，图标与辅助技术名称分离。
 * @param {string} label 按钮名称与提示。
 * @param {string} symbol 图标标识或短文本。
 * @param {Function} action 点击操作。
 * @return {HTMLButtonElement} 按钮节点。
 */
function button(label, symbol, action) {
  const node = document.createElement('button');
  node.type = 'button'; node.className = 'ide-search-icon'; node.title = label; node.setAttribute('aria-label', label);
  if (paths[symbol]) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 20 20'); svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path'); path.setAttribute('d', paths[symbol]);
    svg.append(path); node.append(svg);
  } else node.textContent = symbol;
  node.addEventListener('click', action); return node;
}

/**
 * 创建面板布局节点。
 * @param {string} className 样式类。
 * @param {...Node} children 子节点。
 * @return {HTMLDivElement} 布局节点。
 */
function row(className, ...children) {
  const node = document.createElement('div'); node.className = className; node.append(...children); return node;
}

/**
 * 打开指定模式，并将输入焦点交给查找字段。
 * @param {EditorView} view 编辑器。
 * @param {boolean} replace 是否展开替换。
 * @return {boolean} 快捷键已处理。
 */
export function openSearch(view, replace) {
  const previous = getSearchQuery(view.state), selected = view.state.selection.main;
  const panelFocused = view.dom.querySelector('.ide-search')?.contains(view.root.activeElement);
  const selectedText = !panelFocused && !selected.empty && selected.to - selected.from < 1000 ? view.state.sliceDoc(selected.from, selected.to) : '';
  view.dispatch({effects: configure.of({replace})});
  openSearchPanel(view);
  const text = selectedText || previous.search;
  const searchText = selectedText && previous.regexp ? selectedText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : text;
  view.dispatch({effects: [configure.of(searchText === previous.search ? {} : {excluded: []}),
    setSearchQuery.of(new SearchQuery({...previous, search: searchText, literal: true,
      test: (_match, state, from, to) => eligible(state, from, to)}))]});
  return true;
}

/**
 * 判断匹配是否位于选定范围内且未被用户排除。
 * @param {EditorState} state 文档状态。
 * @param {number} from 匹配起点。
 * @param {number} to 匹配终点。
 * @return {boolean} 是否纳入搜索结果。
 */
function eligible(state, from, to) {
  const config = state.field(options);
  return (!config.scope || from >= config.scope.from && to <= config.scope.to) &&
    !config.excluded.some(range => range.from === from && range.to === to);
}

/** 顶部查找栏，使用 CodeMirror 查询与替换引擎处理正则和撤销。 */
class SearchPanel {
  /**
   * 构建单行查找栏及可展开的替换行。
   * @param {EditorView} view 编辑视图。
   */
  constructor(view) {
    this.view = view; this.query = getSearchQuery(view.state); this.matches = []; this.preserve = false;
    this.initialSelection = view.state.selection.main; this.top = true;
    this.searchField = this.field('查找', 'search'); this.searchField.setAttribute('main-field', 'true');
    this.replaceField = this.field('替换为', 'replace');
    this.searchField.value = this.query.search; this.replaceField.value = this.query.replace;
    this.toggle = button('展开替换（Ctrl+H）', 'chevron', () => view.dispatch({effects: configure.of({replace: !view.state.field(options).replace})}));
    this.caseButton = this.option('区分大小写', 'Cc', 'caseSensitive');
    this.wordButton = this.option('全词匹配', 'W', 'wholeWord');
    this.regexButton = this.option('正则表达式', '.*', 'regexp');
    this.scopeButton = button('仅在选区中查找', 'filter', () => {
      const active = view.state.field(options).scope;
      const selection = view.state.selection.main.empty ? this.initialSelection : view.state.selection.main;
      if (!active && selection.empty) return;
      this.commit({scope: active ? null : {from: selection.from, to: selection.to}, excluded: []});
    });
    this.count = document.createElement('span'); this.count.className = 'ide-search-count'; this.count.setAttribute('role', 'status');
    this.previous = button('上一个结果（Shift+Enter）', 'up', () => findPrevious(view));
    this.next = button('下一个结果（Enter）', 'down', () => findNext(view));
    this.close = button('关闭查找（Esc）', 'close', () => closeSearchPanel(view));
    this.preserveButton = button('保留大小写', 'Aᵃ', () => { this.preserve = !this.preserve; this.refresh(); });
    this.replaceButton = button('替换当前结果（Alt+P）', '替换', () => this.replace(false));
    this.allButton = button('全部替换（Alt+A）', '全部替换', () => this.replace(true));
    this.excludeButton = button('排除当前结果（Alt+L）', '排除', () => this.exclude());
    for (const control of [this.replaceButton, this.allButton, this.excludeButton]) control.className = 'ide-search-action';
    this.more = document.createElement('details'); this.more.className = 'ide-search-more';
    const summary = document.createElement('summary'); summary.setAttribute('aria-label', '更多查找操作'); summary.title = '更多查找操作'; summary.textContent = '⋮';
    const select = button('选中全部匹配', '选中全部匹配', () => { selectMatches(view); this.more.open = false; view.focus(); });
    const reset = button('清除排除项', '清除排除项', () => { this.commit({excluded: []}); this.more.open = false; });
    this.more.append(summary, row('ide-search-menu', select, reset));
    this.replaceRow = row('ide-search-row ide-replace-row', row('ide-search-spacer'),
      row('ide-search-field', this.searchGlyph(), this.replaceField, this.multiline(this.replaceField), this.preserveButton),
      row('ide-search-actions', this.replaceButton, this.allButton, this.excludeButton));
    this.dom = row('cm-search ide-search', row('ide-search-row', this.toggle,
      row('ide-search-field', this.searchGlyph(), this.searchField, this.multiline(this.searchField), this.caseButton, this.wordButton, this.regexButton),
      row('ide-search-tools', this.count, this.previous, this.next, this.scopeButton, this.more), this.close), this.replaceRow);
    this.dom.setAttribute('role', 'search'); this.dom.setAttribute('aria-label', 'JSON 查找与替换');
    this.dom.addEventListener('keydown', event => this.keydown(event));
    this.refresh(true);
  }

  /** @return {HTMLElement} 搜索字段的装饰图标。 */
  searchGlyph() {
    const node = button('搜索', 'search', () => {}); node.disabled = true; node.tabIndex = -1;
    node.removeAttribute('title'); node.setAttribute('aria-hidden', 'true'); return node;
  }

  /**
   * 创建支持显式插入换行的搜索输入框。
   * @param {string} label 可访问名称。
   * @param {string} name 字段名称。
   * @return {HTMLTextAreaElement} 输入框。
   */
  field(label, name) {
    const input = document.createElement('textarea'); input.rows = 1; input.name = name;
    input.placeholder = label; input.setAttribute('aria-label', label); input.spellcheck = false;
    input.addEventListener('input', () => { this.commit(name === 'search' ? {excluded: []} : {}); if (name === 'search') this.selectInitial(); });
    return input;
  }

  /**
   * 创建字段多行展开开关，实际换行用 Ctrl+Enter 输入。
   * @param {HTMLTextAreaElement} field 字段。
   * @return {HTMLButtonElement} 开关。
   */
  multiline(field) {
    const control = button('多行输入（Ctrl+Enter 换行）', 'multiline', () => {
      field.rows = field.rows === 1 ? 3 : 1; control.setAttribute('aria-pressed', String(field.rows > 1)); field.focus(); this.view.requestMeasure();
    }); control.setAttribute('aria-pressed', 'false'); return control;
  }

  /**
   * 创建与查询选项绑定的图标开关。
   * @param {string} label 选项名称。
   * @param {string} symbol 短标识。
   * @param {string} key 查询属性。
   * @return {HTMLButtonElement} 开关。
   */
  option(label, symbol, key) {
    return button(label, symbol, () => { this.query = new SearchQuery({...this.query, [key]: !this.query[key]}); this.commit({excluded: []}); this.selectInitial(); });
  }

  /**
   * 同步查询及范围；筛选器从当前文档状态读取映射后的范围。
   * @param {Object} extra 需要更新的范围配置。
   */
  commit(extra = {}) {
    this.view.dispatch({effects: [configure.of(extra), setSearchQuery.of(new SearchQuery({...this.query,
      search: this.searchField.value, replace: this.replaceField.value, literal: true,
      test: (_match, state, from, to) => eligible(state, from, to)}))]});
  }

  /** 选中光标附近的首个结果，不将输入焦点从查找字段移走。 */
  selectInitial() {
    const anchor = this.view.state.selection.main.from;
    const match = this.matches.find(item => item.from >= anchor) || this.matches[0];
    if (match) this.view.dispatch({selection: {anchor: match.from, head: match.to}, effects: EditorView.scrollIntoView(match.from, {y: 'center'}), userEvent: 'select.search'});
  }

  /**
   * 逐项或批量替换，保留大小写仅用于普通文本查询。
   * @param {boolean} all 是否替换全部匹配。
   */
  replace(all) {
    if (this.view.state.readOnly || !this.query.valid || !this.matches.length) return;
    if (!this.preserve || this.query.regexp) { (all ? replaceAll : replaceNext)(this.view); return; }
    const current = this.view.state.selection.main;
    const selected = this.matches.find(item => item.from === current.from && item.to === current.to);
    if (!all && !selected) { this.selectInitial(); return; }
    const changes = (all ? this.matches : [selected]).filter(match => match.precise !== false).map(match => {
      const source = this.view.state.sliceDoc(match.from, match.to); let insert = this.replaceField.value;
      if (source.toUpperCase() !== source.toLowerCase()) {
        if (source === source.toUpperCase()) insert = insert.toUpperCase();
        else if (source === source.toLowerCase()) insert = insert.toLowerCase();
        else if (source[0] === source[0].toUpperCase() && source.slice(1) === source.slice(1).toLowerCase()) insert = insert.charAt(0).toUpperCase() + insert.slice(1).toLowerCase();
      }
      return {from: match.from, to: match.to, insert};
    });
    this.view.dispatch({changes, userEvent: all ? 'input.replace.all' : 'input.replace'});
    if (!all) findNext(this.view);
  }

  /** 排除当前匹配，并跳转到下一项；全部替换沿用排除范围。 */
  exclude() {
    const current = this.view.state.selection.main;
    if (!this.matches.some(item => item.from === current.from && item.to === current.to)) { this.selectInitial(); return; }
    this.commit({excluded: [...this.view.state.field(options).excluded, {from: current.from, to: current.to}]});
    findNext(this.view);
  }

  /**
   * 处理面板快捷键，避免触发浏览器查找或历史记录。
   * @param {KeyboardEvent} event 键盘事件。
   */
  keydown(event) {
    if (event.isComposing) return;
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && event.target instanceof HTMLTextAreaElement) {
      const field = event.target; field.setRangeText('\n', field.selectionStart, field.selectionEnd, 'end'); field.rows = Math.max(3, field.rows);
      field.dispatchEvent(new Event('input')); this.view.requestMeasure(); event.preventDefault(); return;
    }
    if (event.altKey && ['p', 'a', 'l'].includes(event.key.toLowerCase()) && this.view.state.field(options).replace) {
      event.preventDefault(); if (event.key.toLowerCase() === 'l') this.exclude(); else this.replace(event.key.toLowerCase() === 'a'); return;
    }
    if (runScopeHandlers(this.view, event, 'search-panel')) { event.preventDefault(); event.stopPropagation(); }
    else if (event.key === 'Enter') { event.preventDefault(); event.target === this.replaceField ? this.replace(false) : (event.shiftKey ? findPrevious : findNext)(this.view); }
  }

  /**
   * 更新结果计数与控件状态，光标移动时复用已扫描结果。
   * @param {boolean} scan 是否重新扫描匹配。
   */
  refresh(scan = false) {
    const state = this.view.state, config = state.field(options);
    if (scan) {
      this.matches = [];
      if (this.query.valid) for (const match of this.query.getCursor(state)) this.matches.push(match);
    }
    const selected = state.selection.main;
    const index = this.matches.findIndex(item => item.from === selected.from && item.to === selected.to);
    const invalid = this.query.search && !this.query.valid;
    this.count.textContent = invalid ? '正则表达式无效' : (index >= 0 ? `${index + 1} / ${this.matches.length}` : `${this.matches.length} 个结果`);
    this.searchField.setAttribute('aria-invalid', String(Boolean(invalid)));
    this.count.classList.toggle('is-error', Boolean(invalid));
    for (const [control, pressed] of [[this.caseButton, this.query.caseSensitive], [this.wordButton, this.query.wholeWord],
      [this.regexButton, this.query.regexp], [this.scopeButton, Boolean(config.scope)], [this.preserveButton, this.preserve]]) control.setAttribute('aria-pressed', String(pressed));
    this.scopeButton.disabled = !config.scope && state.selection.main.empty && this.initialSelection.empty;
    this.preserveButton.disabled = this.query.regexp || state.readOnly;
    this.previous.disabled = this.next.disabled = !this.matches.length;
    this.replaceButton.disabled = this.allButton.disabled = state.readOnly || !this.matches.length;
    this.excludeButton.disabled = !this.matches.length;
    this.replaceField.disabled = state.readOnly;
    this.replaceField.placeholder = state.readOnly ? '只读文档' : '替换为';
    this.toggle.setAttribute('aria-expanded', String(config.replace));
    this.toggle.title = config.replace ? '收起替换' : '展开替换（Ctrl+H）';
    this.replaceRow.hidden = !config.replace;
  }

  /**
   * 跟随文档与查询变化刷新面板，不在更新回调中派发嵌套事务。
   * @param {ViewUpdate} update 编辑器更新。
   */
  update(update) {
    if (update.docChanged) this.initialSelection = this.initialSelection.map(update.changes);
    const next = getSearchQuery(update.state), changed = !next.eq(this.query);
    this.query = next;
    if (this.searchField.value !== next.search) this.searchField.value = next.search;
    if (this.replaceField.value !== next.replace) this.replaceField.value = next.replace;
    this.refresh(changed || update.docChanged);
  }

  /** 挂载时将焦点移入搜索字段。 */
  mount() { this.searchField.focus(); this.searchField.select(); }
}

/** 自定义顶部面板及优先于默认编辑命令的查找替换快捷键。 */
export const ideSearch = [options, EditorState.allowMultipleSelections.of(true), search({top: true, literal: true, createPanel: view => new SearchPanel(view)}),
  Prec.highest(keymap.of([
    {key: 'Mod-f', run: view => openSearch(view, false), scope: 'editor search-panel', preventDefault: true},
    {key: 'Mod-h', run: view => openSearch(view, true), scope: 'editor search-panel', preventDefault: true}
  ]))];

