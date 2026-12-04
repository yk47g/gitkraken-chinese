/** @file 从 README 提取词表，为比较器构建和本地预览提供相同规则。 */
/** 文件、路径及本地服务接口。 */
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
/** 仓库及网页资源目录。 */
const root = path.resolve(__dirname, '..');
const docs = path.join(root, 'docs');

/**
 * 只提取统一译法和保留词，不读取人工参考列。
 * @param {string} markdown README 内容。
 * @return {{fixed: Array<Object>, keep: string[]}} 比较器词表。
 */
function parseRules(markdown) {
  const rules = {fixed: [], keep: []};
  let section = '';
  for (const line of markdown.split(/\r?\n/)) {
    if (/^#{1,3}\s/.test(line)) {
      section = line.trim() === '### 翻译：' ? 'fixed' : line.trim() === '### 保留，不作翻译：' ? 'keep' : '';
    }
    if (!section || !/^\|\s*\d+\s*\|/.test(line)) continue;
    const cells = line.trim().slice(1, -1).split(/(?<!\\)\|/).map(cell => cell.trim());
    if (!line.trim().endsWith('|') || cells.length !== (section === 'fixed' ? 4 : 3)) throw new Error('README 词表格式错误');
    const term = cells[1].replace(/（/g, ' (').replace(/）/g, ')');
    if (!term) throw new Error('README 术语不能为空');
    if (section === 'keep') rules.keep.push(term);
    else {
      const translation = cells[2].replace(/\[([^\]]+)\]\([^\s\[\]]+\)/g, '$1').trim();
      if (!translation || /~~/.test(translation)) throw new Error('README 统一译法为空或被划掉：' + term);
      rules.fixed.push({term, translation});
    }
  }
  if (!rules.fixed.length || !rules.keep.length) throw new Error('README 缺少翻译或保留词表');
  return rules;
}

/**
 * 为比较器源码附加当前 README 词表，不改动源码文件。
 * @return {string} 可直接加载的比较器脚本。
 */
function renderComparator() {
  const rules = parseRules(fs.readFileSync(path.join(root, 'README.md'), 'utf8'));
  return '/** README 自动生成的词表。 */\nconst COMPARATOR_RULES = ' +
    JSON.stringify(rules).replace(/</g, '\\u003c') + ';\n' + fs.readFileSync(path.join(docs, 'assets/js/comparator.js'), 'utf8');
}

/**
 * 将网页及 README 词表写入独立的发布目录。
 * @param {string} directory 输出目录。
 */
function build(directory) {
  const output = path.resolve(directory);
  if (output === root || output === docs || root.startsWith(output + path.sep) || output.startsWith(docs + path.sep)) throw new Error('不能覆盖源目录');
  const script = renderComparator();
  fs.cpSync(docs, output, {recursive: true});
  fs.writeFileSync(path.join(output, 'assets/js/comparator.js'), script);
}

/**
 * 提供本地预览，加载比较器时读取最新 README 词表。
 * @param {number} port 本机端口，零表示自动分配。
 * @return {http.Server} 预览服务。
 */
function serve(port = 0) {
  const server = http.createServer((request, response) => {
    try {
      const name = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      const file = path.resolve(docs, '.' + (name === '/' ? '/index.html' : name));
      if (!file.startsWith(docs + path.sep)) { response.writeHead(403).end(); return; }
      const content = name === '/assets/js/comparator.js' ? renderComparator() : fs.readFileSync(file);
      const types = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml'};
      response.writeHead(200, {'Content-Type': (types[path.extname(file)] || 'application/octet-stream') + '; charset=utf-8', 'Cache-Control': 'no-store'});
      response.end(content);
    } catch (error) {
      response.writeHead(error.code === 'ENOENT' ? 404 : 500).end('网页或 README 词表无法加载');
    }
  });
  server.listen(port, '127.0.0.1', () => process.stdout.write('http://127.0.0.1:' + server.address().port + '/\n'));
  return server;
}

module.exports = {parseRules, renderComparator, build, serve};
if (require.main === module) {
  if (process.argv[2] === '--serve') serve();
  else build(process.argv[2] || path.join(root, '临时文件/比较器构建'));
}
