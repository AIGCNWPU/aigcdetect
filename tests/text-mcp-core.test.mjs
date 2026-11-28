import test from 'node:test';
import assert from 'node:assert/strict';
import {syncTextMcp,TEXT_MCP_CORE_FILES} from '../scripts/sync-text-mcp.mjs';
import {createAiScoringSegments,aiInputCharacterCount} from '../mcp/src/core/ai-segmentation.js';

test('MCP独立核心副本与当前新闻小说逻辑一致，防止切分或导入规则落后',async()=>{
  assert.equal(await syncTextMcp({check:true}),TEXT_MCP_CORE_FILES.length);
});

test('MCP合并至50字，日期短对白合并成45字后仍需继续补足',()=>{
  const example='而现在，是2077年，1月，16日。\n“哈……”';
  assert.equal(aiInputCharacterCount(example),15);
  const content='甲'.repeat(40)+'。\n'+example+'\n'+'乙'.repeat(30)+'。';
  const segments=createAiScoringSegments(content,{mergeSingleSentenceParagraphs:true});
  assert.deepEqual(segments.map(item=>item.sentenceIndexes),[[1,2,3,4]]);
  assert.equal(aiInputCharacterCount(segments[0].text),85);
  assert.ok(segments.every(item=>content.slice(item.start,item.end)===item.text));
});
