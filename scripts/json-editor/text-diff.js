/** @file 按单词和空白对齐新旧文本，只标记实际变动片段。 */
import {diffWordsWithSpace, diffChars} from 'diff';

/**
 * 生成两侧可安全插值的片段；相邻替换进一步按字符细分，不生成 HTML。
 * @param {string} oldText 旧文本。
 * @param {string} newText 新文本。
 * @return {{old: Object[], new: Object[]}} 两侧原文片段及变动标记。
 */
export function split(oldText, newText) {
  const changes = diffWordsWithSpace(oldText, newText, {maxEditLength: 1024, timeout: 40}) ||
    [{removed: true, value: oldText}, {added: true, value: newText}];
  const result = {old: [], new: []};
  /**
   * 将差异片段分配到原文侧，保持所有空白、符号和转义字符。
   * @param {Object} change 差异片段。
   */
  function append(change) {
    if (!change.added) result.old.push({text: change.value, changed: Boolean(change.removed)});
    if (!change.removed) result.new.push({text: change.value, changed: Boolean(change.added)});
  }
  for (let index = 0; index < changes.length; index++) {
    const change = changes[index];
    const next = changes[index + 1];
    if (change.removed && next?.added && change.value.length + next.value.length < 4000) {
      const refined = diffChars(change.value, next.value, {maxEditLength: 512, timeout: 20});
      if (refined) {
        refined.forEach(append);
        index++;
        continue;
      }
    }
    append(change);
  }
  return result;
}
