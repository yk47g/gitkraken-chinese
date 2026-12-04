/** @file 将 README 意见征集部分同步到已有的术语讨论正文。 */
/** 文件和路径工具。 */
const fs = require('node:fs');
const path = require('node:path');

/**
 * 提取整个意见征集章节，仅去除加入讨论链接行和多余空行。
 * @param {string} readme README 原文。
 * @return {string} 讨论正文。
 */
function discussionBody(readme) {
  const section = readme.replace(/\r\n/g, '\n').match(/^## 意见征集[ \t]*\n[\s\S]*?(?=^## |$(?![\s\S]))/m)?.[0];
  const body = section?.replace(/^### \[加入讨论\]\(https:\/\/github\.com\/yk47g\/gitkraken-chinese\/discussions\/33\)[ \t]*\n/m, '')
    .replace(/\n(?:[ \t]*\n){2,}/g, '\n\n').trim();
  if (!body || !/^### 翻译：$/m.test(body) || !/^### 保留，不作翻译：$/m.test(body) || !/^\|\s*\d+\s*\|/m.test(body)) {
    throw new Error('README 讨论正文或词表缺失，未同步。');
  }
  return body;
}

/**
 * 更新已有讨论的正文，内容一致时不提交修改。
 * @param {string} readme README 原文。
 * @param {string} token 工作流令牌。
 * @param {Function} request HTTP 请求函数，测试时注入模拟接口。
 * @return {Promise<boolean>} 是否更新了讨论。
 */
async function syncDiscussion(readme, token, request = fetch) {
  const body = discussionBody(readme);
  if (!token) throw new Error('缺少 GITHUB_TOKEN。');
  /**
   * 执行 GitHub GraphQL 请求，不将令牌写入日志。
   * @param {string} query 查询或修改操作。
   * @param {Object} variables 操作参数。
   * @return {Promise<Object>} GraphQL 返回数据。
   */
  async function graphql(query, variables) {
    const response = await request('https://api.github.com/graphql', {
      method: 'POST', headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
      body: JSON.stringify({query, variables}), signal: AbortSignal.timeout(30000)
    });
    if (!response.ok) throw new Error('GitHub 请求失败：HTTP ' + response.status);
    const result = await response.json();
    if (result.errors?.length) throw new Error('GitHub GraphQL 请求失败：' + result.errors.map(error => error.message).join('；'));
    return result.data;
  }
  const data = await graphql('query { repository(owner:"yk47g",name:"gitkraken-chinese") { discussion(number:33) { id body viewerCanUpdate } } }', {});
  const discussion = data?.repository?.discussion;
  if (!discussion) throw new Error('未找到讨论 #33。');
  if (discussion.body.replace(/\r\n/g, '\n').trim() === body) return false;
  if (!discussion.viewerCanUpdate) throw new Error('工作流没有编辑讨论 #33 的权限。');
  const updated = await graphql('mutation($input:UpdateDiscussionInput!) { updateDiscussion(input:$input) { discussion { id body } } }', {
    input: {discussionId: discussion.id, body}
  });
  if (updated?.updateDiscussion?.discussion?.body !== body) throw new Error('GitHub 未返回预期的讨论正文。');
  return true;
}

module.exports = {discussionBody, syncDiscussion};
if (require.main === module) {
  const readme = fs.readFileSync(path.join(__dirname, '../README.md'), 'utf8');
  syncDiscussion(readme, process.env.GITHUB_TOKEN).then(updated => {
    console.log(updated ? '已同步讨论 #33。' : '讨论正文已一致，无需同步。');
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
